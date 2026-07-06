import { Elysia } from "elysia";
import { Hono } from "hono";
import { bench, group, run } from "mitata";
import { createServer } from "../../src/index";

const servexApp = createServer({ bareResponseHeaders: true });
servexApp.get("/", (c) => c.text("Hello World"));
servexApp.compile();

const servexApp2 = createServer();
servexApp2.get("/", (c) => c.text("Hello World"));
servexApp2.compile();

const honoApp = new Hono();
honoApp.get("/", (c) => c.text("Hello World"));

const elysiaApp = new Elysia();
elysiaApp.get("/", () => "Hello World");
elysiaApp.compile();

const req = new Request("http://localhost/");

group("Synthetic benchmark (fetch)", () => {
	bench("ServeX", async () => {
		await servexApp.fetch(req);
	});
	bench("ServeX (without bareResponseHeaders)", async () => {
		await servexApp2.fetch(req);
	});
	bench("Hono", async () => {
		await honoApp.fetch(req);
	});
	bench("Elysia", async () => {
		await elysiaApp.fetch(req);
	});
});

await run();
