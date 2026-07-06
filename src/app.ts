import type { ListenCallback, Serve, Server } from "./adapter/server";
import type { ServeXAdapter } from "./adapter/types";
import { WebStandardAdapter } from "./adapter/web-standard";
import { compileRouteLifecycle, type ContextFreeExecutor } from "./compiler";
import {
	compileFetch,
	groupContextFreeRoutes,
	type CompiledFetch,
} from "./compiler/compose-fetch";
import { tryInlineHandler } from "./compiler/inline";
import {
	STREAM_HEADERS,
	TEXT_HTML_HEADERS,
	TEXT_PLAIN_HEADERS,
} from "./context";
import type { Context } from "./context";
import type { ServeXExecutionContext } from "./core/fetch";
import { baseFetch, resolveErrorResponse } from "./core/fetch";
import { RouterAdapter, RouterType } from "./router/adapter";
import type { NormalisePath } from "./router/types";
import type {
    AfterHandleHook,
    Env,
    ErrorHook,
    Handler,
    HookHandler,
    Hooks,
    InlineHandler,
    Method,
    MiddlewareHandler,
    ServerOptions,
    ServerRoute,
    ServeXPlugin,
    ServeXRouter,
    TraceHandler
} from "./types";
import { isHTMLBundle, SUPPORTED_METHODS } from "./utils";

function normalizeStaticPath(path: string): string {
	if (path === "" || path === "/") return "/";
	return path.startsWith("/") ? path : `/${path}`;
}

function isStaticPath(path: string): boolean {
	return !path.includes(":") && !path.includes("*");
}

export class ServeXRequest extends Request {}

export class ServeXRouterImpl<
	E extends Env = Env,
	S = {},
	B extends string = "/",
> implements ServeXRouter<E, S, B>
{
	public _nativeStaticResponse?: boolean;

	public declare static?: ServeXRouter<E, S, B>["static"];

	constructor(
		protected routerAdapter: RouterAdapter,
		protected envAdapter: ServeXAdapter = WebStandardAdapter,
	) {}

	get routes(): ServerRoute[] {
		return this.routerAdapter.routes;
	}

	onResponse(_handler: HookHandler<Context<E>>): this {
		throw new Error(
			"onResponse hook can only be registered on the main ServeXApp instance, not a sub-router.",
		);
	}

	trace(_handler: TraceHandler<Context<E>>): this {
		throw new Error(
			"trace hook can only be registered on the main ServeXApp instance, not a sub-router.",
		);
	}

	// @ts-ignore: Implementation signature
	use(
		pathOrPlugin: string | MiddlewareHandler<Context> | ServeXPlugin,
		...middlewaresOrPlugins: (MiddlewareHandler<Context> | ServeXPlugin)[]
	) {
		if (
			typeof pathOrPlugin === "object" &&
			pathOrPlugin !== null &&
			"setup" in pathOrPlugin
		) {
			pathOrPlugin.setup(this as unknown as ServeXRouter, "");
			return this;
		}

		if (typeof pathOrPlugin === "string") {
			if (
				middlewaresOrPlugins.length === 1 &&
			typeof middlewaresOrPlugins[0] === "object" &&
			middlewaresOrPlugins[0] !== null &&
			"setup" in middlewaresOrPlugins[0]
			) {
				const plugin = middlewaresOrPlugins[0] as ServeXPlugin;
				this.route(pathOrPlugin, (childApp) =>
					plugin.setup(childApp as unknown as ServeXRouter, pathOrPlugin),
				);
				return this;
			}
			this.routerAdapter.pushMiddlewares(
				pathOrPlugin,
				middlewaresOrPlugins as MiddlewareHandler<Context>[],
			);
			return this;
		}

		this.routerAdapter.pushMiddlewares("*", [
			pathOrPlugin as MiddlewareHandler<Context>,
			...(middlewaresOrPlugins as MiddlewareHandler<Context>[]),
		]);
		return this;
	}

	private add(
		method: Method,
		path: string,
		handlers: (Handler<Context> | InlineHandler)[],
	) {
		const finalHandlers = [...handlers];
		for (let i = 0; i < handlers.length; i++) {
			const handler = handlers[i];
			if (
				typeof handler !== "function" &&
				!(
					typeof handler === "object" &&
					handler !== null &&
					"__validator" in handler
				)
			) {
				const inlineVal = handler;
				let routeHandler: Handler<Context>;

				if (inlineVal instanceof Response) {
					routeHandler = () => inlineVal.clone();
				} else if (isHTMLBundle(inlineVal)) {
					routeHandler = () =>
						this.envAdapter.staticFile
							? this.envAdapter.staticFile(inlineVal.index)
							: new Response("Static file serving not supported by adapter", {
									status: 500,
								});
				} else if (typeof inlineVal === "object" && inlineVal !== null) {
					routeHandler = (c: Context) => c.json(inlineVal);
				} else {
					routeHandler = (c) => c.text(String(inlineVal));
				}
				finalHandlers[finalHandlers.length - 1] = routeHandler;

				// Track native static route if supported
				if (
					method === "GET" &&
					this._nativeStaticResponse &&
					!path.includes(":") &&
					!path.includes("*") &&
					finalHandlers.length === 1
				) {
					// 1. Assert the initialization to satisfy Error 2322
					if (!this.static) {
						this.static = {} as ServeXRouter<E, S, B>["static"];
					}

					let res: Response;
					if (inlineVal instanceof Response) {
						res = inlineVal;
					} else if (isHTMLBundle(inlineVal)) {
						res = this.envAdapter.staticFile
							? this.envAdapter.staticFile(inlineVal.index)
							: new Response("Static file serving not supported by adapter", {
									status: 500,
								});
					} else if (typeof inlineVal === "object" && inlineVal !== null) {
						res = new Response(JSON.stringify(inlineVal), {
							headers: { "Content-Type": "application/json; charset=UTF-8" },
						});
					} else {
						res = new Response(String(inlineVal), {
							headers: { "Content-Type": "text/plain; charset=UTF-8" },
						});
					}

					// 2. Cast to a mutable Record to bypass Errors 2532 and 2862
					(this.static as Record<string, Response>)[path] = res;
				}
			}
		}

		this.routerAdapter.addRoute({
			method,
			path,
			handlers: finalHandlers,
		});
		return this;
	}

	// @ts-ignore: Implementation signature
	get(path: string, ...handlers: Handler[]) {
		return this.add("GET", path, handlers);
	}
	// @ts-ignore: Implementation signature
	post(path: string, ...handlers: Handler[]) {
		return this.add("POST", path, handlers);
	}
	// @ts-ignore: Implementation signature
	put(path: string, ...handlers: Handler[]) {
		return this.add("PUT", path, handlers);
	}
	// @ts-ignore: Implementation signature
	delete(path: string, ...handlers: Handler[]) {
		return this.add("DELETE", path, handlers);
	}
	// @ts-ignore: Implementation signature
	patch(path: string, ...handlers: Handler[]) {
		return this.add("PATCH", path, handlers);
	}
	// @ts-ignore: Implementation signature
	options(path: string, ...handlers: Handler[]) {
		return this.add("OPTIONS", path, handlers);
	}
	// @ts-ignore: Implementation signature
	head(path: string, ...handlers: Handler[]) {
		return this.add("HEAD", path, handlers);
	}
	// @ts-ignore: Implementation signature
	all(path: string, ...handlers: Handler[]) {
		SUPPORTED_METHODS.forEach((m) => {
			this.add(m.toUpperCase() as Method, path, handlers);
		});
		return this;
	}

	// @ts-ignore: Implementation signature
	route(
		path: string,
		fnOrApp:
			| ServeXRouterImpl<E, unknown, string>
			| ((r: ServeXRouter<E, {}, string>) => unknown),
	) {
		if (fnOrApp instanceof ServeXRouterImpl) {
			this.routerAdapter.addSubTrie(path, fnOrApp.routerAdapter);
			//@ts-expect-error
			return this as ServeXRouter<E, {}, string>;
		}

		const childRouter = new RouterAdapter({
			type: this.routerAdapter.type,
		});
		const childServeXRouter = new ServeXRouterImpl<E, {}, string>(
			childRouter,
			this.envAdapter,
		);
		(fnOrApp as (r: ServeXRouter<E, {}, string>) => unknown)(
			childServeXRouter as unknown as ServeXRouter<E, {}, string>,
		);
		this.routerAdapter.addSubTrie(path, childRouter);
		return this as unknown as ServeXRouter<E, {}, string>;
	}

	mount<P extends string>(
		path: P,
		fetchFn: (
			request: Request,
			env?: unknown,
			ctx?: unknown,
		) => Response | Promise<Response>,
	): ServeXRouter<E, S, B> {
		// Strip trailing slash if present to ensure the wildcard matches correctly
		const normalizedPath =
			path.endsWith("/") && path !== "/" ? path.slice(0, -1) : path;

		const handler = (c: Context) => {
			const req = c.req;
			const url = new URL(req.url);

			// Strip the mount path from the URL
			let newPathname = url.pathname.slice(normalizedPath.length);
			if (!newPathname.startsWith("/")) {
				newPathname = `/${newPathname}`;
			}
			url.pathname = newPathname;

			// Create a new request with the stripped URL
			const newReq = new Request(url.toString(), req);
			return fetchFn(newReq, c.env, c.executionCtx);
		};

		// Mount a catch-all route at the specified path
		this.all(`${normalizedPath}/*`, handler);

		// Also map the exact path without trailing slash
		this.all(normalizedPath, handler);

		return this as unknown as ServeXRouter<E, S, B>;
	}

	/**
	 * Handle an incoming `Request`.
	 * Note: This method is only fully implemented on the main application instance
	 * returned by `createServer()`.
	 */
	fetch = (
		_request: Request,
		_env?: Record<string, unknown>,
		_executionCtx?: unknown,
	): Response | Promise<Response> => {
		throw new Error(
			"Cannot call fetch() on a sub-router. Please ensure you are calling fetch() on the main application instance created by createServer().",
		);
	};

	/** @see fetch */
	request = (
		_input: RequestInfo,
		_init?: RequestInit,
	): Response | Promise<Response> => {
		throw new Error(
			"Cannot call request() on a sub-router. Please ensure you are calling request() on the main application instance created by createServer().",
		);
	};

	/**
	 * Start the server.
	 * Note: This method is only fully implemented on the main application instance
	 * returned by `createServer()`.
	 */
	listen(
		_options: string | number | Partial<Serve>,
		_callback?: ListenCallback,
	): Server {
		throw new Error(
			"Cannot call listen() on a sub-router. Please ensure you are calling listen() on the main application instance created by createServer().",
		);
	}
}

export class ServeXApp<
	E extends Env = Env,
	S = {},
	B extends string = "/",
> extends ServeXRouterImpl<E, S, B> {
	public hooks: Hooks<E> = {
		onRequest: [],
		onBeforeHandle: [],
		onAfterHandle: [],
		onError: [],
		onResponse: [],
		trace: [],
	};

	/**
	 * The literal base path this app is scoped to.
	 * Always starts with `/`, never ends with `/` (except for the root `"/"`).
	 * Typed as the literal `B` so RPC clients can read it from `typeof app`.
	 */
	public readonly basePath: B;
	public _nativeStaticResponse: boolean = false;
	private _compiled = false;
	/** GET/POST:path → context-free executor; bypasses router.match in fetch. */
	readonly contextFreeRoutes = new Map<string, ContextFreeExecutor>();
	private readonly contextFreeInlines = new Map<string, string>();
	private _compiledFetch?: CompiledFetch;

	constructor(
		router: RouterAdapter,
		private middlewares: Handler<Context>[],
		basePath: B = "/" as B,
		public debug: boolean = false,
		public aot: boolean = false,
		public jit: boolean = true,
		nativeStaticResponse: boolean = false,
		public bareResponseHeaders: boolean = false,
		envAdapter: ServeXAdapter = WebStandardAdapter,
	) {
		super(router, envAdapter);
		this._nativeStaticResponse = nativeStaticResponse;
		// normalisePath at runtime; cast to B since the normalised form is the
		// contract the user agreed to when writing the literal.
		this.basePath = normalisePath(basePath) as B;
		this.installFetch();
	}

	onRequest(handler: HookHandler<Context<E>>) {
		this.hooks.onRequest.push(handler);
		return this;
	}

	compile(): this {
		this.contextFreeRoutes.clear();
		this.contextFreeInlines.clear();
		this._compiledFetch = undefined;

		for (const route of this.routerAdapter.routes) {
			const methodsToMatch = (
				route.method === "ALL" ? SUPPORTED_METHODS : [route.method]
			) as Method[];

			if (!isStaticPath(route.path)) continue;

			const path = normalizeStaticPath(route.path);

			for (const method of methodsToMatch) {
				const matched = this.routerAdapter.match(method, path);
				if (!matched?.handlers || !matched.store) continue;

				if (!matched.store.executor) {
					matched.store.executor = compileRouteLifecycle(
						Array.isArray(matched.handlers)
							? matched.handlers
							: [matched.handlers],
						[],
						this.hooks as unknown as Hooks<Env>,
					);
				}

				const executor = matched.store.executor as ContextFreeExecutor & {
					contextFree?: boolean;
				};
				if (executor.contextFree) {
					const key = `${method}:${path}`;
					this.contextFreeRoutes.set(key, executor);
					const handlerFn = (
						Array.isArray(matched.handlers)
							? matched.handlers[0]
							: matched.handlers
					) as Function;
					const inlined = tryInlineHandler(handlerFn);
					if (inlined) this.contextFreeInlines.set(key, inlined.code);
				}
			}
		}

		if (this.jit && this.contextFreeRoutes.size > 0) {
			const entries = [...this.contextFreeRoutes.entries()].map(
				([key, handler]) =>
					[key, handler, this.contextFreeInlines.get(key) ?? null] as const,
			);
			const grouped = groupContextFreeRoutes(entries);
			this._compiledFetch = compileFetch(
				{
					basePath: this.basePath,
					routes: grouped.routes,
					executors: grouped.executors,
					inlineBodies: grouped.inlineBodies,
					bareResponseHeaders: this.bareResponseHeaders,
				},
				{
					dynamicFetch: (request, env, executionCtx) =>
						this.dispatchFetch(request, env, executionCtx),
					resolveError: (error) => resolveErrorResponse(error, this.debug),
					executors: grouped.executors,
					TEXT_PLAIN_HEADERS,
					TEXT_HTML_HEADERS,
					STREAM_HEADERS,
				},
			);
		}

		this._compiled = true;
		this.installFetch();
		return this;
	}

	/** Point `fetch` at the compiled handler when available (zero wrapper overhead). */
	private installFetch(): void {
		if (this._compiledFetch) {
			const compiled = this._compiledFetch;
			this.fetch = (request, env?, executionCtx?) =>
				compiled(request, env, executionCtx);
			return;
		}

		this.fetch = (request, env?, executionCtx?) => {
			this.ensureCompiled();
			if (this._compiledFetch) {
				return this._compiledFetch(request, env, executionCtx);
			}
			return this.dispatchFetch(request, env, executionCtx);
		};
	}

	/** Pre-compile route executors when JIT is enabled. */
	ensureCompiled(): void {
		if (this.jit && !this._compiled) this.compile();
	}

	/**
	 * Bun `routes` table: static Response literals plus context-free GET handlers.
	 * Used when `nativeStaticResponse` is enabled.
	 */
	getNativeRoutes():
		| Record<string, Response | Record<string, () => Response>>
		| undefined {
		if (!this._nativeStaticResponse) return undefined;

		const routes: Record<string, Response | Record<string, () => Response>> =
			{};

		if (this.static) {
			for (const [path, response] of Object.entries(
				this.static as Record<string, Response>,
			)) {
				routes[path] = response;
			}
		}

		this.ensureCompiled();
		for (const [key, handler] of this.contextFreeRoutes) {
			const sep = key.indexOf(":");
			const method = key.slice(0, sep);
			const path = key.slice(sep + 1);
			if (method !== "GET" || routes[path]) continue;
			routes[path] = { GET: handler };
		}

		return Object.keys(routes).length > 0 ? routes : undefined;
	}
	onBeforeHandle(handler: HookHandler<Context<E>>) {
		this.hooks.onBeforeHandle.push(handler);
		return this;
	}
	onAfterHandle(handler: AfterHandleHook<Context<E>>) {
		this.hooks.onAfterHandle.push(handler);
		return this;
	}
	onError(handler: ErrorHook<Context<E>>) {
		this.hooks.onError.push(handler);
		return this;
	}
	onResponse(handler: HookHandler<Context<E>>) {
		this.hooks.onResponse.push(handler);
		return this;
	}
	trace(handler: TraceHandler<Context<E>>) {
		this.hooks.trace.push(handler as never);
		return this;
	}

	// @ts-ignore: Implementation signature
	use(
		pathOrPlugin: string | MiddlewareHandler<Context> | ServeXPlugin,
		...middlewaresOrPlugins: (MiddlewareHandler<Context> | ServeXPlugin)[]
	) {
		if (
			typeof pathOrPlugin === "object" &&
			pathOrPlugin !== null &&
			"setup" in pathOrPlugin
		) {
			super.use(pathOrPlugin as ServeXPlugin);
			return this;
		}

		if (typeof pathOrPlugin === "string") {
			if (
				middlewaresOrPlugins.length === 1 &&
				typeof middlewaresOrPlugins[0] === "object" &&
				middlewaresOrPlugins[0] !== null &&
				"setup" in (middlewaresOrPlugins[0] as object)
			) {
				super.use(pathOrPlugin as string, middlewaresOrPlugins[0] as ServeXPlugin);
				return this;
			}
			if (pathOrPlugin === "*" || pathOrPlugin === "/*") {
				this.middlewares.push(
					...(middlewaresOrPlugins as MiddlewareHandler<Context>[]),
				);
				this.routerAdapter.pushMiddlewares(
					"*",
					middlewaresOrPlugins as MiddlewareHandler<Context>[],
				);
			} else {
				this.routerAdapter.pushMiddlewares(
					pathOrPlugin,
					middlewaresOrPlugins as MiddlewareHandler<Context>[],
				);
			}
			return this;
		}
		this.middlewares.push(
			pathOrPlugin as MiddlewareHandler<Context>,
			...(middlewaresOrPlugins as MiddlewareHandler<Context>[]),
		);
		this.routerAdapter.pushMiddlewares("*", [
			pathOrPlugin as MiddlewareHandler<Context>,
			...(middlewaresOrPlugins as MiddlewareHandler<Context>[]),
		]);
		return this;
	}

	fetch = (
		request: Request,
		env?: Record<string, unknown>,
		executionCtx?: unknown,
	): Promise<Response> | Response => {
		this.ensureCompiled();
		if (this._compiledFetch) {
			return this._compiledFetch(request, env, executionCtx);
		}
		return this.dispatchFetch(request, env, executionCtx);
	};

	/** Full request dispatch — used as fallback from compiled fetch. */
	private dispatchFetch(
		request: Request,
		env?: Record<string, unknown>,
		executionCtx?: unknown,
	): Promise<Response> | Response {
		const url = request.url;
		const queryIndex = url.indexOf("?", 8);
		const pathIdx = url.indexOf("/", 8);

		let pathname: string;
		if (pathIdx === -1) {
			pathname = "/";
		} else {
			pathname = decodeURI(
				url.substring(pathIdx, queryIndex === -1 ? url.length : queryIndex),
			);
		}

		if (this.basePath !== "/") {
			if (!pathname.startsWith(this.basePath)) {
				return new Response(
					JSON.stringify({
						statusCode: 404,
						error: "Not Found",
						message: "Not Found",
					}),
					{
						status: 404,
						headers: { "Content-Type": "application/json; charset=UTF-8" },
					},
				);
			}
			pathname = pathname.slice(this.basePath.length) || "/";
		}

		const method = request.method as Method;

		const fastHandler = this.contextFreeRoutes.get(`${method}:${pathname}`);
		if (fastHandler) {
			try {
				return fastHandler();
			} catch (error) {
				return resolveErrorResponse(error, this.debug);
			}
		}

		return baseFetch(
			this.routerAdapter,
			request,
			method,
			pathname,
			this.middlewares,
			this.hooks as unknown as Hooks,
			env,
			executionCtx as ServeXExecutionContext | undefined,
			this.debug,
			this.jit,
		);
	}

	request = (
		input: RequestInfo,
		init?: RequestInit,
	): Promise<Response> | Response => {
		return this.fetch(new ServeXRequest(input, init));
	};

	listen(
		options: string | number | Partial<Serve>,
		callback?: ListenCallback,
	): Server {
		if (this.jit) {
			this.compile();
		}

		return this.envAdapter.listen(this)(options, callback);
	}
}

export function createServer<E extends Env = Env, B extends string = "/">(
	options: ServerOptions<B> = {} as ServerOptions<B>,
): ServeXRouter<E, {}, NormalisePath<B>> & ServeXApp<E, {}, NormalisePath<B>> {
	const {
		router = RouterType.SONIC,
		middlewares = [],
		basePath,
		debug = false,
		aot = true,
		jit = true,
		nativeStaticResponse = false,
		bareResponseHeaders = false,
		adapter = WebStandardAdapter,
	} = options;
	const routerAdapter = new RouterAdapter({
		type: router,
	});

	return new ServeXApp<E, {}, NormalisePath<B>>(
		routerAdapter,
		middlewares,
		basePath as NormalisePath<B>,
		debug,
		aot,
		jit,
		nativeStaticResponse,
		bareResponseHeaders,
		adapter,
	) as ServeXRouter<E, {}, NormalisePath<B>> &
		ServeXApp<E, {}, NormalisePath<B>>;
}

/**
 * Normalises a base path:
 *  - Ensures it starts with "/".
 *  - Strips any trailing slash (except for root "/").
 * @internal
 */
export function normalisePath(path: string): string {
	if (!path || path === "/") return "/";
	const withLeading = path.startsWith("/") ? path : `/${path}`;
	return withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}
