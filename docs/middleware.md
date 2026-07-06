# Custom Middleware

Middlewares intercept requests and responses. Each middleware receives the [Context](context.md) (`c`) and a `next` function.

> For the full Context API (`c.json`, `c.params`, `c.defer`, etc.), see [Context](context.md).  
> For built-in middleware (CORS, JWT, static files, …), see [Built-in Middlewares](middlewares.md).

## The `(c, next)` pattern

```typescript
import type { Context, NextFunction } from "servex";

export const requireAuth = async (c: Context, next: NextFunction) => {
  const token = c.req.headers.get("Authorization");

  if (!token) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  c.set("user", "user-id-from-token");
  await next();
};
```

- Call `await next()` to proceed to the next middleware or route handler.
- Return a `Response` to short-circuit the chain.
- Throw or return an `HttpException` for structured errors — see [Errors](errors.md).

## Post-response work with `c.defer()`

Run code after the client receives the response without blocking the response loop:

```typescript
export const myLogger = async (c: Context, next: NextFunction) => {
  const start = performance.now();
  await next();

  c.defer(() => {
    const duration = performance.now() - start;
    console.log(`Request to ${c.req.url} took ${duration}ms`);
  });
};
```

## Chaining and composition

**Global:**

```typescript
app.use(myLogger, rateLimiter, requireAuth);

const stack = [myLogger, rateLimiter];
app.use(...stack, requireAuth);
```

**Route-specific:**

```typescript
app.get(
  "/dashboard",
  requireAuth,
  checkPermissions,
  (c) => c.json({ user: c.get("user") }),
);
```

## Path-scoped middleware

```typescript
app.use("/api/*", requireAuth);
app.use("/public/*", serveStatic({ root: "./public" }));
```

## Plugins

Reusable middleware bundles can be packaged as plugins. See [Features — Plugins](features.md).
