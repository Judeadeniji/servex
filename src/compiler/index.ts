import type { Context } from "../context";
import { createTracer } from "../trace";
import type { Handler, Hooks, InternalHandler } from "../types";
import { randomId, SERVEX_REQUEST_ID, SERVEX_TRACERS } from "../utils";
import { type Introspect, introspect } from "./introspect";

/**
 * Generates flat sequential code for a chain of handlers.
 *
 * For handlers that accept a `next` argument (arity > 1) we emit a
 * named `async function dispatch_N()` that holds the rest of the chain.
 * This lets V8 JIT-compile each sub-chain independently and avoids the
 * allocation cost of an anonymous IIFE on every request.
 *
 * For handlers without `next`, we just call them and await the result
 * inline — no extra closure, no extra stack frame.
 *
 * `indent` controls the leading whitespace so the output can be embedded
 * cleanly at any nesting level.
 */
function buildLayer(
	j: number,
	handlers: InternalHandler[],
	indent: string,
	resultVar: string,
	breakLabel: string,
): string {
	if (j >= handlers.length) {
		return `${indent}${resultVar} = undefined;\n${indent}break ${breakLabel};\n`;
	}

	const handler = handlers[j];
	const needsNext = typeof handler === "function" && handler.length > 1;
	let code = "";

	if (needsNext) {
		// Named async function for the rest of the chain — V8 can optimize this
		// independently because it has a stable identity and shape.
		code += `${indent}async function dispatch_${j}() {\n`;
		// The inner chain returns (not break), so use a simple return-based sub-builder
		code += buildLayerReturn(j + 1, handlers, `${indent}  `);
		code += `${indent}}\n`;

		code += `${indent}let nextCalled_${j} = false;\n`;
		code += `${indent}let nextPromise_${j};\n`;
		code += `${indent}const next_${j} = () => {\n`;
		code += `${indent}  if (nextCalled_${j}) throw new Error("next() called multiple times");\n`;
		code += `${indent}  nextCalled_${j} = true;\n`;
		code += `${indent}  nextPromise_${j} = dispatch_${j}();\n`;
		code += `${indent}  return nextPromise_${j};\n`;
		code += `${indent}};\n`;

		code += `${indent}let res_${j} = deps.handlers[${j}](context, next_${j});\n`;
		code += `${indent}if (res_${j} instanceof Promise) res_${j} = await res_${j};\n`;
		// If the middleware returned a Response/Error (including via `return await next()`
		// when the sub-chain produced one), use it directly — no second await needed.
		code += `${indent}if (res_${j} instanceof Response || res_${j} instanceof Error) {\n`;
		code += `${indent}  ${resultVar} = res_${j}; break ${breakLabel};\n`;
		code += `${indent}}\n`;
		// nextCalled_N implies nextPromise_N is set (they're assigned in the same tick).
		// Only re-await when the middleware didn't return next()'s value (e.g. fire-and-forget).
		code += `${indent}if (nextCalled_${j}) {\n`;
		code += `${indent}  ${resultVar} = await nextPromise_${j}; break ${breakLabel};\n`;
		code += `${indent}}\n`;
		code += `${indent}${resultVar} = undefined; break ${breakLabel};\n`;
	} else {
		code += `${indent}let res_${j} = deps.handlers[${j}](context);\n`;
		code += `${indent}if (res_${j} instanceof Promise) res_${j} = await res_${j};\n`;
		code += `${indent}if (res_${j} instanceof Response || res_${j} instanceof Error) {\n`;
		code += `${indent}  ${resultVar} = res_${j}; break ${breakLabel};\n`;
		code += `${indent}}\n`;
		code += `${indent}${resultVar} = undefined; break ${breakLabel};\n`;
	}

	return code;
}

/**
 * Builds a return-style (not break-style) chain for use inside dispatch_N
 * sub-functions.
 */
function buildLayerReturn(
	j: number,
	handlers: InternalHandler[],
	indent: string,
): string {
	if (j >= handlers.length) {
		return `${indent}return undefined;\n`;
	}

	const handler = handlers[j];
	const needsNext = typeof handler === "function" && handler.length > 1;
	let code = "";

	if (needsNext) {
		code += `${indent}async function dispatch_${j}() {\n`;
		code += buildLayerReturn(j + 1, handlers, `${indent}  `);
		code += `${indent}}\n`;

		code += `${indent}let nextCalled_${j} = false;\n`;
		code += `${indent}let nextPromise_${j};\n`;
		code += `${indent}const next_${j} = () => {\n`;
		code += `${indent}  if (nextCalled_${j}) throw new Error("next() called multiple times");\n`;
		code += `${indent}  nextCalled_${j} = true;\n`;
		code += `${indent}  nextPromise_${j} = dispatch_${j}();\n`;
		code += `${indent}  return nextPromise_${j};\n`;
		code += `${indent}};\n`;

		code += `${indent}let res_${j} = deps.handlers[${j}](context, next_${j});\n`;
		code += `${indent}if (res_${j} instanceof Promise) res_${j} = await res_${j};\n`;
		code += `${indent}if (res_${j} instanceof Response || res_${j} instanceof Error) return res_${j};\n`;
		// nextCalled_N implies nextPromise_N — drop the redundant guard.
		code += `${indent}if (nextCalled_${j}) return await nextPromise_${j};\n`;
		code += `${indent}return undefined;\n`;
	} else {
		code += `${indent}let res_${j} = deps.handlers[${j}](context);\n`;
		code += `${indent}if (res_${j} instanceof Promise) res_${j} = await res_${j};\n`;
		code += `${indent}return (res_${j} instanceof Response || res_${j} instanceof Error) ? res_${j} : undefined;\n`;
	}

	return code;
}

/**
 * JIT compiles an array of handlers into a single flat async function.
 * This version uses a fully unrolled closure strategy (inspired by Elysia),
 * completely eliminating the recursive switch statement overhead.
 *
 * Why?
 * 1. Zero Switch Statements: Execution flows strictly sequentially.
 * 2. Zero Recursive Functions: No `dispatch` function needed.
 * 3. Monomorphic Next: Each `next_i` is a unique, statically defined closure heavily optimized by V8.
 */
export function buildCompilerSource(
	handlers: InternalHandler[],
	inference: Introspect.Inference,
): string {
	if (handlers.length === 0) {
		return `return () => Promise.resolve(undefined);\n`;
	}

	let code = `  return async function(context) {\n`;

	// Eagerly trigger lazy initializations if we statically proved the handlers will use them.
	// This warms up V8's hidden classes (shapes) upfront, ensuring the user's handler
	// code runs against a fully stabilized object shape without inline cache misses.
	if (inference.query) {
		code += `    context.query();\n`;
	}
	if (inference.headers) {
		code += `    context.header();\n`;
	}

	code += `    let res;\n`;
	code += `    handle_phase: {\n`;
	code += buildLayer(0, handlers, "      ", "res", "handle_phase");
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
	return fn({ handlers });
}

// ── Monolithic Lifecycle JIT Compiler (Phase 1) ─────────────────────────────

export interface LifecycleConfiguration {
	handlers: InternalHandler[];
	middlewares: InternalHandler[];
	hooks: Hooks;
	inference: Introspect.Inference;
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

	// ── Fast path: no hooks, no trace ──────────────────────────────────────────
	// Emit the leanest possible executor — no try/catch, no hook scaffolding.
	// This is the common case for most routes and should be as fast as possible.
	if (!hasAnyHook) {
		let code = `  return async function(context) {\n`;

		if (inference.query) code += `    context.query();\n`;
		if (inference.headers) code += `    context.header();\n`;

		code += `    let res;\n`;
		code += `    handle_phase: {\n`;
		code += buildLayer(0, allHandlers, "      ", "res", "handle_phase");
		code += `    }\n`;
		code += `    if (res instanceof Error) throw res;\n`;
		code += `    return res instanceof Response ? res : new Response("Not Found", { status: 404 });\n`;
		code += `  };\n`;
		return code;
	}

	// ── Full path: hooks and/or trace present ──────────────────────────────────
	let code = `  return async function(context) {\n`;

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
			if (hasTrace) {
				code += `        var crs = [];\n`;
				code += `        const cp = performance.now();\n`;
				code += `        for (let p = 0; p < prs.length; p++) {\n`;
				code += `          crs.push(prs[p].resolveChild[${i}]({ id: contextId, event: "${eventName}", type: "begin", begin: cp, name: deps.hooks.${hookName}[${i}].name || "anonymous_${i}" }));\n`;
				code += `        }\n`;
			}

			code += `        let ret_${i} = deps.hooks.${hookName}[${i}](context${extraArg});\n`;
			code += `        if (ret_${i} instanceof Promise) ret_${i} = await ret_${i};\n`;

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

	code += buildLayer(0, allHandlers, "        ", "res", "handle_phase");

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
			if (hasTrace) {
				code += `      var ecrs = [];\n`;
				code += `      const ecp = performance.now();\n`;
				code += `      for (let p = 0; p < eprs.length; p++) {\n`;
				code += `        ecrs.push(eprs[p].resolveChild[${i}]({ id: contextId, event: "error", type: "begin", begin: ecp, name: deps.hooks.onError[${i}].name || "anonymous_${i}" }));\n`;
				code += `      }\n`;
			}
			code += `      let err_${i} = deps.hooks.onError[${i}](err, context);\n`;
			code += `      if (err_${i} instanceof Promise) err_${i} = await err_${i};\n`;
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
): (context: Context) => Response | undefined | Promise<Response | undefined> {
	const allHandlers = [...middlewares, ...handlers];

	const fns = allHandlers.filter(
		(h) => typeof h === "function",
	) as Handler[];

	// Introspect all functions including hooks
	const allFnsToInspect = [
		...fns,
		...hooks.onRequest,
		...hooks.onBeforeHandle,
		...hooks.onAfterHandle,
		...hooks.onResponse,
		...hooks.onError,
	];
	const inference = introspect(allFnsToInspect as Handler[]);

	const code = buildLifecycleSource({ handlers, middlewares, hooks, inference });
	const fn = new Function("deps", code);

	return fn({
		handlers: allHandlers,
		hooks,
		randomId,
		createTracer,
		SERVEX_REQUEST_ID,
		SERVEX_TRACERS,
	});
}

export * from "./introspect";
