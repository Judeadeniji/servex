import { describe, expect, it } from "bun:test";
import { createServer } from "../src/index";

describe("Context-free fast path", () => {
	it("serves bare string return via fetch fast path", async () => {
		const app = createServer();
		app.get("/", () => "Hello World");
		app.compile();

		expect(app.contextFreeRoutes.has("GET:/")).toBe(true);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
		expect(await res.text()).toBe("Hello World");
	});

	it("serves c.text via fetch fast path", async () => {
		const app = createServer();
		app.get("/", (c) => c.text("Hello World"));
		app.compile();

		expect(app.contextFreeRoutes.has("GET:/")).toBe(true);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("text/plain; charset=UTF-8");
		expect(await res.text()).toBe("Hello World");
	});

	it("falls back to normal path when middleware is present", async () => {
		const app = createServer();
		app.use((c, next) => {
			c.setHeaders({ "X-Mid": "1" });
			return next();
		});
		app.get("/", (c) => c.text("OK"));

		expect(app.contextFreeRoutes.has("GET:/")).toBe(false);

		const res = await app.fetch(new Request("http://localhost/"));
		expect(res.status).toBe(200);
		expect(res.headers.get("X-Mid")).toBe("1");
	});
});
