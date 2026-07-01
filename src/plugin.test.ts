import { describe, expect, test } from "bun:test";
import { createServer, } from "./app";
import type { ServeXPlugin, ServeXRouter } from "./types";

describe("Plugin Deep Type Inference", () => {
	test("should inject variables into the context seamlessly", async () => {
		// 1. Define the Plugin Env
		type AuthEnv = {
			Variables: {
				user: { id: string; role: string };
			};
		};

		// 2. Define the Plugin
		const authPlugin: ServeXPlugin<{}, AuthEnv> = {
			name: "auth-plugin",
			setup(app) {
				app.use(async (c: any, next) => {
					c.set("user", { id: "123", role: "admin" });
					await next();
				});
				return app as any;
			},
		};

		// 3. Register Plugin and Test Runtime & Type Inference
		const app = createServer()
		// The `app` generic is automatically mutated!
		.use(authPlugin);

		app.get("/profile", (c) => {
			// At compile-time, `user` is strongly typed!
			const user = c.get("user");
			
			// This assignment proves that TypeScript correctly inferred 
			// the type from the merged AuthEnv without manual assertions.
			const _typeCheck: { id: string; role: string } = user;

			return c.json({ profileId: user.id, role: user.role });
		});

		// 4. Assert Runtime execution
		const res = await app.fetch(new Request("http://localhost/profile"));
		expect(res.status).toBe(200);
		
		const data = await res.json();
		expect(data).toEqual({ profileId: "123", role: "admin" });
	});
});
