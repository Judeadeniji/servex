# Adapters & Deployment

ServeX is **built natively for Bun**. The core framework, compiler, and hot path assume Bun APIs and V8 JIT behavior. Adapters let you deploy the same route definitions on other Fetch-standard runtimes without changing handler code.

> **Note:** ServeX does not target Node.js or Deno for its core development. Do not add Node built-ins or compatibility shims to the framework internals. The adapters below are thin deployment boundaries — not a promise of feature parity outside Bun.

## Choosing an Adapter

When creating your server, you can explicitly provide an adapter. If omitted, ServeX defaults to `WebStandardAdapter` (portable `fetch` handler, no `listen()`).

```typescript
import { createServer } from "servex";
import { BunAdapter, CloudflareAdapter, WebStandardAdapter } from "servex/adapter";

// Recommended for Bun servers — full listen(), static routes, native integrations
const app = createServer({ adapter: BunAdapter });
```

| Adapter | Use when |
|---------|----------|
| `BunAdapter` | Running on Bun with `app.listen()` — **recommended** |
| `CloudflareAdapter` | Deploying to Cloudflare Workers (`export default { fetch }`) |
| `WebStandardAdapter` | Any environment that only needs `app.fetch` (Workers, custom gateways) |

## Running on Bun

```typescript
import { createServer } from "servex";
import { BunAdapter } from "servex/adapter";

const app = createServer({ adapter: BunAdapter })
  .get("/", (c) => c.text("Hello from Bun!"));

const server = app.listen(3000, (s) => {
  console.log(`Server listening at http://${s.hostname}:${s.port}`);
});

// server.stop();
```

Enable `nativeStaticResponse: true` to inject static and context-free GET routes into `Bun.serve({ routes })` for maximum throughput. See [Deploying on Bun](deployment/bun.md#native-static-routes-getnativeroutes).

## Deployment guides

Step-by-step walkthroughs:

- **[Deploying on Bun](deployment/bun.md)** — `listen()`, native routes, WebSockets, production config
- **[Deploying on Cloudflare Workers](deployment/cloudflare.md)** — Wrangler, bindings, JIT limitations

## Running on Cloudflare Workers

Serverless environments don't bind ports. Export a `fetch` handler instead:

```typescript
import { createServer } from "servex";
import { CloudflareAdapter } from "servex/adapter";

const app = createServer({ adapter: CloudflareAdapter })
  .get("/", (c) => c.text("Hello from the Edge!"));

export default {
  fetch: app.fetch,
};
```

`listen()` is a no-op with a console warning on this adapter.

## Custom Adapters

Implement the `ServeXAdapter` interface (`servex/adapter`) for specialized environments (AWS Lambda, service workers, etc.). Adapters only need to bridge `listen()` and response mapping — routing and compilation stay in the core.
