# Hooks & Lifecycle

ServeX exposes global lifecycle hooks on the main `app` instance (not on sub-routers). For performance timing, see [Trace API](trace.md).

## Hook reference

| Hook | Signature | When |
|------|-----------|------|
| `onRequest` | `(ctx) => …` | Request received, before routing |
| `onBeforeHandle` | `(ctx) => …` | Route matched, before handler chain |
| `onAfterHandle` | `(ctx, response) => …` | Handler finished — can modify or replace `Response` |
| `onError` | `(error, ctx) => …` | Unhandled error or `HttpException` |
| `onResponse` | `(ctx) => …` | Response finalized — read-only cleanup |

Register on the app returned by `createServer()`:

```typescript
const app = createServer()
  .onRequest((c) => { /* ... */ })
  .onBeforeHandle((c) => { /* ... */ })
  .onAfterHandle((c, response) => response)
  .onError((err, c) => c.json({ error: err.message }, 500))
  .onResponse((c) => { /* logging */ })
  .get("/", (c) => c.text("OK"));
```

## Modifying responses — `onAfterHandle`

```typescript
app.onAfterHandle((c, response) => {
  response.headers.set("X-Powered-By", "ServeX");
  return response;
});
```

Return a new `Response` to replace the handler's output entirely.

## Global error handling — `onError`

```typescript
import { HttpException } from "servex/http-exception";
import { isHttpException } from "servex";

app.onError((err, c) => {
  if (isHttpException(err) || err instanceof HttpException) {
    return c.json({ ok: false, message: err.message }, err.status);
  }
  console.error(err);
  return c.json({ ok: false, message: "Internal Server Error" }, 500);
});
```

See [Errors](errors.md) for `HttpException`, named error classes, and return-vs-throw guidance.

## Post-response — `onResponse` vs `c.defer()`

- **`onResponse`**: Runs after the response is produced, before it is sent. Cannot modify the response body or status.
- **`c.defer()`**: Runs after the client receives the response. Ideal for logging and analytics.

```typescript
app.onResponse((c) => {
  console.log(`Finished ${c.req.method} ${c.req.url}`);
});
```

## Sub-routers

Hooks registered on sub-routers via `app.route()` throw at registration time. Only the root `createServer()` app supports hooks.

## Trace API

For per-phase timing (`onRequest`, `onHandle`, etc. as observers), use `app.trace()`. See [Trace API](trace.md).

## Related

- [`examples/hooks.ts`](../examples/hooks.ts)
- [Trace](trace.md)
- [Errors](errors.md)
- [Compiler](compiler.md) — hooks are unrolled into JIT executors
