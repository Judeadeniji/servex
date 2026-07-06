import { describe, expect, it } from "bun:test";
import { createServer } from "../src/index";

describe("Bare return handlers", () => {
	it("serves () => string with text/plain Content-Type by default", async () => {
		const app = createServer();
		app.get("/", () => "Hello World");
		app.compile();

		expect(app.contextFreeRoutes.has("GET:/")).toBe(true);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
		expect(await res.text()).toBe("Hello World");
	});

	it("serves (_c) => string when context param is unused", async () => {
		const app = createServer();
		app.get("/", (_c) => "Hi there");
		app.compile();

		expect(app.contextFreeRoutes.has("GET:/")).toBe(true);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
		expect(await res.text()).toBe("Hi there");
	});

	it("serves () => number as plain text", async () => {
		const app = createServer();
		app.get("/", () => 42);
		app.compile();

		expect(app.contextFreeRoutes.has("GET:/")).toBe(true);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
		expect(await res.text()).toBe("42");
	});

	it("serves () => object via normal path when literal cannot be inlined", async () => {
		const app = createServer();
		app.get("/", () => ({ ok: true }));
		app.compile();

		// Bun may rewrite `true` to `!0` in fn.toString(), so this stays off the fast path.
		expect(app.contextFreeRoutes.has("GET:/")).toBe(false);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toContain("application/json");
		expect(await res.json()).toEqual({ ok: true });
	});

	it("omits Content-Type on direct fetch when bareResponseHeaders is enabled", async () => {
		const app = createServer({ bareResponseHeaders: true });
		app.get("/", () => "Hello World");
		app.compile();

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBeNull();
		expect(await res.text()).toBe("Hello World");
	});

	it("compiles on first fetch without an explicit compile() call", async () => {
		const app = createServer();
		app.get("/", () => "Hello World");

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
		expect(await res.text()).toBe("Hello World");
		expect(app.contextFreeRoutes.has("GET:/")).toBe(true);
	});

	it("does not use context-free fast path for dynamic bare returns", async () => {
		let message = "dynamic";
		const app = createServer();
		app.get("/", () => message);
		app.compile();

		expect(app.contextFreeRoutes.has("GET:/")).toBe(false);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("dynamic");
	});

	it("serves async () => string via normal path (not context-free)", async () => {
		const app = createServer();
		app.get("/", async () => "Hello World");
		app.compile();

		expect(app.contextFreeRoutes.has("GET:/")).toBe(false);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
		expect(await res.text()).toBe("Hello World");
	});

	it("matches c.text() body and Content-Type for the same literal", async () => {
		const bare = createServer();
		bare.get("/", () => "Hello World");
		bare.compile();

		const explicit = createServer();
		explicit.get("/", (c) => c.text("Hello World"));
		explicit.compile();

		const bareRes = await bare.fetch(new Request("http://localhost/"));
		const textRes = await explicit.fetch(new Request("http://localhost/"));

		expect(bareRes.status).toBe(textRes.status);
		expect(bareRes.headers.get("Content-Type")).toBe(
			textRes.headers.get("Content-Type"),
		);
		expect(await bareRes.text()).toBe(await textRes.text());
	});
});
