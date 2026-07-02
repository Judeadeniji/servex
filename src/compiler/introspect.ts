import type { Handler } from "../types";
import { getEnvironment } from "../utils";

export namespace Introspect {
	export interface Inference {
		query: boolean;
		params: boolean;
		body: boolean; // formData, urlEncoded, req.json
		headers: boolean; // req.headers or header()
		valid: boolean; // valid()
	}

	export interface Settings {
		/**
		 * Cache cleanup interval.
		 * @default 4 * 60 * 1000 + 55 * 1000
		 */
		gcTime?: number | null;
	}
}

let pendingGC: Timer | undefined;
let caches: Record<string, Introspect.Inference> = Object.create(null);

/**
 * Generate a simple checksum for caching based on function string.
 */
function checksum(s: string): string {
	let hash = 0;
	for (let i = 0; i < s.length; i++) {
		hash = (hash << 5) - hash + s.charCodeAt(i);
		hash |= 0;
	}
	return hash.toString();
}

/**
 * Clear the introspection cache periodically to free memory.
 */
export function clearCache(delay?: number | null) {
	if (delay === null || getEnvironment() === "workerd") return;
	if (delay === undefined) delay = 4 * 60 * 1000 + 55 * 1000;

	if (pendingGC) clearTimeout(pendingGC);

	pendingGC = setTimeout(() => {
		caches = Object.create(null);
		pendingGC = undefined;
	}, delay);

	if (pendingGC.unref) pendingGC.unref();
}

/**
 * Merge two inference objects together.
 */
export function mergeInference(
	a: Introspect.Inference,
	b: Introspect.Inference,
): Introspect.Inference {
	return {
		query: a.query || b.query,
		params: a.params || b.params,
		body: a.body || b.body,
		headers: a.headers || b.headers,
		valid: a.valid || b.valid,
	};
}

/**
 * Introspect a ServeX handler to determine which parts of the Context it accesses.
 * This is useful for JIT optimizations to avoid unnecessary parsing.
 *
 * Note: ServeX context exposes methods (e.g. \`c.query()\`), so this primarily looks for
 * method calls on the context parameter or its aliases, unlike Elysia which uses destructuring.
 */
export function introspect(
	handlers: Handler[],
	settings: Introspect.Settings = {},
): Introspect.Inference {
	let inference: Introspect.Inference = {
		query: false,
		params: false,
		body: false,
		headers: false,
		valid: false,
	};

	for (let i = 0; i < handlers.length; i++) {
		const fn = handlers[i];
		if (typeof fn !== "function") continue;

		const content = fn.toString();
		const key = checksum(content);

		const cached = caches[key];
		if (cached) {
			inference = mergeInference(inference, cached);
			continue;
		}

		clearCache(settings.gcTime);

		const fnInference: Introspect.Inference = {
			query: false,
			params: false,
			body: false,
			headers: false,
			valid: false,
		};

		// Strip comments and strings to prevent false positives
		// from things like `// TODO: use .query()` or `console.log(".query(")`
		const cleanContent = content
			.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "") // Remove block and line comments
			.replace(/(["'`])(?:(?=(\\?))\2.)*?\1/g, ""); // Remove string literals

		// ServeX context is usually the first parameter.
		// Because it uses methods that rely on `this`, destructuring methods is unsafe and rare.
		// We can do a fast regex check for method accesses.

		if (
			cleanContent.includes(".query(") ||
			cleanContent.includes(".queries(")
		) {
			fnInference.query = true;
		}
		if (cleanContent.includes(".params(")) {
			fnInference.params = true;
		}
		if (
			cleanContent.includes(".formData(") ||
			cleanContent.includes(".urlEncoded(") ||
			cleanContent.includes(".json()") ||
			cleanContent.includes(".req")
		) {
			fnInference.body = true;
		}
		if (
			cleanContent.includes(".header(") ||
			cleanContent.includes(".headers(")
		) {
			fnInference.headers = true;
		}
		if (cleanContent.includes(".valid(")) {
			fnInference.valid = true;
		}

		caches[key] = fnInference;
		inference = mergeInference(inference, fnInference);

		// If everything is already accessed, we can short-circuit early
		if (
			inference.query &&
			inference.params &&
			inference.body &&
			inference.headers &&
			inference.valid
		) {
			break;
		}
	}

	return inference;
}
