import type { Context } from "../context";
import {
	TEXT_HTML_HEADERS,
	TEXT_PLAIN_HEADERS,
	STREAM_HEADERS,
} from "../context";
import { mapCompactResponse } from "../adapter/web-standard/handler";
import { createTracer } from "../trace";
import type { Handler, Hooks, InternalHandler } from "../types";
import { randomId, SERVEX_REQUEST_ID, SERVEX_TRACERS } from "../utils";
import { tryInlineHandler } from "./inline";
import { type Introspect, introspect } from "./introspect";

/**
 * ── AOT CONTRACT ────────────────────────────────────────────────────────────
 *
 * This compiler statically classifies every handler/hook as one of:
 *
 *   - "async"  → detected via `Object.prototype.toString.call(fn) ===
 *                "[object AsyncFunction]"`. We know with certainty that
 *                calling it returns a native Promise, so we `await` it
 *                unconditionally and skip the `instanceof Promise` guard.
 *
 *   - "sync"   → everything else. We assume (and require, as a contract) that
 *                a function not declared `async` never manually returns a
 *                thenable/Promise. If the ENTIRE route is sync-classified
 *                (no handler/hook is async, no `next()` chaining is used),
 *                we generate a fully synchronous compiled function — no
 *                `async` keyword, no `await`, no Promise machinery at all.
 *
 * This is the same tradeoff Elysia's macro compiler makes: static classification
 * buys real speed (no instanceof-Promise branch, no microtask ticks, no
 * Promise wrapper allocation on the hot path) in exchange for a documented
 * contract instead of fully dynamic runtime detection. If a "sync" handler
 * returns a Promise anyway, behavior is undefined in sync-fast-path routes
 * (it will fail the Response/Error checks and fall through to 404) — this is
 * intentional and matches real-world macro-AOT frameworks, not an oversight.
 *
 * Routes that use `next()`-based middleware always compile through the async
 * path (chaining semantics need real await/Promise support to be correct),
 * but even there, each individual handler still gets the async/sync
 * classification treatment above.
 * ────────────────────────────────────────────────────────────────────────── */

function isAsyncFn(fn: unknown): boolean {
	return (
		typeof fn === "function" &&
		Object.prototype.toString.call(fn) === "[object AsyncFunction]"
	);
}

function handlerNeedsNext(h: InternalHandler): boolean {
	return typeof h === "function" && (h as Function).length > 1;
}

/** Local variable name for handler at index j, hoisted once per compiled route. */
function hv(j: number): string {
	return `h${j}`;
}

/** Shared deps payload for compiled route executors. */
const INLINE_DEPS = {
	TEXT_PLAIN_HEADERS,
	TEXT_HTML_HEADERS,
	STREAM_HEADERS,
	mapCompactResponse,
} as const;

/**
 * Emits handler invocation or inlined Response construction for a terminal layer.
 */
function emitTerminalHandler(
	j: number,
	handler: InternalHandler,
	h: string,
	indent: string,
	async_: boolean,
	sync: boolean,
	allowInline: boolean,
): string {
	if (allowInline && !async_) {
		const inlined =
			typeof handler === "function"
				? tryInlineHandler(handler as Function)
				: null;
		if (inlined) {
			return `${indent}let res_${j} = ${inlined.code};\n`;
		}
	}

	if (async_) {
		return (
			`${indent}let res_${j} = await ${h}(context);\n` +
			`${indent}if (!(res_${j} instanceof Response) && !(res_${j} instanceof Error) && res_${j} != null) res_${j} = deps.mapCompactResponse(res_${j});\n`
		);
	}
	if (sync) {
		return (
			`${indent}let res_${j} = ${h}(context);\n` +
			`${indent}if (!(res_${j} instanceof Response) && !(res_${j} instanceof Error) && res_${j} != null) res_${j} = deps.mapCompactResponse(res_${j});\n`
		);
	}
	return (
		`${indent}let res_${j} = ${h}(context);\n` +
		`${indent}if (res_${j} instanceof Promise) res_${j} = await res_${j};\n` +
		`${indent}if (!(res_${j} instanceof Response) && !(res_${j} instanceof Error) && res_${j} != null) res_${j} = deps.mapCompactResponse(res_${j});\n`
	);
}

/**
 * Emits `const [h0, h1, ...] = deps.handlers;` — replaces N runtime
 * `deps.handlers[j]` property+index lookups per request with N local
 * variable reads, resolved once when the route is compiled.
 */
function buildHandlerHoist(handlers: InternalHandler[]): string {
	if (handlers.length === 0) return "";
	const names = handlers.map((_, i) => hv(i)).join(", ");
	return `  const [${names}] = deps.handlers;\n`;
}

/**
 * Builds a return-style (not break-style) chain body, used inside the
 * top-level `restFrom_N` dispatcher functions (see buildDispatchers).
 * These functions are compiled exactly ONCE per route — not once per
 * request — because they take `context` as an explicit parameter instead
 * of closing over it.
 */
function buildLayerReturn(
	j: number,
	handlers: InternalHandler[],
	indent: string,
	allowInline: boolean,
): string {
	if (j >= handlers.length) {
		return `${indent}return undefined;\n`;
	}

	const handler = handlers[j];
	const needsNext = handlerNeedsNext(handler);
	const async_ = isAsyncFn(handler);
	const h = hv(j);
	let code = "";

	if (needsNext) {
		// Only `next_j` itself is allocated per-request (it must close over
		// this call's `context` and its own `nextCalled`/`nextPromise` slots).
		// `restFrom_{j+1}`, which it calls into, is a stable top-level function.
		code += `${indent}let nextCalled_${j} = false;\n`;
		code += `${indent}let nextPromise_${j};\n`;
		code += `${indent}const next_${j} = () => {\n`;
		code += `${indent}  if (nextCalled_${j}) throw new Error("next() called multiple times");\n`;
		code += `${indent}  nextCalled_${j} = true;\n`;
		code += `${indent}  nextPromise_${j} = restFrom_${j + 1}(context);\n`;
		code += `${indent}  return nextPromise_${j};\n`;
		code += `${indent}};\n`;

		if (async_) {
			code += `${indent}let res_${j} = await ${h}(context, next_${j});\n`;
		} else {
			code += `${indent}let res_${j} = ${h}(context, next_${j});\n`;
			code += `${indent}if (res_${j} instanceof Promise) res_${j} = await res_${j};\n`;
		}

		code += `${indent}if (res_${j} instanceof Response || res_${j} instanceof Error) return res_${j};\n`;
		code += `${indent}if (nextCalled_${j}) return await nextPromise_${j};\n`;
		code += `${indent}return undefined;\n`;
	} else {
		code += emitTerminalHandler(j, handler, h, indent, async_, false, allowInline);
		code += `${indent}return (res_${j} instanceof Response || res_${j} instanceof Error) ? res_${j} : undefined;\n`;
	}

	return code;
}

/**
 * Emits top-level `restFrom_k` functions for every k that some handler's
 * `next()` may jump to. These are compiled ONCE when the route is JIT'd,
 * and reused for every request — no per-request function allocation for
 * the "rest of the chain" the way the previous nested-closure design required.
 */
function buildDispatchers(handlers: InternalHandler[]): string {
	let code = "";
	// Walk backwards so each restFrom_k can forward-reference restFrom_{k+1}
	// via function hoisting.
	for (let k = handlers.length; k >= 1; k--) {
		if (!handlerNeedsNext(handlers[k - 1])) continue;
		code += `  async function restFrom_${k}(context) {\n`;
		code += buildLayerReturn(k, handlers, "    ", false);
		code += `  }\n`;
	}
	return code;
}

/**
 * Break-style chain body for the entry segment (index 0..), embedded
 * directly in the compiled route function so the first segment doesn't
 * pay for an extra function call the way a dispatch-from-0 would.
 *
 * `sync` indicates the whole route was classified as fully synchronous —
 * in that mode we never emit `await` and never emit the defensive
 * `instanceof Promise` fallback (see AOT CONTRACT above).
 */
function buildLayer(
	j: number,
	handlers: InternalHandler[],
	indent: string,
	resultVar: string,
	breakLabel: string,
	sync: boolean,
	allowInline: boolean,
): string {
	if (j >= handlers.length) {
		return `${indent}${resultVar} = undefined;\n${indent}break ${breakLabel};\n`;
	}

	const handler = handlers[j];
	const needsNext = handlerNeedsNext(handler);
	const async_ = isAsyncFn(handler);
	const h = hv(j);
	let code = "";

	if (needsNext) {
		// A next()-using layer always implies the async path (sync=false by
		// construction — see caller), but we keep this branch defensive.
		code += `${indent}let nextCalled_${j} = false;\n`;
		code += `${indent}let nextPromise_${j};\n`;
		code += `${indent}const next_${j} = () => {\n`;
		code += `${indent}  if (nextCalled_${j}) throw new Error("next() called multiple times");\n`;
		code += `${indent}  nextCalled_${j} = true;\n`;
		code += `${indent}  nextPromise_${j} = restFrom_${j + 1}(context);\n`;
		code += `${indent}  return nextPromise_${j};\n`;
		code += `${indent}};\n`;

		if (async_) {
			code += `${indent}let res_${j} = await ${h}(context, next_${j});\n`;
		} else {
			code += `${indent}let res_${j} = ${h}(context, next_${j});\n`;
			code += `${indent}if (res_${j} instanceof Promise) res_${j} = await res_${j};\n`;
		}

		code += `${indent}if (res_${j} instanceof Response || res_${j} instanceof Error) { ${resultVar} = res_${j}; break ${breakLabel}; }\n`;
		code += `${indent}if (nextCalled_${j}) { ${resultVar} = await nextPromise_${j}; break ${breakLabel}; }\n`;
		code += `${indent}${resultVar} = undefined; break ${breakLabel};\n`;
	} else if (sync) {
		// Fully synchronous fast path: no await, no Promise guard, trust the contract.
		code += emitTerminalHandler(j, handler, h, indent, false, true, allowInline);
		code += `${indent}if (res_${j} instanceof Response || res_${j} instanceof Error) { ${resultVar} = res_${j}; break ${breakLabel}; }\n`;
		code += `${indent}${resultVar} = undefined; break ${breakLabel};\n`;
	} else {
		code += emitTerminalHandler(j, handler, h, indent, async_, false, allowInline);
		code += `${indent}if (res_${j} instanceof Response || res_${j} instanceof Error) { ${resultVar} = res_${j}; break ${breakLabel}; }\n`;
		code += `${indent}${resultVar} = undefined; break ${breakLabel};\n`;
	}

	return code;
}

/**
 * JIT compiles an array of handlers into a single flat function.
 *
 * If no handler uses `next()` chaining and none are `async`, this emits a
 * fully synchronous function — zero Promise/microtask overhead. Otherwise
 * it falls back to the async path with hoisted top-level dispatchers.
 */
export function buildCompilerSource(
	handlers: InternalHandler[],
	inference: Introspect.Inference,
): string {
	if (handlers.length === 0) {
		return `return () => Promise.resolve(undefined);\n`;
	}

	const anyNeedsNext = handlers.some(handlerNeedsNext);
	const allSync = !anyNeedsNext && handlers.every((h) => !isAsyncFn(h));
	const allowInline = handlers.length === 1 && !anyNeedsNext;

	let code = "";
	code += buildHandlerHoist(handlers);
	if (anyNeedsNext) code += buildDispatchers(handlers);

	code += `  return ${allSync ? "" : "async "}function(context) {\n`;

	if (inference.query) {
		code += `    context.query();\n`;
	}
	if (inference.headers) {
		code += `    context.header();\n`;
	}

	code += `    let res;\n`;
	code += `    handle_phase: {\n`;
	code += buildLayer(0, handlers, "      ", "res", "handle_phase", allSync, allowInline);
	code += `    }\n`;
	code += `    return res;\n`;
	code += `  };\n`;

	return code;
}

export function compileHandlerChain(
	handlers: InternalHandler[],
): (context: Context) => Response | undefined | Promise<Response | undefined> {
	if (handlers.length === 0) {
		return async () => undefined;
	}

	const fns = handlers.filter(
		(h) => typeof h === "function",
	) as import("../types").Handler[];
	const inference = introspect(fns);

	const code = buildCompilerSource(handlers, inference);
	const fn = new Function("deps", code);
	return fn({ handlers, ...INLINE_DEPS });
}

/** @internal Executor that needs no Context — skips createContext in fetch. */
export type ContextFreeExecutor = (() => Response) & { contextFree: true };

export type RouteExecutor =
	| ContextFreeExecutor
	| ((context: Context) => Response | undefined | Promise<Response | undefined>);

/** True when a route can run without allocating a Context (Elysia-style trivial route). */
export function isContextFreeEligible(
	handlers: InternalHandler[],
	middlewares: InternalHandler[],
	hooks: Hooks,
): boolean {
	if (
		hooks.onResponse.length > 0 ||
		hooks.trace.length > 0 ||
		hooks.onRequest.length > 0 ||
		hooks.onBeforeHandle.length > 0 ||
		hooks.onAfterHandle.length > 0 ||
		hooks.onError.length > 0
	) {
		return false;
	}

	const allHandlers = [...middlewares, ...handlers];
	if (allHandlers.length !== 1) return false;

	const handler = allHandlers[0];
	if (typeof handler !== "function") return false;
	if (handlerNeedsNext(handler) || isAsyncFn(handler)) return false;

	return tryInlineHandler(handler as Function) !== null;
}

function buildContextFreeSource(inlined: { code: string }): string {
	return `return function() {\n  return ${inlined.code};\n};\n`;
}

export interface LifecycleConfiguration {
	handlers: InternalHandler[];
	middlewares: InternalHandler[];
	hooks: Hooks;
	inference: Introspect.Inference;
}

/** Compile-time-safe literal for a hook's display name, baked into codegen. */
function hookNameLiteral(fn: Function, fallbackIndex: number): string {
	const name = fn.name || `anonymous_${fallbackIndex}`;
	return JSON.stringify(name);
}

export function buildLifecycleSource(config: LifecycleConfiguration): string {
	const { handlers, middlewares, hooks, inference } = config;
	const allHandlers = [...middlewares, ...handlers];

	const hasTrace = hooks.trace.length > 0;
	const hasOnRequest = hooks.onRequest.length > 0;
	const hasOnBefore = hooks.onBeforeHandle.length > 0;
	const hasOnAfter = hooks.onAfterHandle.length > 0;
	const hasOnError = hooks.onError.length > 0;
	const hasAnyHook = hasTrace || hasOnRequest || hasOnBefore || hasOnAfter || hasOnError;

	if (allHandlers.length === 0 && !hasOnRequest && !hasOnBefore && !hasOnAfter) {
		return `return () => Promise.resolve(new Response("Not Found", { status: 404 }));\n`;
	}

	// ── Context-free path: fully inlined trivial route, no hooks ───────────
	if (isContextFreeEligible(handlers, middlewares, hooks)) {
		const inlined = tryInlineHandler(allHandlers[0] as Function)!;
		return buildContextFreeSource(inlined);
	}

	// ── Fast path: no hooks, no trace ──────────────────────────────────────
	// Emit the leanest possible executor. If the chain is also fully sync
	// (no next(), no async handlers), skip Promise machinery entirely.
	if (!hasAnyHook) {
		const anyNeedsNext = allHandlers.some(handlerNeedsNext);
		const allSync = !anyNeedsNext && allHandlers.every((h) => !isAsyncFn(h));
		const allowInline = allHandlers.length === 1 && !anyNeedsNext;

		let code = "";
		code += buildHandlerHoist(allHandlers);
		if (anyNeedsNext) code += buildDispatchers(allHandlers);

		code += `  return ${allSync ? "" : "async "}function(context) {\n`;

		if (inference.query) code += `    context.query();\n`;
		if (inference.headers) code += `    context.header();\n`;

		code += `    let res;\n`;
		code += `    handle_phase: {\n`;
		code += buildLayer(0, allHandlers, "      ", "res", "handle_phase", allSync, allowInline);
		code += `    }\n`;
		code += `    if (res instanceof Error) throw res;\n`;
		code += `    return res instanceof Response ? res : new Response("Not Found", { status: 404 });\n`;
		code += `  };\n`;
		return code;
	}

	// ── Full path: hooks and/or trace present ───────────────────────────────
	let code = "";
	code += buildHandlerHoist(allHandlers);

	const anyNeedsNext = allHandlers.some(handlerNeedsNext);
	if (anyNeedsNext) code += buildDispatchers(allHandlers);

	code += `  return async function(context) {\n`;

	if (hasTrace) {
		code += `    const contextId = deps.randomId();\n`;
		code += `    context[deps.SERVEX_REQUEST_ID] = contextId;\n`;
		code += `    const tracers = deps.hooks.trace.map(t => deps.createTracer(t)(context));\n`;
		code += `    context[deps.SERVEX_TRACERS] = tracers;\n`;
	}

	code += `    try {\n`;

	if (inference.query) code += `      context.query();\n`;
	if (inference.headers) code += `      context.header();\n`;

	const buildHookPhase = (
		hookName: keyof Hooks,
		eventName: string,
		hooksArray: Function[],
		isResponseMutating = false,
		extraArg = "",
	) => {
		if (hooksArray.length === 0) {
			if (hasTrace) {
				code += `      {\n`;
				code += `        const p = performance.now();\n`;
				code += `        for (let t = 0; t < tracers.length; t++) {\n`;
				code += `          const pr = tracers[t]["${eventName}"]({ id: contextId, event: "${eventName}", type: "begin", begin: p, total: 0 });\n`;
				code += `          pr.resolve(null);\n`;
				code += `        }\n`;
				code += `      }\n`;
			}
			return;
		}

		code += `      {\n`;
		if (hasTrace) {
			code += `        const p = performance.now();\n`;
			code += `        var prs = [];\n`;
			code += `        for (let t = 0; t < tracers.length; t++) {\n`;
			code += `          prs.push(tracers[t]["${eventName}"]({ id: contextId, event: "${eventName}", type: "begin", begin: p, total: ${hooksArray.length} }));\n`;
			code += `        }\n`;
		}

		for (let i = 0; i < hooksArray.length; i++) {
			const fn = hooksArray[i];
			const async_ = isAsyncFn(fn);
			// Name is invariant across requests — bake it in as a literal instead
			// of recomputing `.name || fallback` on every single call.
			const nameLiteral = hookNameLiteral(fn, i);

			if (hasTrace) {
				code += `        var crs = [];\n`;
				code += `        const cp = performance.now();\n`;
				code += `        for (let p = 0; p < prs.length; p++) {\n`;
				code += `          crs.push(prs[p].resolveChild[${i}]({ id: contextId, event: "${eventName}", type: "begin", begin: cp, name: ${nameLiteral} }));\n`;
				code += `        }\n`;
			}

			if (async_) {
				code += `        let ret_${i} = await deps.hooks.${hookName}[${i}](context${extraArg});\n`;
			} else {
				code += `        let ret_${i} = deps.hooks.${hookName}[${i}](context${extraArg});\n`;
				code += `        if (ret_${i} instanceof Promise) ret_${i} = await ret_${i};\n`;
			}

			if (hasTrace) {
				code += `        for (let c = 0; c < crs.length; c++) crs[c](null);\n`;
			}

			if (isResponseMutating) {
				code += `        if (ret_${i} instanceof Response) res = ret_${i};\n`;
			} else {
				code += `        if (ret_${i} instanceof Response) {\n`;
				if (hasTrace) code += `          for (let p = 0; p < prs.length; p++) prs[p].resolve(null);\n`;
				code += `          return ret_${i};\n`;
				code += `        }\n`;
			}
		}

		if (hasTrace) {
			code += `        for (let p = 0; p < prs.length; p++) prs[p].resolve(null);\n`;
		}
		code += `      }\n`;
	};

	// 1. onRequest
	buildHookPhase("onRequest", "request", hooks.onRequest);

	// 2. onBeforeHandle
	buildHookPhase("onBeforeHandle", "beforeHandle", hooks.onBeforeHandle);

	// 3. Middlewares and Handlers
	if (hasTrace) {
		code += `      var hprs = [];\n`;
		code += `      var hcrs = [];\n`;
	}
	code += `      let res;\n`;
	code += `      handle_phase: {\n`;
	if (hasTrace) {
		code += `        const hp = performance.now();\n`;
		code += `        for (let t = 0; t < tracers.length; t++) {\n`;
		code += `          hprs.push(tracers[t].handle({ id: contextId, event: "handle", type: "begin", begin: hp, total: 1 }));\n`;
		code += `        }\n`;
		code += `        for (let p = 0; p < hprs.length; p++) hcrs.push(hprs[p].resolveChild[0]({ id: contextId, event: "handle", type: "begin", begin: hp, name: "handlers" }));\n`;
	}

	// Always async=false-forced here (sync=false) because we're inside an
	// async wrapper already; per-handler async detection inside buildLayer
	// still skips the redundant instanceof-Promise check for declared-async
	// handlers.
	code += buildLayer(0, allHandlers, "        ", "res", "handle_phase", false, false);

	code += `      }\n`;

	if (hasTrace) {
		code += `      for (let c = 0; c < hcrs.length; c++) hcrs[c](null);\n`;
		code += `      for (let p = 0; p < hprs.length; p++) hprs[p].resolve(null);\n`;
	}

	code += `      if (res instanceof Error) throw res;\n`;
	code += `      if (!(res instanceof Response)) res = new Response("Not Found", { status: 404 });\n`;

	// 4. onAfterHandle
	buildHookPhase("onAfterHandle", "afterHandle", hooks.onAfterHandle, true, ", res");

	code += `      return res;\n`;

	// 5. Catch and onError
	code += `    } catch (err) {\n`;

	if (hasTrace) {
		code += `      if (typeof hcrs !== "undefined") {\n`;
		code += `        for (let c = 0; c < hcrs.length; c++) hcrs[c](err);\n`;
		code += `        for (let p = 0; p < hprs.length; p++) hprs[p].resolve(err);\n`;
		code += `      }\n`;
		code += `      const ep = performance.now();\n`;
		code += `      var eprs = [];\n`;
		code += `      for (let t = 0; t < tracers.length; t++) {\n`;
		code += `        eprs.push(tracers[t].error({ id: contextId, event: "error", type: "begin", begin: ep, total: ${hooks.onError.length} }));\n`;
		code += `      }\n`;
	}

	if (hasOnError) {
		for (let i = 0; i < hooks.onError.length; i++) {
			const fn = hooks.onError[i];
			const async_ = isAsyncFn(fn);
			const nameLiteral = hookNameLiteral(fn, i);

			if (hasTrace) {
				code += `      var ecrs = [];\n`;
				code += `      const ecp = performance.now();\n`;
				code += `      for (let p = 0; p < eprs.length; p++) {\n`;
				code += `        ecrs.push(eprs[p].resolveChild[${i}]({ id: contextId, event: "error", type: "begin", begin: ecp, name: ${nameLiteral} }));\n`;
				code += `      }\n`;
			}
			if (async_) {
				code += `      let err_${i} = await deps.hooks.onError[${i}](err, context);\n`;
			} else {
				code += `      let err_${i} = deps.hooks.onError[${i}](err, context);\n`;
				code += `      if (err_${i} instanceof Promise) err_${i} = await err_${i};\n`;
			}
			if (hasTrace) {
				code += `      for (let c = 0; c < ecrs.length; c++) ecrs[c](null);\n`;
			}
			code += `      if (err_${i} instanceof Response) {\n`;
			if (hasTrace) code += `        for (let p = 0; p < eprs.length; p++) eprs[p].resolve(null);\n`;
			code += `        return err_${i};\n`;
			code += `      }\n`;
		}
	}

	if (hasTrace) code += `      for (let p = 0; p < eprs.length; p++) eprs[p].resolve(null);\n`;

	code += `      throw err;\n`;
	code += `    }\n`;
	code += `  };\n`;

	return code;
}

export function compileRouteLifecycle(
	handlers: InternalHandler[],
	middlewares: InternalHandler[],
	hooks: Hooks,
): RouteExecutor {
	const allHandlers = [...middlewares, ...handlers];

	const fns = allHandlers.filter(
		(h) => typeof h === "function",
	) as Handler[];

	const allFnsToInspect = [
		...fns,
		...hooks.onRequest,
		...hooks.onBeforeHandle,
		...hooks.onAfterHandle,
		...hooks.onResponse,
		...hooks.onError,
	];
	const inference = introspect(allFnsToInspect as Handler[]);

	const contextFree = isContextFreeEligible(handlers, middlewares, hooks);
	const code = buildLifecycleSource({ handlers, middlewares, hooks, inference });
	const fn = new Function("deps", code);

	const executor = fn({
		handlers: allHandlers,
		hooks,
		randomId,
		createTracer,
		SERVEX_REQUEST_ID,
		SERVEX_TRACERS,
		...INLINE_DEPS,
	}) as RouteExecutor;

	if (contextFree) {
		(executor as ContextFreeExecutor).contextFree = true;
	}

	return executor;
}

export * from "./compose-fetch";
export * from "./inline";
export * from "./introspect";
