import type { Context } from "../context";
import type { InternalHandler } from "../types";
import { type Introspect, introspect } from "./introspect";

function buildLayer(j: number, handlers: InternalHandler[]): string {
	if (j >= handlers.length) {
		return `    return undefined;\n`;
	}

	const handler = handlers[j];
	const needsNext = typeof handler === "function" && handler.length > 1;
	let code = ``;

	if (needsNext) {
		code += `    let nextCalled_${j} = false;\n`;
		code += `    let nextPromise_${j};\n`;
		code += `    const next_${j} = () => {\n`;
		code += `      if (nextCalled_${j}) throw new Error("next() called multiple times");\n`;
		code += `      nextCalled_${j} = true;\n`;
		code += `      let pRes_${j} = (() => {\n`;
		code += buildLayer(j + 1, handlers);
		code += `      })();\n`;
		code += `      let p_${j} = pRes_${j} instanceof Promise ? pRes_${j} : Promise.resolve(pRes_${j});\n`;
		code += `      nextPromise_${j} = p_${j};\n`;
		code += `      return p_${j};\n`;
		code += `    };\n`;

		code += `    let res_${j} = deps.handlers[${j}](context, next_${j});\n`;
		code += `    if (res_${j} instanceof Promise) {\n`;
		code += `      return res_${j}.then(r_${j} => {\n`;
		code += `        if (r_${j} instanceof Response || r_${j} instanceof Error) return r_${j};\n`;
		code += `        if (nextCalled_${j} && nextPromise_${j}) return nextPromise_${j};\n`;
		code += `        return undefined;\n`;
		code += `      });\n`;
		code += `    }\n`;
		code += `    if (res_${j} instanceof Response || res_${j} instanceof Error) return res_${j};\n`;
		code += `    if (nextCalled_${j} && nextPromise_${j}) return nextPromise_${j};\n`;
		code += `    return undefined;\n`;
	} else {
		code += `    let res_${j} = deps.handlers[${j}](context);\n`;
		code += `    if (res_${j} instanceof Promise) {\n`;
		code += `      return res_${j}.then(r_${j} => (r_${j} instanceof Response || r_${j} instanceof Error) ? r_${j} : undefined);\n`;
		code += `    }\n`;
		code += `    return (res_${j} instanceof Response || res_${j} instanceof Error) ? res_${j} : undefined;\n`;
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
 * 2. Zero Recursive Functions: No \`dispatch\` function needed.
 * 3. Monomorphic Next: Each \`next_i\` is a unique, statically defined closure heavily optimized by V8.
 */
export function buildCompilerSource(
	handlers: InternalHandler[],
	inference: Introspect.Inference,
): string {
	if (handlers.length === 0) {
		return `return () => Promise.resolve(undefined);\n`;
	}

	let code = `  return function(context) {\n`;

	// Eagerly trigger lazy initializations if we statically proved the handlers will use them.
	// This warms up V8's hidden classes (shapes) upfront, ensuring the user's handler
	// code runs against a fully stabilized object shape without inline cache misses.
	if (inference.query) {
		code += `    context.query();\n`;
	}
	if (inference.headers) {
		code += `    context.header();\n`;
	}

	code += buildLayer(0, handlers);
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

export * from "./introspect";
