import type { HTMLBundlelike } from "./types";

export async function waitUntil(promise: Promise<unknown>) {
	await Promise.resolve(promise);
}

export const SERVEX_REQUEST_ID = Symbol("ServeXRequestId");
export const SERVEX_TRACE = Symbol("ServeXTrace");
export const SERVEX_TRACERS = Symbol("ServeXTracers");

export const SUPPORTED_METHODS = [
	"get",
	"post",
	"put",
	"delete",
	"patch",
	"options",
	"head",
] as const;

export const isHTMLBundle = (val: any): val is HTMLBundlelike =>
	!!val &&
	(val.toString() === "[object HTMLBundle]" ||
		val.constructor?.name === "HTMLBundle");

export type RuntimeEnvironment =
	| "nodejs"
	| "bun"
	| "deno"
	| "workerd"
	| "unknown";

let _env: RuntimeEnvironment | undefined;

export function getEnvironment(): RuntimeEnvironment {
	if (_env) return _env;

	// @ts-ignore
	if (typeof Bun !== "undefined") {
		_env = "bun";
	}
	// @ts-ignore
	else if (typeof Deno !== "undefined") {
		_env = "deno";
	} else if (
		typeof process !== "undefined" &&
		process.versions &&
		process.versions.node
	) {
		_env = "nodejs";
	} else if (
		typeof navigator !== "undefined" &&
		navigator.userAgent === "Cloudflare-Workers"
	) {
		_env = "workerd";
	} else {
		_env = "unknown";
	}

	return _env;
}

export const randomId =
	typeof crypto === "undefined" || getEnvironment() === "workerd"
		? (): string => {
				let result = "";
				const characters =
					"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
				for (let i = 0; i < 16; i++) {
					result += characters.charAt(Math.floor(Math.random() * 62));
				}
				return result;
		  }
		: (): string => {
				const uuid = crypto.randomUUID();
				return uuid.slice(0, 8) + uuid.slice(24, 32);
		  };
