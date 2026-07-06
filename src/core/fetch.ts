import {
	compileRouteLifecycle,
	type ContextFreeExecutor,
	type RouteExecutor,
} from "../compiler";
import { type Context, createContext } from "../context";
import { HttpException } from "../http-exception";
import type { RouterAdapter } from "../router/adapter";
import type { MatchedRoute } from "../router/base";
import { executeTracePhaseSingle } from "../trace";
import type {
    Handler,
    Hooks,
    Method
} from "../types";
import { SERVEX_REQUEST_ID, SERVEX_TRACERS } from "../utils";

const DEFAULT_ENV = typeof process !== "undefined" ? process.env : {};

// ── Route param resolution ────────────────────────────────────────────────────

/**
 * Resolves the route params object from a matched route.
 *
 * The SonicRouter JIT codegen avoids allocating a keyed object in the hot
 * path — it instead returns `params: null` plus a positional `paramValues`
 * array whose indices correspond to `store.paramsKeys`.  This function
 * reconstructs the keyed object when that optimisation is in effect, while
 * passing through a pre-built `params` object unchanged for all other
 * router implementations.
 */
function resolveRouteParams(
	route: MatchedRoute,
): Record<string, string> | null {
	if (route.params !== null) return route.params;
	const values = route.paramValues;
	if (!values || values.length === 0) return null;
	const keys = (route.store as { paramsKeys?: string[] } | undefined)
		?.paramsKeys;
	if (!keys || keys.length === 0) return null;
	const params: Record<string, string> = {};
	const len = Math.min(keys.length, values.length);
	for (let i = 0; i < len; i++) {
		params[keys[i]] = values[i];
	}
	return params;
}

// ── Executor cache ────────────────────────────────────────────────────────────

/**
 * Returns the cached monolithic JIT executor for a matched route, compiling
 * it on first access.  The executor includes the full lifecycle — onRequest,
 * onBeforeHandle, middlewares, handlers, onAfterHandle, onError, and trace —
 * all unrolled into a single async function with no dynamic dispatch.
 *
 * For 404 routes we compile a fresh anonymous executor each time (no store
 * to cache against), but 404s are not on the hot path.
 *
 * Key fix vs previous version: matched routes are compiled with the global
 * `middlewares` array included so they aren't silently dropped.
 */
function isContextFreeExecutor(
	executor: RouteExecutor,
): executor is ContextFreeExecutor {
	return (executor as { contextFree?: boolean }).contextFree === true;
}

function getOrCompileExecutor(
	route: MatchedRoute | null,
	middlewares: Handler<Context>[],
	hooks: Hooks,
): RouteExecutor {
	if (!route || !route.matched) {
		// 404 path: route.handlers is empty, so we must run global middlewares.
		// The router's pushMiddlewares only embeds into registered route nodes —
		// unmatched paths get no middleware from the router, so we supply them here.
		return compileRouteLifecycle([], middlewares, hooks);
	}

	const cached = (route.executor ?? route.store?.executor) as RouteExecutor | undefined;
	if (cached) return cached;

	const handlers = (
		Array.isArray(route.handlers) ? route.handlers : [route.handlers]
	) as Handler<Context>[];

	// For matched routes, the router's pushMiddlewares() has already prepended
	// global middlewares into route.handlers at registration time — do NOT also
	// pass `middlewares` or they'll execute twice per request.
	const executor = compileRouteLifecycle(handlers, [], hooks);
	if (route.store) route.store.executor = executor;
	route.executor = executor;
	return executor;
}

// ── Error resolution ──────────────────────────────────────────────────────────

/**
 * Single unified error → Response converter used by both the fast and full
 * request paths.
 *
 * - `HttpException` instances are serialised via their own `getResponse()`.
 * - All other errors produce a 500 JSON body; when `debug` is true the message
 *   and stack trace are included.
 */
export function resolveErrorResponse(error: unknown, debug: boolean): Response {
	if (error instanceof HttpException) return error.getResponse();

	const message = debug
		? error instanceof Error
			? error.message
			: String(error)
		: "An unexpected error occurred";

	return Response.json(
		{
			statusCode: 500,
			error: "Internal Server Error",
			message,
			...(debug && error instanceof Error ? { stack: error.stack } : {}),
		},
		{
			status: 500,
			headers: { "Content-Type": "application/json; charset=UTF-8" },
		},
	);
}

// ── Post-response scheduling ──────────────────────────────────────────────────

/**
 * Schedules `work` to run after the response value has been produced but
 * before control returns to the caller's await point.
 *
 * - CF Workers / Deno: `executionCtx.waitUntil` keeps the request alive.
 * - All other runtimes: `Promise.resolve().then()` (microtask) is used so
 *   that `markFinished`, `onResponse`, and deferred callbacks all fire
 *   inside the same microtask checkpoint as `await app.fetch(...)` — which
 *   is what tests expect.  We intentionally avoid `setImmediate` here
 *   because that defers past the microtask queue and would cause tests that
 *   check side-effects synchronously after the await to fail.
 */
function schedulePostResponse(
	work: () => Promise<void>,
	executionCtx?: ServeXExecutionContext,
): void {
	if (executionCtx && typeof executionCtx.waitUntil === "function") {
		executionCtx.waitUntil(work());
	} else {
		Promise.resolve().then(work);
	}
}

// ── Post-response execution ───────────────────────────────────────────────────

async function executePostProcess(
	hooks: Hooks,
	context: Context,
	tracers?: any[],
): Promise<void> {
	context.markFinished();

	try {
		// Deferred callbacks registered by handlers via context.defer()
		if (context.deferred) {
			const len = context.deferred.length;
			for (let i = 0; i < len; i++) {
				const r = context.deferred[i]();
				if (r instanceof Promise) await r;
			}
		}

		// onResponse hooks
		const len = hooks.onResponse.length;
		for (let i = 0; i < len; i++) {
			const r = hooks.onResponse[i](context);
			if (r instanceof Promise) await r;
		}

		// Trace response listeners
		if (tracers && tracers.length > 0) {
			await executeTracePhaseSingle(tracers, "response", () => {}, (context as any)[SERVEX_REQUEST_ID] || 0);
		}
	} catch (e) {
		console.error("ServeX post-response error:", e);
	}
}

// ── Public types ──────────────────────────────────────────────────────────────

export interface ServeXExecutionContext {
	waitUntil?: (promise: Promise<unknown> | unknown) => void;
	passThroughOnException?: () => void;
	[key: string]: unknown;
}

// ── baseFetch ─────────────────────────────────────────────────────────────────

/**
 * Core request dispatcher — now a pure JIT path.
 *
 * Architecture:
 *
 * ```
 * baseFetch()
 *   │
 *   ├─ 405 early return (sync, no allocation)
 *   │
 *   ├─ createContext
 *   │
 *   ├─ getOrCompileExecutor  (cached after first request per route)
 *   │     └─ compileRouteLifecycle  ← full lifecycle in one JIT function:
 *   │           onRequest → onBeforeHandle → middlewares+handlers
 *   │           → onAfterHandle → catch → onError
 *   │
 *   └─ finalize  (markFinished + schedulePostResponse for onResponse/trace)
 * ```
 *
 * There is no longer a `fullRequestPath` slow path.  The JIT compiler emits
 * the appropriate code for every combination of hooks/trace/middlewares at
 * route-compile time, so all requests — with or without hooks — flow through
 * the same single executor function.
 */
export function baseFetch(
	// @ts-ignore
	router: RouterAdapter,
	// @ts-ignore
	request: Request,
	method: Method,
	pathname: string,
	middlewares: Handler<Context>[],
	hooks: Hooks,
	envBindings?: Record<string, unknown>,
	executionCtx?: ServeXExecutionContext,
	debug: boolean = false,
	jit: boolean = true,
): Response | Promise<Response> {
	// ── 1. Route match ────────────────────────────────────────────────────────
	const route = router.match(method, pathname);

	if (!route?.matched && route?.is405) {
		return new Response("Method Not Allowed", { status: 405 });
	}

	// ── 2. JIT executor (compile on first access) ─────────────────────────────
	if (!jit) {
		const context = createContext(
			request,
			envBindings ?? DEFAULT_ENV,
			route ? resolveRouteParams(route) : null,
			executionCtx,
			debug,
		);
		// Matched routes already embed global middleware in route.handlers — pass
		// [] here to avoid double-execution (mirrors getOrCompileExecutor).
		const extraMiddlewares = route?.matched ? [] : middlewares;
		return noJitPath(route, context, extraMiddlewares, hooks, executionCtx, debug);
	}

	const executor = getOrCompileExecutor(route, middlewares, hooks);

	// ── 3. Context-free fast path (trivial routes) ────────────────────────
	if (isContextFreeExecutor(executor)) {
		try {
			const res = executor();
			return res instanceof Response
				? res
				: new Response("Not Found", { status: 404 });
		} catch (error) {
			return resolveErrorResponse(error, debug);
		}
	}

	// ── 4. Context ────────────────────────────────────────────────────────────
	const context = createContext(
		request,
		envBindings ?? DEFAULT_ENV,
		route ? resolveRouteParams(route) : null,
		executionCtx,
		debug,
	);

	// ── 5. JIT executor with context ────────────────────────────────────────

	const finalize = (r: unknown): Response => {
		const finalRes = r instanceof Response
			? r
			: r instanceof Error
				? resolveErrorResponse(r, debug)
				: new Response("Not Found", { status: 404 });
		context.finalResponse = finalRes;
		const needsPost = hooks.onResponse.length > 0 || !!context.deferred || hooks.trace.length > 0;
		if (needsPost) {
			schedulePostResponse(
				() => executePostProcess(hooks, context, (context as any)[SERVEX_TRACERS]),
				executionCtx,
			);
		} else {
			context.markFinished();
		}
		return finalRes;
	};

	try {
		const res = executor(context);

		if (res instanceof Promise) {
			return res.then(finalize).catch((error) => {
				const r = resolveErrorResponse(error, debug);
				context.finalResponse = r;
				schedulePostResponse(
					() => executePostProcess(hooks, context, (context as any)[SERVEX_TRACERS]),
					executionCtx,
				);
				return r;
			});
		}

		return finalize(res);
	} catch (error) {
		const r = resolveErrorResponse(error, debug);
		context.finalResponse = r;
		schedulePostResponse(
			() => executePostProcess(hooks, context, (context as any)[SERVEX_TRACERS]),
			executionCtx,
		);
		return r;
	}
}

// ── No-JIT path ───────────────────────────────────────────────────────────────

/**
 * Fallback for `aot: false`.  Compiles a one-shot (uncached) lifecycle
 * executor and runs it.  Intentionally not optimised — this path is for
 * debugging and compatibility testing only.
 */
async function noJitPath(
	route: MatchedRoute | null,
	context: Context,
	middlewares: Handler<Context>[],
	hooks: Hooks,
	executionCtx: ServeXExecutionContext | undefined,
	debug: boolean,
): Promise<Response> {
	// Compile a fresh (uncached) executor every request — the whole point of
	// aot:false is to skip caching for debugging purposes.
	const executor = compileRouteLifecycle(
		route?.matched
			? (Array.isArray(route.handlers) ? route.handlers : [route.handlers]) as Handler<Context>[]
			: [],
		middlewares,
		hooks,
	);

	let response: Response | undefined;
	try {
		const r: unknown = await executor(context);
		response = r instanceof Response
			? r
			: r instanceof Error
				? resolveErrorResponse(r, debug)
				: new Response("Not Found", { status: 404 });
	} catch (error) {
		response = resolveErrorResponse(error, debug);
	}

	context.finalResponse = response;
	const needsPost = hooks.onResponse.length > 0 || !!context.deferred || hooks.trace.length > 0;
	if (needsPost) {
		schedulePostResponse(
			() => executePostProcess(hooks, context, (context as any)[SERVEX_TRACERS]),
			executionCtx,
		);
	} else {
		context.markFinished();
	}
	return response;
}
