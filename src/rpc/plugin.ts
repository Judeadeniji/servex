import { HttpException } from "../http-exception";
import type { JSONValue } from "../types";
import { RPCError } from "./error";
import { composeMiddlewares } from "./middleware";
import { type CompileOptions, compileRoutes } from "./router";
import type {
	RPCContext,
	RPCPluginInstance,
} from "./types";
import { validateInput, validateOutput } from "./validation";

export type RPCPluginOptions = CompileOptions;

export function rpc<R extends Record<string, unknown>>(
	registry: R,
	options: Omit<RPCPluginOptions, "prefix"> = {},
): RPCPluginInstance<R> {
	return {
		name: "servex-rpc",
		registry,
		setup: (app, prefix) => {
			const routeMap = compileRoutes(registry, { ...options, prefix });

			for (const route of routeMap.values()) {
				// Strip prefix from the route's httpPath because the `app` is a sub-router
				// that is already mounted at `prefix` (e.g. `app.use('/rpc', plugin)`).
				const routePath = route.httpPath.startsWith(prefix) 
					? route.httpPath.slice(prefix.length) || "/" 
					: route.httpPath;

				app.post(routePath, async (ctx) => {
					let body: unknown;
					try {
						body = await ctx.req.json();
					} catch {
						return ctx.error(400, "Invalid JSON body", null, "VALIDATION_ERROR");
					}

					// Build RPC context (extends ServeX context)
					const rpcCtx: RPCContext = Object.assign(ctx, {
						rpc: { fn: route.path, input: body },
					});

					try {
						// Validate input
						const validatedInput = await validateInput(
							route.fn.inputSchema,
							body,
						);

						// Run middleware chain + handler
						let output: unknown;
						const composed = composeMiddlewares(route.middlewareChain);

						await composed(rpcCtx, async () => {
							output = await route.fn.handler(validatedInput, rpcCtx);
						});

						if (output instanceof RPCError) {
							return output;
						}

						if (output instanceof Error) {
							throw output;
						}

						// Validate output
						const validatedOutput = await validateOutput(
							route.fn.outputSchema,
							output,
						);

						const isJSON = (val: unknown): val is JSONValue => true;
						if (isJSON(validatedOutput)) {
							return ctx.json({ ok: true, data: validatedOutput });
						}
						throw new HttpException({
							statusCode: 500,
							error: "INTERNAL_ERROR",
							message: "Invalid JSON output",
						});
					} catch (err) {
						if (err instanceof RPCError) {
							return err;
						}

						if (err instanceof HttpException) {
							return new RPCError(
								String(err.error),
								err.message,
								err.data as JSONValue | undefined,
								err.statusCode,
							);
						}

						// Unknown error — don't leak internals
						console.error("[ServeX RPC] Unhandled error:", err);
						return ctx.error(
							500,
							"An unexpected error occurred",
							null,
							"INTERNAL_ERROR",
						);
					}
				});
			}

			return app;
		},
	};
}
