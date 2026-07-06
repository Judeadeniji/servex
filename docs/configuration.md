# Configuration

All options are passed to `createServer()`:

```typescript
import { createServer } from "servex";
import { BunAdapter } from "servex/adapter";
import { RouterType } from "servex";

const app = createServer({
  router: RouterType.SONIC,
  middlewares: [],
  basePath: "/",
  adapter: BunAdapter,
  aot: true,
  jit: true,
  debug: false,
  nativeStaticResponse: false,
  bareResponseHeaders: false,
});
```

## Options reference

### `router`

**Type:** `RouterType` — `SONIC` (default), `RADIX`, or `TRIE`

Selects the routing engine. See [Routers](routers.md).

### `middlewares`

**Type:** `MiddlewareHandler[]` — default: `[]`

Middleware registered at server creation time, equivalent to calling `app.use(...)` immediately after `createServer()`.

### `basePath`

**Type:** `string` — default: `"/"`

URL prefix stripped from every incoming pathname before routing. Useful behind a reverse proxy or when the app is mounted at a sub-path.

```typescript
const app = createServer({ basePath: "/api/v1" });
app.get("/users", handler); // matches GET /api/v1/users
```

The literal `basePath` value is captured in the app's type parameter for RPC and typed client schemas.

### `adapter`

**Type:** `ServeXAdapter` — default: `WebStandardAdapter`

Runtime adapter for `listen()` and response mapping. Use `BunAdapter` for Bun servers. See [Adapters](adapters.md).

```typescript
import { BunAdapter } from "servex/adapter";

const app = createServer({ adapter: BunAdapter });
```

### `aot`

**Type:** `boolean` — default: `true`

When `true`, route executors are pre-compiled at `app.listen()` or `app.compile()`. Recommended for production.

When `false`, executors compile on first request (or per-request in the no-cache debug path). Use for debugging only.

### `jit`

**Type:** `boolean` — default: `true`

Enables JIT compilation of handler chains via `new Function()`. Set to `false` on runtimes that block `eval`/`new Function()` (some Workers environments).

When `false`, handlers fall back to the interpreted middleware loop.

### `debug`

**Type:** `boolean` — default: `false`

When `true`:

- 500 error responses include stack traces and error messages
- `context.debug` is set for use in middleware

### `nativeStaticResponse`

**Type:** `boolean` — default: `false`

When `true`, static literal routes and context-free GET handlers are injected into `Bun.serve({ routes })` via `app.getNativeRoutes()` for maximum throughput on Bun.

Requires `BunAdapter` and `app.listen()`. `BunAdapter.listen()` calls `app.getNativeRoutes()` and passes the result to `Bun.serve({ routes })`.

Full walkthrough: [Deploying on Bun — Native static routes](deployment/bun.md#native-static-routes-getnativeroutes).

### `bareResponseHeaders`

**Type:** `boolean` — default: `false`

**Benchmark-only.** When `true`, compiled context-free responses omit explicit `Content-Type` headers to reduce Bun allocation overhead. Not HTTP-spec faithful — do not use in production.

See [Compiler](compiler.md).

## Runtime methods

### `app.compile()`

Pre-compiles all route executors and, when eligible, generates a composed `fetch` handler for context-free routes. Called automatically by `listen()` when `jit: true`.

```typescript
app.get("/", () => "Hello");
app.compile(); // optional — listen() calls this
```

### `app.listen(port)`

Starts the server (Bun adapter). Triggers compilation when `jit` is enabled.

### `app.fetch(request)`

Standard Fetch API entry point. Used for Workers, tests, and `export default { fetch: app.fetch }`.
