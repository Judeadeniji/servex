import { Elysia } from "elysia";
import { bench, group, run } from "mitata";
import { createServer } from "../../src/index";

const servexBare = createServer();
servexBare.get("/", () => "Hello World");
servexBare.compile();

const elysiaApp = new Elysia();
elysiaApp.get("/", () => "Hello World");

elysiaApp.fetch(new Request("http://localhost/"));
servexBare.fetch(new Request("http://localhost/"));

const req = new Request("http://localhost/");

group("Elysia-style bare return (fetch)", () => {
	bench("ServeX () => string", async () => {
		await servexBare.fetch(req);
	});
	bench("Elysia () => string", async () => {
		await elysiaApp.fetch(req);
	});
});

await run();
