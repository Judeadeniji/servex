import { describe, expect, test } from "bun:test";
import {
	buildComposeFetchSource,
	compileFetch,
	groupContextFreeRoutes,
	optimizeComposeInline,
	resolveInlineBody,
} from "../src/compiler/compose-fetch";
import { createServer } from "../src/index";

describe("composeFetch", () => {
	test("groups context-free routes by path", () => {
		const h0 = () => new Response("root");
		const h1 = () => new Response("health");
		const grouped = groupContextFreeRoutes([
			["GET:/", h0, 'new Response("root")'],
			["GET:/health", h1, null],
			["POST:/health", h1, null],
		]);

		expect(grouped.executors).toHaveLength(3);
		expect(grouped.routes).toHaveLength(2);
		expect(grouped.routes.find((r) => r.path === "/health")?.methods).toHaveLength(
			2,
		);
	});

	test("emits inlined response body in generated source", () => {
		const source = buildComposeFetchSource({
			basePath: "/",
			executors: [() => new Response("ok")],
			inlineBodies: ['new Response("ok", { status: 200, headers: deps.TEXT_PLAIN_HEADERS })'],
			routes: [
				{
					path: "/",
					methods: [{ method: "GET", executorIndex: 0 }],
				},
			],
		});

		expect(source).toContain('new Response("ok"');
		expect(source).not.toContain("deps.executors[0]");
	});

	test("emits static path switch in generated source", () => {
		const source = buildComposeFetchSource({
			basePath: "/",
			executors: [() => new Response("ok"), () => new Response("other")],
			routes: [
				{
					path: "/",
					methods: [{ method: "GET", executorIndex: 0 }],
				},
				{
					path: "/other",
					methods: [{ method: "GET", executorIndex: 1 }],
				},
			],
		});

		expect(source).toContain("map: switch (p)");
		expect(source).toContain('case "/"');
		expect(source).toContain('case "GET"');
		expect(source).toContain("deps.executors[0]");
		expect(source).toContain("deps.dynamicFetch");
	});

	test("emits single-route compare for one static handler", () => {
		const source = buildComposeFetchSource({
			basePath: "/",
			executors: [() => new Response("ok")],
			inlineBodies: ['new Response("ok")'],
			routes: [
				{
					path: "/",
					methods: [{ method: "GET", executorIndex: 0 }],
				},
			],
		});

		expect(source).toContain('m === "GET"');
		expect(source).toContain('p === "/"');
		expect(source).toContain('return new Response("ok")');
		expect(source).not.toContain("map: switch");
		expect(source).not.toMatch(/^  const u = request\.url;/m);
	});

	test("optimizeComposeInline strips headers for opt-in benchmark mode", () => {
		const optimized = optimizeComposeInline(
			'new Response("ok", { status: 200, headers: {"Content-Type":"text/plain; charset=UTF-8"} })',
		);
		expect(optimized).toBe('new Response("ok")');
	});

	test("compileFetch preserves Content-Type by default", async () => {
		const grouped = groupContextFreeRoutes([
			[
				"GET:/",
				() => new Response("ok"),
				'new Response("ok", { status: 200, headers: deps.TEXT_PLAIN_HEADERS })',
			],
		]);
		const compiled = compileFetch(
			{ basePath: "/", ...grouped },
			{
				dynamicFetch: () => new Response("miss"),
				resolveError: () => new Response("err", { status: 500 }),
				executors: grouped.executors,
				TEXT_PLAIN_HEADERS: { "Content-Type": "text/plain; charset=UTF-8" },
				TEXT_HTML_HEADERS: { "Content-Type": "text/html; charset=UTF-8" },
				STREAM_HEADERS: { "Transfer-Encoding": "chunked" },
			},
		);

		const res = await compiled(new Request("http://localhost/"));
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
	});

	test("resolves deps header references to literals at compile time", () => {
		const resolved = resolveInlineBody(
			'new Response("ok", { headers: deps.TEXT_PLAIN_HEADERS })',
			{
				TEXT_PLAIN_HEADERS: { "Content-Type": "text/plain; charset=UTF-8" },
				TEXT_HTML_HEADERS: { "Content-Type": "text/html; charset=UTF-8" },
				STREAM_HEADERS: { "Transfer-Encoding": "chunked" },
			},
		);
		expect(resolved).not.toContain("deps.");
		expect(resolved).toContain("text/plain");
	});

	test("compiled fetch serves context-free route and falls back", async () => {
		const root = () => new Response("root");
		const grouped = groupContextFreeRoutes([["GET:/", root, null]]);
		let dynamicCalls = 0;
		const compiled = compileFetch(
			{ basePath: "/", ...grouped },
			{
				dynamicFetch: () => {
					dynamicCalls++;
					return new Response("dynamic");
				},
				resolveError: () => new Response("err", { status: 500 }),
				executors: grouped.executors,
				TEXT_PLAIN_HEADERS: { "Content-Type": "text/plain; charset=UTF-8" },
				TEXT_HTML_HEADERS: { "Content-Type": "text/html; charset=UTF-8" },
				STREAM_HEADERS: {
					"Content-Type": "text/plain; charset=UTF-8",
					"Transfer-Encoding": "chunked",
				},
			},
		);

		const res = await compiled(new Request("http://localhost/"));
		expect(await res.text()).toBe("root");
		expect(dynamicCalls).toBe(0);

		const miss = await compiled(new Request("http://localhost/other"));
		expect(await miss.text()).toBe("dynamic");
		expect(dynamicCalls).toBe(1);
	});

	test("createServer uses compiled fetch for trivial routes", async () => {
		const app = createServer();
		app.get("/", () => "Hello World");
		app.compile();

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
		expect(await res.text()).toBe("Hello World");
	});
});
