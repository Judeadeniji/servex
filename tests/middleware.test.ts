import { describe, expect, it } from "bun:test";
import type { Context } from "../src/context";
import { createServer } from "../src/index";
import type { Handler } from "../src/types";

function track(
	name: string,
	calls: string[],
): Handler<Context> {
	return async (_c, next) => {
		calls.push(`${name} in`);
		await next();
		calls.push(`${name} out`);
	};
}

describe("Middleware", () => {
	it("should execute global middleware", async () => {
		const app = createServer();

		app.use("*", async (c, next) => {
			c.setHeaders({ "X-Global": "true" });
			return next();
		});

		app.get("/", (c) => c.text("OK"));

		const req = new Request("http://localhost/");
		const res = await app.fetch(req);
		expect(res.status).toBe(200);
		expect(res.headers.get("X-Global")).toBe("true");
	});

	it("should execute route-specific middleware", async () => {
		const app = createServer();

		const authMiddleware: Handler<Context> = async (c, next) => {
			if (c.req.headers.get("Authorization") !== "Bearer token") {
				return c.text("Unauthorized", 401);
			}
			return next();
		};

		app.get("/protected", authMiddleware, (c) => c.text("Secret"));

		const req1 = new Request("http://localhost/protected");
		const res1 = await app.fetch(req1);
		expect(res1.status).toBe(401);

		const req2 = new Request("http://localhost/protected", {
			headers: { Authorization: "Bearer token" },
		});
		const res2 = await app.fetch(req2);
		expect(res2.status).toBe(200);
		expect(await res2.text()).toBe("Secret");
	});

	it("should short-circuit if next() is not called", async () => {
		const app = createServer();
		app.use("*", async (c) => {
			return c.text("Blocked by middleware", 403);
		});
		app.get("/target", (c) => c.text("Target reached"));

		const res = await app.fetch(new Request("http://localhost/target"));
		expect(res.status).toBe(403);
		expect(await res.text()).toBe("Blocked by middleware");
	});

	it("should chain multiple middlewares and pass values via Context state", async () => {
		const app = createServer();
		app.use("*", async (c, next) => {
			c.setHeaders({ "X-Mid-1": "1" });
			await next();
		});
		app.use("*", async (c, next) => {
			c.setHeaders({ "X-Mid-2": "2" });
			await next();
		});
		app.get("/test", (c) => c.text("Chain OK"));

		const res = await app.fetch(new Request("http://localhost/test"));
		expect(res.status).toBe(200);
		expect(res.headers.get("X-Mid-1")).toBe("1");
		expect(res.headers.get("X-Mid-2")).toBe("2");
		expect(await res.text()).toBe("Chain OK");
	});

	describe("execution order", () => {
		it("runs global middleware in registration order (onion)", async () => {
			const calls: string[] = [];
			const app = createServer();

			app.use(track("m1", calls));
			app.use(track("m2", calls));
			app.get("/", (c) => {
				calls.push("handler");
				return c.text("OK");
			});

			await app.fetch(new Request("http://localhost/"));

			expect(calls).toEqual([
				"m1 in",
				"m2 in",
				"handler",
				"m2 out",
				"m1 out",
			]);
		});

		it("runs middlewares from a single app.use() call in argument order", async () => {
			const calls: string[] = [];
			const app = createServer();

			app.use(track("a", calls), track("b", calls), track("c", calls));
			app.get("/", (c) => {
				calls.push("handler");
				return c.text("OK");
			});

			await app.fetch(new Request("http://localhost/"));

			expect(calls).toEqual([
				"a in",
				"b in",
				"c in",
				"handler",
				"c out",
				"b out",
				"a out",
			]);
		});

		it("runs global middleware before route middleware before handler", async () => {
			const calls: string[] = [];
			const app = createServer();

			app.use(track("global-1", calls), track("global-2", calls));
			app.get(
				"/path",
				track("route", calls),
				(c) => {
					calls.push("handler");
					return c.text("OK");
				},
			);

			await app.fetch(new Request("http://localhost/path"));

			expect(calls).toEqual([
				"global-1 in",
				"global-2 in",
				"route in",
				"handler",
				"route out",
				"global-2 out",
				"global-1 out",
			]);
		});

		it("runs path-scoped middleware only for matching routes", async () => {
			const apiCalls: string[] = [];
			const otherCalls: string[] = [];
			const app = createServer();

			app.use("/api", track("api-only", apiCalls));
			app.get("/api/users", (c) => {
				apiCalls.push("handler");
				return c.text("API");
			});
			app.get("/other", (c) => {
				otherCalls.push("handler");
				return c.text("Other");
			});

			await app.fetch(new Request("http://localhost/api/users"));
			await app.fetch(new Request("http://localhost/other"));

			expect(apiCalls).toEqual(["api-only in", "handler", "api-only out"]);
			expect(otherCalls).toEqual(["handler"]);
		});

		it("runs lifecycle hooks around the middleware chain", async () => {
			const calls: string[] = [];
			const app = createServer();

			app.onRequest(() => {
				calls.push("onRequest");
			});
			app.onBeforeHandle(() => {
				calls.push("onBeforeHandle");
			});
			app.use(track("middleware", calls));
			app.get("/", (c) => {
				calls.push("handler");
				return c.text("OK");
			});
			app.onAfterHandle(() => {
				calls.push("onAfterHandle");
			});

			await app.fetch(new Request("http://localhost/"));

			expect(calls).toEqual([
				"onRequest",
				"onBeforeHandle",
				"middleware in",
				"handler",
				"middleware out",
				"onAfterHandle",
			]);
		});

		it("runs global middleware on unmatched routes", async () => {
			const calls: string[] = [];
			const app = createServer();

			app.use(track("global", calls));
			app.get("/", (c) => c.text("OK"));

			const res = await app.fetch(new Request("http://localhost/missing"));

			expect(res.status).toBe(404);
			expect(calls).toEqual(["global in", "global out"]);
		});

		it("runs path-scoped middleware for /* wildcard prefix", async () => {
			const apiCalls: string[] = [];
			const otherCalls: string[] = [];
			const app = createServer();

			app.use("/api/*", track("api-wildcard", apiCalls));
			app.get("/api/users", (c) => {
				apiCalls.push("handler");
				return c.text("API");
			});
			app.get("/other", (c) => {
				otherCalls.push("handler");
				return c.text("Other");
			});

			await app.fetch(new Request("http://localhost/api/users"));
			await app.fetch(new Request("http://localhost/other"));

			expect(apiCalls).toEqual([
				"api-wildcard in",
				"handler",
				"api-wildcard out",
			]);
			expect(otherCalls).toEqual(["handler"]);
		});

		it("does not double-execute global middleware when jit is false", async () => {
			const calls: string[] = [];
			const app = createServer({ jit: false });

			app.use(track("global", calls));
			app.get("/", (c) => {
				calls.push("handler");
				return c.text("OK");
			});

			await app.fetch(new Request("http://localhost/"));

			expect(calls).toEqual([
				"global in",
				"handler",
				"global out",
			]);
		});

		it("preserves order after app.compile()", async () => {
			const calls: string[] = [];
			const app = createServer();

			app.use(track("m1", calls), track("m2", calls));
			app.get("/", (c) => {
				calls.push("handler");
				return c.text("OK");
			});
			app.compile();

			await app.fetch(new Request("http://localhost/"));

			expect(calls).toEqual([
				"m1 in",
				"m2 in",
				"handler",
				"m2 out",
				"m1 out",
			]);
		});
	});
});
