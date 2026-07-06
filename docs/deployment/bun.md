# Deploying on Bun

This guide walks through running a ServeX app on Bun in development and production.

## Minimal server

```typescript
import { createServer } from "servex";
import { BunAdapter } from "servex/adapter";

const app = createServer({ adapter: BunAdapter })
  .get("/", (c) => c.text("Hello from Bun!"));

app.listen(3000, (server) => {
  console.log(`http://${server.hostname}:${server.port}`);
});
```

Run:

```bash
bun run index.ts
```

## Export pattern (Bun.serve compatible)

Bun also accepts `export default { fetch }` — useful for hot reload tooling:

```typescript
import { createServer } from "servex";
import { BunAdapter } from "servex/adapter";

const app = createServer({ adapter: BunAdapter })
  .get("/", (c) => c.text("Hello"));

export default { fetch: app.fetch };
```

## Production configuration

Recommended options for throughput:

```typescript
const app = createServer({
  adapter: BunAdapter,
  aot: true,                  // pre-compile at listen()
  jit: true,
  nativeStaticResponse: true,   // Bun.serve routes table — see below
});
```

See [Configuration](configuration.md) for all options.

## Native static routes (`getNativeRoutes`)

When `nativeStaticResponse: true`, ServeX builds a Bun `routes` table from:

1. **`app.static`** — pre-built `Response` literals registered on static paths
2. **Context-free GET handlers** — trivial routes like `app.get("/", () => "ok")` with no middleware or hooks

`BunAdapter.listen()` passes this to `Bun.serve({ routes })` automatically:

```typescript
const app = createServer({
  adapter: BunAdapter,
  nativeStaticResponse: true,
})
  .get("/", () => "Hello")           // injected as routes["/"].GET
  .get("/version", "1.0.0")          // static literal
  .get("/users/:id", (c) => c.json({ id: c.params("id") })); // dynamic — uses fetch

app.listen(3000);
```

You can inspect the table manually:

```typescript
const routes = app.getNativeRoutes();
// { "/": { GET: [Function] }, ... }
```

**Requirements:**

- `nativeStaticResponse: true`
- `BunAdapter` + `app.listen()` (not `export default { fetch }` alone unless you wire `routes` yourself)
- Route must be context-free (no middleware, no hooks) for GET injection

## WebSockets

WebSockets require Bun's native `websocket` option on `Bun.serve`. ServeX provides `createWebSocketManager` — you wire it manually because `app.listen()` does not accept a `websocket` config today.

### End-to-end example

```typescript
import { createServer } from "servex";
import { BunAdapter } from "servex/adapter";
import { createWebSocketManager } from "servex/helpers/websocket";

const { websocket, createHandler } = createWebSocketManager({
  maxPayloadLength: 1024 * 1024,
});

const echo = createHandler({
  open(ws) {
    console.log("connected", ws.remoteAddress);
  },
  message(ws, msg) {
    ws.send(`Echo: ${msg}`);
  },
  close(ws, code, reason) {
    console.log("closed", code, reason);
  },
});

const app = createServer({ adapter: BunAdapter });
app.get("/ws", (c) => echo(c));

// Manual Bun.serve — required for websocket support
const server = Bun.serve({
  port: 3000,
  fetch: app.fetch,
  websocket,
});

console.log(`http://${server.hostname}:${server.port}`);
```

### How it works

1. `createHandler` returns a route handler that calls `server.upgrade(c.req)` on the Bun `Server` instance.
2. The handler stores `servexWsId` in WebSocket `data` to dispatch `open` / `message` / `close` / `drain`.
3. `websocket` from the manager must be passed to `Bun.serve({ websocket })`.

### Multiple WebSocket routes

```typescript
const chat = createHandler({ message(ws, msg) { /* ... */ } });
const notify = createHandler({ message(ws, msg) { /* ... */ } });

app.get("/chat", (c) => chat(c));
app.get("/notify", (c) => notify(c));

Bun.serve({ port: 3000, fetch: app.fetch, websocket });
```

## Building for publish

```bash
bun run build   # emits dist/
```

Package entry points are defined in `package.json` `exports`. Consumers on Bun can import TypeScript source directly; Node consumers use `dist/`.

## Related

- [Adapters](adapters.md) — adapter overview
- [Configuration](configuration.md) — `nativeStaticResponse`, `aot`, `jit`
- [Helpers — WebSockets](helpers.md#websockets) — API reference
- [Compiler](compiler.md) — context-free fast path
