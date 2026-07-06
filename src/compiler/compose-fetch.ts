export type CompiledFetch = (
	request: Request,
	env?: Record<string, unknown>,
	executionCtx?: unknown,
) => Response | Promise<Response>;

export interface ComposeFetchRoute {
	path: string;
	methods: Array<{ method: string; executorIndex: number }>;
}

export interface ComposeFetchConfig {
	basePath: string;
	routes: ComposeFetchRoute[];
	executors: Array<() => Response>;
	/** Parallel to executor indices — direct Response expression when known. */
	inlineBodies?: Array<string | null>;
	/** Omit explicit headers on static text responses (benchmark-only). */
	bareResponseHeaders?: boolean;
}

export interface ComposeFetchDeps {
	dynamicFetch: CompiledFetch;
	resolveError: (error: unknown) => Response;
	executors: Array<() => Response>;
	TEXT_PLAIN_HEADERS: Readonly<Record<string, string>>;
	TEXT_HTML_HEADERS: Readonly<Record<string, string>>;
	STREAM_HEADERS: Readonly<Record<string, string>>;
}

/** Replace `deps.*_HEADERS` references with frozen literals in hot-path codegen. */
export function resolveInlineBody(
	body: string,
	deps: Pick<
		ComposeFetchDeps,
		"TEXT_PLAIN_HEADERS" | "TEXT_HTML_HEADERS" | "STREAM_HEADERS"
	>,
): string {
	return body
		.replaceAll("deps.TEXT_PLAIN_HEADERS", JSON.stringify(deps.TEXT_PLAIN_HEADERS))
		.replaceAll("deps.TEXT_HTML_HEADERS", JSON.stringify(deps.TEXT_HTML_HEADERS))
		.replaceAll("deps.STREAM_HEADERS", JSON.stringify(deps.STREAM_HEADERS));
}

/**
 * Strip explicit text/html headers from static 200 responses in compiled fetch.
 * Bun allocates heavily when a `headers` init is passed. Opt-in only — omitting
 * `Content-Type` is not HTTP-spec faithful and can break clients.
 */
export function optimizeComposeInline(body: string): string {
	const plain = body.match(
		/^new Response\((["'].*?["']), \{ status: 200, headers: \{[^}]*\} \}\)$/,
	);
	if (plain) return `new Response(${plain[1]})`;

	const html = body.match(
		/^new Response\((["'].*?["']), \{ status: 200, headers: \{"Content-Type":"text\/html; charset=UTF-8"\} \}\)$/,
	);
	if (html) return `new Response(${html[1]})`;

	const num = body.match(
		/^new Response\(String\((-?\d+(?:\.\d+)?)\), \{ status: 200, headers: \{[^}]*\} \}\)$/,
	);
	if (num) return `new Response(String(${num[1]}))`;

	return body;
}

/** Build grouped static routes from `METHOD:path` context-free entries. */
export function groupContextFreeRoutes(
	entries: Iterable<[string, () => Response, string | null]>,
): Pick<ComposeFetchConfig, "routes" | "executors" | "inlineBodies"> {
	const byPath = new Map<string, Map<string, number>>();
	const executors: Array<() => Response> = [];
	const inlineBodies: Array<string | null> = [];

	for (const [key, handler, inline] of entries) {
		const sep = key.indexOf(":");
		const method = key.slice(0, sep);
		const path = key.slice(sep + 1);

		if (!byPath.has(path)) byPath.set(path, new Map());
		const idx = executors.length;
		executors.push(handler);
		inlineBodies.push(inline);
		byPath.get(path)!.set(method, idx);
	}

	const routes: ComposeFetchRoute[] = [];
	for (const [path, methods] of byPath) {
		routes.push({
			path,
			methods: [...methods.entries()].map(([method, executorIndex]) => ({
				method,
				executorIndex,
			})),
		});
	}

	return { routes, executors, inlineBodies };
}

function emitRouteReturn(
	code: string,
	executorIndex: number,
	inlineBodies: Array<string | null> | undefined,
	indent: string,
): string {
	const inline = inlineBodies?.[executorIndex];
	if (inline) {
		return `${code}${indent}return ${inline};\n`;
	}
	let out = `${code}${indent}try {\n`;
	out += `${indent}  return deps.executors[${executorIndex}]();\n`;
	out += `${indent}} catch (e) {\n`;
	out += `${indent}  return deps.resolveError(e);\n`;
	out += `${indent}}\n`;
	return out;
}

/**
 * Emits a compiled `fetch` with inlined URL parsing and a static-path
 * `switch` for context-free routes (Elysia `composeGeneralHandler` style).
 */
export function buildComposeFetchSource(config: ComposeFetchConfig): string {
	const { basePath, routes, inlineBodies } = config;
	const singleRoute =
		routes.length === 1 && routes[0].methods.length === 1 && basePath === "/";

	let code = "return function(request, env, executionCtx) {\n";

	if (!singleRoute) {
		code += "  const u = request.url;\n";
		code += "  const s = u.indexOf('/', 8);\n";
		code += "  const qi = u.indexOf('?', s + 1);\n";
		code += "  let p = s === -1 ? '/' : u.substring(s, qi === -1 ? undefined : qi);\n";

		if (basePath !== "/") {
			code += `  if (!p.startsWith(${JSON.stringify(basePath)})) return deps.dynamicFetch(request, env, executionCtx);\n`;
			code += `  p = p.slice(${basePath.length}) || '/';\n`;
		}
	}

	if (routes.length > 0) {
		code += "  const m = request.method;\n";

		if (singleRoute) {
			const route = routes[0];
			const { method, executorIndex } = route.methods[0];
			code += `  if (m === ${JSON.stringify(method)}) {\n`;
			code += "    const u = request.url;\n";
			code += "    const s = u.indexOf('/', 8);\n";
			code += "    const qi = u.indexOf('?', s + 1);\n";
			code += `    const p = s === -1 ? '/' : u.substring(s, qi === -1 ? undefined : qi);\n`;
			code += `    if (p === ${JSON.stringify(route.path)}) {\n`;
			code = emitRouteReturn(code, executorIndex, inlineBodies, "      ");
			code += "    }\n";
			code += "  }\n";
		} else {
			code += "  map: switch (p) {\n";

			for (const route of routes) {
				code += `    case ${JSON.stringify(route.path)}:\n`;
				code += "      switch (m) {\n";
				for (const { method, executorIndex } of route.methods) {
					code += `        case ${JSON.stringify(method)}:\n`;
					code = emitRouteReturn(code, executorIndex, inlineBodies, "          ");
				}
				code += "        default: break map;\n";
				code += "      }\n";
			}

			code += "  }\n";
		}
	}

	code += "  return deps.dynamicFetch(request, env, executionCtx);\n";
	code += "};\n";
	return code;
}

export function compileFetch(
	config: ComposeFetchConfig,
	deps: ComposeFetchDeps,
): CompiledFetch {
	const resolvedInlines = config.inlineBodies?.map((body) => {
		if (!body) return null;
		const resolved = resolveInlineBody(body, deps);
		return config.bareResponseHeaders
			? optimizeComposeInline(resolved)
			: resolved;
	});
	const source = buildComposeFetchSource({
		...config,
		inlineBodies: resolvedInlines,
	});
	const factory = new Function("deps", source) as (
		d: ComposeFetchDeps,
	) => CompiledFetch;
	return factory(deps);
}
