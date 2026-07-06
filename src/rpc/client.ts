import type { JSONValue } from "../types";
import { RPCError } from "./error";
import { err, ok } from "./result";
import type { InferClientFromRegistry, RPCRegistry } from "./types";

export type RPCClientOptions = {
	baseURL: string;
	prefix?: string;
	hash?: (path: string) => string;
	fetch?: typeof globalThis.fetch;
};

export function createRPCClient<T>(
	options: RPCClientOptions,
): T extends { registry: infer R extends RPCRegistry }
	? InferClientFromRegistry<R>
	: InferClientFromRegistry<Record<string, never>> {
	return createProxy(options, []) as unknown as T extends {
		registry: infer R extends RPCRegistry;
	}
		? InferClientFromRegistry<R>
		: InferClientFromRegistry<Record<string, never>>;
}

function createProxy(
	options: RPCClientOptions,
	path: string[],
	precomputedPath?: string,
): unknown {
	const cache = new Map<string, unknown>();

	const endpointPath =
		precomputedPath ??
		(options.hash
			? `${options.baseURL}${options.prefix ?? "/rpc"}/${options.hash(path.join("."))}`
			: `${options.baseURL}${options.prefix ?? "/rpc"}${path.length > 0 ? `/${path.join("/")}` : ""}`);

	return new Proxy(
		() => {},
		{
			get(_, key: string) {
				if (typeof key !== "string" || key === "then") {
					return undefined;
				}
				let cached = cache.get(key);
				if (!cached) {
					cached = createProxy(options, [...path, key]);
					cache.set(key, cached);
				}
				return cached;
			},

			async apply(_, __, args) {
				const fetcher = options.fetch ?? globalThis.fetch;
				const response = await fetcher(endpointPath, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(args[0] ?? {}),
				});

				const data = await response.json();

				if (!data.ok || response.status >= 400) {
					const errPayload = data.error ?? {};
					const errCode = errPayload.code ?? data.error ?? "INTERNAL_ERROR";
					const errMessage =
						errPayload.message ?? data.message ?? "RPC error";
					const errData = (errPayload.data ?? data.data) as
						| JSONValue
						| undefined;

					return err(
						new RPCError(
							String(errCode),
							String(errMessage),
							errData,
							response.status,
						),
					);
				}

				return ok(data.data);
			},
		},
	);
}
