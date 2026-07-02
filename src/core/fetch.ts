import { compileHandlerChain } from "../compiler";
import { type Context, createContext } from "../context";
import { HttpException } from "../http-exception";
import type { RouterAdapter } from "../router/adapter";
import type { MatchedRoute } from "../router/base";
import {
    createTracer,
    executeTracePhase,
    executeTracePhaseSingle,
} from "../trace";
import type {
    Handler,
    Hooks,
    Method
} from "../types";
import { SERVEX_REQUEST_ID, randomId } from "../utils";
import { executeHandlers } from "./response";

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
 * Returns the cached compiled executor for a matched route, compiling it on
 * first access when JIT is enabled.  Called once per route across all
 * requests — subsequent requests read directly from `route.store.executor`.
 */
function getOrCompileExecutor(
	route: MatchedRoute,
	jit: boolean,
):
	| ((context: Context) => Response | Promise<Response | undefined> | undefined)
	| undefined {
	if (!jit) return undefined;

	const cached = (route.executor ?? route.store?.executor) as (
		context: Context,
	) => Response | Promise<Response | undefined> | undefined;
	if (cached) return cached;

	const handlers = (
		Array.isArray(route.handlers) ? route.handlers : [route.handlers]
	) as Handler<Context>[];

	const executor = compileHandlerChain(handlers);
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
 *
 * Replaces the former `sharedResolveError` (fast path) and the inline JSON
 * object construction (slow path) which produced different response shapes.
 */
function resolveErrorResponse(error: unknown, debug: boolean): Response {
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
 * Core request dispatcher.
 *
 * Architecture (after refactor):
 *
 * ```
 * baseFetch()
 *   │
 *   ├─ [zero hooks, no trace]  ──► fast path (may return sync Response)
 *   │     match → context → execute → finalize
 *   │
 *   └─ [any hook or trace]  ──► full async path (one flat function)
 *         onRequest → match → 404/middlewares → onBeforeHandle
 *         → execute → onAfterHandle
 *         catch → onError → resolveErrorResponse
 *         finally → schedulePostResponse
 * ```
 *
 * Key differences from the previous implementation:
 * - No `baseFetch`/`baseFetchSlow` split — one function, two internal paths.
 * - Hook presence is checked per-phase with length guards, not as a global
 *   gate that forces ALL requests through an async path.
 * - No `executeTracePhaseWithArgs` generic wrapper — trace runs via the
 *   typed `runWithTrace` helper called only at phases that have listeners.
 * - The `jit` boolean is used once (in `getOrCompileExecutor`) not threaded
 *   through 4 layers of function calls.
 * - Error serialisation is unified: `resolveErrorResponse` replaces both
 *   `sharedResolveError` and the inline JSON construction in the slow path,
 *   which produced different response shapes.
 * - Post-response uses `setImmediate` (Bun/Node) or `Promise.resolve().then`
 *   (edge) instead of a raw `.catch`, mirroring Elysia's approach.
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
	const onReqLen = hooks.onRequest.length;
	const onBeforeLen = hooks.onBeforeHandle.length;
	const onAfterLen = hooks.onAfterHandle.length;
	const onErrLen = hooks.onError.length;
	const traceLen = hooks.trace.length;

	// ── Fast path ─────────────────────────────────────────────────────────────
	// Zero lifecycle hooks and no trace → stay synchronous when possible.
	// This is the common case for high-throughput routes.
	if (
		onReqLen === 0 &&
		onBeforeLen === 0 &&
		onAfterLen === 0 &&
		onErrLen === 0 &&
		traceLen === 0
	) {
		const route = router.match(method, pathname);

		if (!route?.matched) {
			// Unmatched with global middlewares → delegate to full path
			// so middlewares can handle the request (e.g. a catch-all logger).
			if (middlewares.length > 0) {
				return fullRequestPath(
					router,
					request,
					method,
					pathname,
					middlewares,
					hooks,
					envBindings,
					executionCtx,
					debug,
					jit,
					onReqLen,
					onBeforeLen,
					onAfterLen,
					onErrLen,
					traceLen,
				);
			}
			if (route?.is405)
				return new Response("Method Not Allowed", { status: 405 });
			return new Response("Not Found", { status: 404 });
		}

		const executor = getOrCompileExecutor(route, jit);
		const handlers = executor
			? undefined
			: ((Array.isArray(route.handlers)
					? route.handlers
					: [route.handlers]) as Handler<Context>[]);

		const context: Context | undefined = createContext(
			request,
			envBindings ?? DEFAULT_ENV,
			resolveRouteParams(route),
			executionCtx,
			debug,
		);

		try {
			const res = executor
				? executor(context)
				: executeHandlers(context, handlers!);

			if (res instanceof Promise) {
				return res
					.then((r) => {
						// JIT compiler may return Error instances as values
						const response =
							r instanceof Response
								? r
								: (r as unknown) instanceof Error
									? resolveErrorResponse(r as unknown as Error, debug)
									: new Response("Not Found", { status: 404 });
						context!.finalResponse = response;
						schedulePostResponse(
							() => executePostProcess(hooks, context!),
							executionCtx,
						);
						return response;
					})
					.catch((error) => {
						const response = resolveErrorResponse(error, debug);
						context!.finalResponse = response;
						schedulePostResponse(
							() => executePostProcess(hooks, context!),
							executionCtx,
						);
						return response;
					});
			}

			// JIT compiler may return Error instances as values
			const response =
				res instanceof Response
					? res
					: (res as unknown) instanceof Error
						? resolveErrorResponse(res, debug)
						: new Response("Not Found", { status: 404 });
			context.finalResponse = response;
			schedulePostResponse(
							() => executePostProcess(hooks, context!),
							executionCtx,
						);
			return response;
		} catch (error) {
			const response = resolveErrorResponse(error, debug);
			context.finalResponse = response;
			schedulePostResponse(
							() => executePostProcess(hooks, context!),
							executionCtx,
						);
			return response;
		}
	}

	// ── Full path (any hook or trace present) ──────────────────────────────────
	return fullRequestPath(
		router,
		request,
		method,
		pathname,
		middlewares,
		hooks,
		envBindings,
		executionCtx,
		debug,
		jit,
		onReqLen,
		onBeforeLen,
		onAfterLen,
		onErrLen,
		traceLen,
	);
}

// ── Full request path ─────────────────────────────────────────────────────────

async function fullRequestPath(
	router: RouterAdapter,
	request: Request,
	method: Method,
	pathname: string,
	middlewares: Handler<Context>[],
	hooks: Hooks,
	envBindings: Record<string, unknown> | undefined,
	executionCtx: ServeXExecutionContext | undefined,
	debug: boolean,
	jit: boolean,
	onReqLen: number,
	onBeforeLen: number,
	onAfterLen: number,
	onErrLen: number,
	traceLen: number,
): Promise<Response> {
	const hasTrace = traceLen > 0;

	let response: Response | undefined;
	let context: Context | undefined;
	let tracers: any[] | undefined;

	try {
		// ── 1. Route match (early 405) ─────────────────────────────────────────
		const route = router.match(method, pathname);
		if (!route?.matched && route?.is405) {
			return new Response("Method Not Allowed", { status: 405 });
		}

		// ── 2. Context ─────────────────────────────────────────────────────────
		context = createContext(
			request,
			envBindings ?? DEFAULT_ENV,
			route ? resolveRouteParams(route) : null,
			executionCtx,
			debug,
		);

		let contextId: string | number = 0;
		if (hasTrace) {
			contextId = randomId();
			(context as any)[SERVEX_REQUEST_ID] = contextId;
			tracers = hooks.trace.map(t => createTracer(t as any)(context!));
		}

		// ── 3. onRequest ───────────────────────────────────────────────────────
		if (onReqLen > 0 || hasTrace) {
			const res = hasTrace
				? await executeTracePhase(tracers!, "request", hooks.onRequest, async (hook) => {
						const r = hook(context!);
						const result = r instanceof Promise ? await r : r;
						if (result instanceof Response) return result;
				  }, contextId)
				: await (async () => {
						for (let i = 0; i < onReqLen; i++) {
							const r = hooks.onRequest[i](context!);
							const result = r instanceof Promise ? await r : r;
							if (result instanceof Response) return result;
						}
				  })();
			
			if (res instanceof Response) return res;
		}

		// ── 4. 404 / middlewares ───────────────────────────────────────────────
		if (!route?.matched) {
			const handlePhase = async () => {
				if (middlewares.length > 0) {
					const r = await executeHandlers(context!, middlewares);
					return r ?? new Response("Not Found", { status: 404 });
				}
				return new Response("Not Found", { status: 404 });
			};

			response = hasTrace
				? await executeTracePhaseSingle(tracers!, "handle", handlePhase, contextId)
				: await handlePhase();

			if (onAfterLen > 0 || hasTrace) {
				hasTrace
					? await executeTracePhase(tracers!, "afterHandle", hooks.onAfterHandle, async (hook) => {
							const r = hook(context!, response!);
							const result = r instanceof Promise ? await r : r;
							if (result instanceof Response) response = result;
					  }, contextId)
					: await (async () => {
							for (let i = 0; i < onAfterLen; i++) {
								const r = hooks.onAfterHandle[i](context!, response!);
								const result = r instanceof Promise ? await r : r;
								if (result instanceof Response) response = result;
							}
					  })();
			}
			return response!;
		}

		// ── 5. onBeforeHandle ──────────────────────────────────────────────────
		if (onBeforeLen > 0 || hasTrace) {
			const res = hasTrace
				? await executeTracePhase(tracers!, "beforeHandle", hooks.onBeforeHandle, async (hook) => {
						const r = hook(context!);
						const result = r instanceof Promise ? await r : r;
						if (result instanceof Response) return result;
				  }, contextId)
				: await (async () => {
						for (let i = 0; i < onBeforeLen; i++) {
							const r = hooks.onBeforeHandle[i](context!);
							const result = r instanceof Promise ? await r : r;
							if (result instanceof Response) return result;
						}
				  })();
			if (res instanceof Response) return res;
		}

		// ── 6. Execute handlers ────────────────────────────────────────────────
		const executor = getOrCompileExecutor(route, jit);
		const handlers = executor
			? undefined
			: ((Array.isArray(route.handlers)
					? route.handlers
					: [route.handlers]) as Handler<Context>[]);

		const handlePhase = async () => {
			const r = executor
				? await executor(context!)
				: await executeHandlers(context!, handlers!);
			if (r instanceof Error) throw r;
			return r instanceof Response ? r : new Response("Not Found", { status: 404 });
		};

		response = hasTrace
			? await executeTracePhaseSingle(tracers!, "handle", handlePhase, contextId)
			: await handlePhase();

		// ── 7. onAfterHandle ───────────────────────────────────────────────────
		if (onAfterLen > 0 || hasTrace) {
			 hasTrace
				? await executeTracePhase(tracers!, "afterHandle", hooks.onAfterHandle, async (hook) => {
						const r = hook(context!, response!);
						const result = r instanceof Promise ? await r : r;
						if (result instanceof Response) response = result;
				  }, contextId)
				: await (async () => {
						for (let i = 0; i < onAfterLen; i++) {
							const r = hooks.onAfterHandle[i](context!, response!);
							const result = r instanceof Promise ? await r : r;
							if (result instanceof Response) response = result;
						}
				  })();
		}
	} catch (error) {
		const contextId = context ? (context as any)[SERVEX_REQUEST_ID] || 0 : 0;
		const hasErrListeners =
			context && (onErrLen > 0 || hasTrace);
			
		if (hasErrListeners) {
			const phase = async () => {
				for (let i = 0; i < onErrLen; i++) {
					const r = hooks.onError[i](error as Error, context!);
					const result = r instanceof Promise ? await r : r;
					if (result instanceof Response) return result;
				}
			};

			const errRes = hasTrace
				? await executeTracePhase(tracers!, "error", hooks.onError, async (hook) => {
						const r = hook(error as Error, context!);
						const result = r instanceof Promise ? await r : r;
						if (result instanceof Response) return result;
				  }, contextId)
				: await phase();

			if (errRes instanceof Response) {
				response = errRes;
			}
		}

		if (!response) {
			response = resolveErrorResponse(error, debug);
		}
	} finally {
		if (context) {
			if (response) context.finalResponse = response;

			const capturedTracers = tracers;
			const needsPostProcess =
				hooks.onResponse.length > 0 ||
				!!context.deferred ||
				(hasTrace && capturedTracers);

			if (needsPostProcess) {
				schedulePostResponse(
					() => executePostProcess(hooks, context!, capturedTracers),
					executionCtx,
				);
			}
		}

		tracers = undefined;
	}

	return response!;
}
