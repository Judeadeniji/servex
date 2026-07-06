# Features

Built-in conveniences beyond core routing. For plugins, see [Plugins](plugins.md).

## CORS Middleware

```typescript
import { createServer } from "servex";
import { cors } from "servex/middlewares/cors";

const app = createServer();

app.use(cors({
  origin: "https://my-frontend.com",
  allowMethods: ["GET", "POST", "OPTIONS"],
  credentials: true,
}));
```

Full options: [Built-in Middlewares — cors](middlewares.md#cors).

## Cookies

Set cookies on the outgoing response via Context:

```typescript
app.post("/login", (c) => {
  c.setCookie("session_id", "12345", {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    maxAge: 3600,
  });

  c.setCookies({ theme: "dark", lang: "en" }, { maxAge: 86400 });

  return c.text("Logged in!");
});
```

Parse cookies with `servex/cookie`. Sign and verify with [Helpers — Signed Cookies](helpers.md#signed-cookies).

## HTML Rendering

`c.html()` returns HTML with the correct `Content-Type`:

```typescript
app.get("/home", (c) => {
  return c.html("<h1>Welcome to ServeX!</h1>");
});
```

Supports `ReadableStream` bodies and `HTMLBundlelike` objects. See [`examples/html.ts`](../examples/html.ts).

## Inline static handlers

Pass literals directly for optimized static responses:

```typescript
app.get("/health", { status: "ok" });
app.get("/version", "1.0.0");
```

Combine with `nativeStaticResponse: true` on Bun for maximum throughput — see [Deploying on Bun](deployment/bun.md#native-static-routes-getnativeroutes).

## Related

- [Plugins](plugins.md) — reusable modules with type inference
- [Built-in Middlewares](middlewares.md)
- [Context](context.md)
