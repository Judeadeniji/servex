import { createServer } from "../src";
import { BunAdapter } from "../src/adapter/bun";
// @ts-ignore: Bun native HTML imports
import Page from "./index.html";

const app = createServer({ adapter: BunAdapter })
	.get("/", Page);

export default { fetch: app.fetch };
