import { describe, expect, test } from "bun:test";
import {
	buildCompilerSource,
	buildLifecycleSource,
	compileHandlerChain,
	compileRouteLifecycle,
	introspect,
	isContextFreeEligible,
	tryInlineHandler,
} from "../src/compiler/index";
import { createContext } from "../src/context";
import type { Handler, Hooks, InternalHandler } from "../src/types";

const emptyHooks: Hooks = {
	onRequest: [],
	onBeforeHandle: [],
	onAfterHandle: [],
	onResponse: [],
	onError: [],
	trace: [],
};

describe("JIT Compiler", () => {
	const req = new Request("http://localhost/");
	const ctx = createContext(req, {}, {});

	describe("tryInlineHandler", () => {
		test("inlines c.text with string literal", () => {
			const fn = (c: { text: (s: string) => Response }) =>
				c.text("Hello World");
			const inlined = tryInlineHandler(fn);
			expect(inlined?.code).toContain('new Response("Hello World"');
			expect(inlined?.code).toContain("deps.TEXT_PLAIN_HEADERS");
		});

		test("inlines c.json with object literal", () => {
			const fn = (c: { json: (o: object) => Response }) => c.json({ ok: true });
			const inlined = tryInlineHandler(fn);
			expect(inlined?.code).toContain("Response.json(");
			expect(inlined?.code).toContain("ok");
		});

		test("inlines c.html with string literal", () => {
			const fn = (c: { html: (s: string) => Response }) =>
				c.html("<h1>Hi</h1>");
			const inlined = tryInlineHandler(fn);
			expect(inlined?.code).toContain("deps.TEXT_HTML_HEADERS");
		});

		test("inlines c.redirect with string literal", () => {
			const fn = (c: { redirect: (s: string) => Response }) =>
				c.redirect("/login");
			const inlined = tryInlineHandler(fn);
			expect(inlined?.code).toContain('Location: "/login"');
		});

		test("inlines bare string return like Elysia () => \"Hello\"", () => {
			const fn = () => "Hello World";
			const inlined = tryInlineHandler(fn);
			expect(inlined?.code).toContain('new Response("Hello World"');
		});

		test("inlines unused-context bare string return (c) => \"Hello\"", () => {
			const fn = (_c: unknown) => "Hello World";
			const inlined = tryInlineHandler(fn);
			expect(inlined?.code).toContain('new Response("Hello World"');
		});

		test("rejects variable argument", () => {
			let msg = "dynamic";
			const fn = (c: { text: (s: string) => Response }) => c.text(msg);
			expect(tryInlineHandler(fn)).toBeNull();
		});

		test("rejects multi-statement body", () => {
			const fn = (c: { text: (s: string) => Response }) => {
				console.log(1);
				return c.text("hi");
			};
			expect(tryInlineHandler(fn)).toBeNull();
		});
	});

	describe("buildCompilerSource (Code Generation)", () => {
		test("should generate empty async function for 0 handlers", () => {
			const handlers: InternalHandler[] = [];
			const source = buildCompilerSource(handlers, introspect(handlers as Handler[]));
			expect(source).toContain("return () => Promise.resolve(undefined);");
		});

		test("should use localized next closures and nextCalled variables", () => {
			const handlers: Handler<any>[] = Array(5).fill((_c: any, n: any) => n());
			const source = buildCompilerSource(handlers, introspect(handlers));
			expect(source).toContain("let nextCalled_0 = false;");
			expect(source).toContain("const next_0 = () => {");
		});

		test("should omit 'next' arg for terminal handlers", () => {
			const syncNext: Handler<any> = (_c, next) => next();
			const terminal: Handler<any> = (_c) => new Response("OK");
			const handlers = [syncNext, terminal];
			const source = buildCompilerSource(handlers, introspect(handlers));

			expect(source).toContain("h0(context, next_0)");
			expect(source).toContain("h1(context)");
		});

		test("should inline trivial c.text handler in generated source", () => {
			const handler: Handler<any> = (c) => c.text("Hello World");
			const source = buildCompilerSource([handler], introspect([handler]));
			expect(source).toContain('new Response("Hello World"');
			expect(source).toContain("deps.TEXT_PLAIN_HEADERS");
			expect(source).not.toContain("h0(context)");
		});

		test("lifecycle fast path inlines trivial handler", () => {
			const handler: Handler<any> = (c) => c.text("Hello World");
			const source = buildLifecycleSource({
				handlers: [handler],
				middlewares: [],
				hooks: emptyHooks,
				inference: introspect([handler]),
			});
			expect(source).toContain('new Response("Hello World"');
			expect(source).not.toContain("h0(context)");
		});

		test("lifecycle uses context-free executor for trivial route", () => {
			const handler: Handler<any> = (c) => c.text("Hello World");
			const source = buildLifecycleSource({
				handlers: [handler],
				middlewares: [],
				hooks: emptyHooks,
				inference: introspect([handler]),
			});
			expect(source).toContain("return function()");
			expect(source).not.toContain("function(context)");
		});

		test("does not inline when middleware precedes terminal handler", () => {
			const mw: Handler<any> = async (c, next) => {
				c.setHeaders({ "X-Mid": "1" });
				return await next();
			};
			const terminal: Handler<any> = (c) => c.text("OK");
			const handlers = [mw, terminal];
			const source = buildLifecycleSource({
				handlers: [terminal],
				middlewares: [mw],
				hooks: emptyHooks,
				inference: introspect(handlers),
			});
			expect(source).toContain("h1(context)");
			expect(source).not.toContain('new Response("OK"');
		});
	});

	describe("compileHandlerChain (Execution)", () => {
		test("should execute a short chain correctly", async () => {
			const m1: Handler<any> = async (c, next) => {
				c.set("m1", true);
				return await next();
			};
			const m2: Handler<any> = (_c) => new Response("OK");

			const fn = compileHandlerChain([m1, m2]);
			const res = await fn(ctx);

			expect(res).toBeInstanceOf(Response);
			expect(res?.status).toBe(200);
			expect(ctx.get<boolean>("m1")).toBe(true);
		});

		test("should short-circuit if next() is not called", async () => {
			const m1: Handler<any> = (_c) => new Response("Short Circuit");
			const m2: Handler<any> = () => {
				throw new Error("Should not run");
			};

			const fn = compileHandlerChain([m1, m2]);
			const res = await fn(ctx);

			expect(res).toBeInstanceOf(Response);
			expect(await res?.text()).toBe("Short Circuit");
		});

		test("should throw if next() is called multiple times", async () => {
			const m1: Handler<any> = async (_c, next) => {
				await next();
				await next();
			};
			const m2: Handler<any> = (_c) => new Response("OK");

			const fn = compileHandlerChain([m1, m2]);

			let error: unknown;
			try {
				await fn(ctx);
			} catch (e) {
				error = e;
			}

			expect(error).toBeDefined();
			expect((error as Error).message).toBe("next() called multiple times");
		});

		test("inlined c.text handler matches context.text response", async () => {
			const handler: Handler<any> = (c) => c.text("Hello World");
			const compiled = compileHandlerChain([handler]);
			const direct = createContext(req, {}, {});
			const expected = handler(direct);

			const res = await compiled(ctx);
			expect(res).toBeInstanceOf(Response);
			expect(res?.status).toBe(expected.status);
			expect(await res?.text()).toBe(await expected.text());
			expect(res?.headers.get("Content-Type")).toBe(
				expected.headers.get("Content-Type"),
			);
		});

		test("compileRouteLifecycle inlines trivial route handler", async () => {
			const handler: Handler<any> = (c) => c.json({ hello: "world" });
			const fn = compileRouteLifecycle([handler], [], emptyHooks);
			const res = await fn(ctx);
			expect(res).toBeInstanceOf(Response);
			expect(await res?.json()).toEqual({ hello: "world" });
		});

		test("context-free executor runs without context", () => {
			const handler: Handler<any> = () => "Hello World";
			expect(isContextFreeEligible([handler], [], emptyHooks)).toBe(true);
			const fn = compileRouteLifecycle([handler], [], emptyHooks);
			expect((fn as { contextFree?: boolean }).contextFree).toBe(true);
			const res = (fn as () => Response)();
			expect(res.status).toBe(200);
		});

		test("sync handler returning bare string is coerced via mapCompactResponse", async () => {
			let msg = "dynamic";
			const handler: Handler<any> = () => msg;
			const fn = compileHandlerChain([handler]);
			const res = await fn(ctx);
			expect(res).toBeInstanceOf(Response);
			expect(await res?.text()).toBe("dynamic");
		});
	});
});
