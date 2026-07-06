# Deploying on Cloudflare Workers

ServeX runs on Cloudflare Workers via the Fetch handler pattern. Use `CloudflareAdapter` and export `fetch` — there is no `listen()` on Workers.

## Minimal worker

```typescript
// src/index.ts
import { createServer } from "servex";
import { CloudflareAdapter } from "servex/adapter";

const app = createServer({ adapter: CloudflareAdapter })
  .get("/", (c) => c.text("Hello from the Edge!"))
  .get("/health", () => ({ status: "ok" }));

export default {
  fetch: app.fetch,
};
```

## Wrangler setup

```toml
# wrangler.toml
name = "my-servex-app"
main = "src/index.ts"
compatibility_date = "2024-01-01"
```

```bash
bunx wrangler dev
bunx wrangler deploy
```

## JIT on Workers

ServeX compiles handlers with `new Function()` by default (`jit: true`). Some Workers environments restrict dynamic code generation.

If compilation fails at runtime, disable JIT:

```typescript
const app = createServer({
  adapter: CloudflareAdapter,
  jit: false,
});
```

Handlers fall back to the interpreted middleware loop — same behavior, lower peak throughput.

## Environment bindings

Pass Worker bindings through the standard Fetch third argument:

```typescript
export interface Env {
  MY_KV: KVNamespace;
}

const app = createServer<{ Bindings: Env }>({ adapter: CloudflareAdapter })
  .get("/item/:key", async (c) => {
    const value = await c.env.MY_KV.get(c.params("key")!);
    return c.json({ value });
  });

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return app.fetch(request, env, ctx);
  },
};
```

`c.env` receives the bindings object. `c.executionCtx` receives the `ExecutionContext` for `waitUntil()`.

## Post-response work

Use `c.defer()` or `c.executionCtx.waitUntil()` for work after the response is sent:

```typescript
app.get("/event", (c) => {
  c.defer(async () => {
    await fetch("https://analytics.example.com/log", { method: "POST" });
  });
  return c.json({ ok: true });
});
```

## Storage without disk

Workers have no filesystem. Use in-memory or KV-backed storage — see [State & Storage](state.md).

```typescript
import { createStorage } from "servex/storage";

const storage = createStorage(); // MemoryStorage by default
```

For static files, use `serveStatic` with a custom `storage` adapter or serve from R2/KV.

## What does not work on Workers

| Feature | Status |
|---------|--------|
| `app.listen()` | No-op with warning — use `export default { fetch }` |
| Bun WebSockets | Not available — use Durable Objects or Workers WebSocket API separately |
| `nativeStaticResponse` / `getNativeRoutes()` | Bun-specific — no effect on Workers |
| `Bun.file()` static serving | Use R2 or asset bindings |

## Related

- [Adapters](adapters.md)
- [Configuration](configuration.md) — `jit`, `adapter`
- [Context](context.md) — `c.env`, `c.executionCtx`, `c.defer()`
