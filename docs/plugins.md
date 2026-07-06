# Plugins

ServeX plugins let you package reusable routes, middleware, and type extensions into a single module. Plugins support **deep type inference** — when a plugin injects context variables or route schema entries, `app.use()` merges those types into the parent app.

## Plugin interface

```typescript
import type { ServeXPlugin, Context, ServeXRouter } from "servex";

type AuthEnv = {
  Variables: {
    user: { id: string; role: string };
  };
};

export const authPlugin: ServeXPlugin<{}, AuthEnv> = {
  name: "auth-plugin",
  setup(app: ServeXRouter<AuthEnv>, prefix) {
    app.use(async (c, next) => {
      c.set("user", { id: "123", role: "admin" });
      await next();
    });
    return app;
  },
};
```

- **`name`**: Identifier for debugging.
- **`setup(app, prefix)`**: Receives a child router scoped to `prefix`. Register routes and middleware on `app`, then return it.

## Registering plugins

### Global

```typescript
import { createServer } from "servex";
import { authPlugin } from "./auth-plugin";

const app = createServer().use(authPlugin);

app.get("/profile", (c) => {
  const user = c.get("user"); // fully typed
  return c.json({ id: user.id, role: user.role });
});
```

### Under a prefix

```typescript
const app = createServer().use("/api", apiPlugin);
// Routes in apiPlugin are mounted under /api
```

### With other middleware

```typescript
app.use("/admin", authPlugin, adminPlugin);
```

## Typed environment

Define `Variables` (and optionally `Bindings`) on your `Env` type so `c.get()` and `c.set()` are checked at compile time:

```typescript
type AppEnv = {
  Variables: {
    user: { id: string; role: "admin" | "user" };
  };
};

const app = createServer<AppEnv>().use(authPlugin);
```

## RPC plugin

The RPC subsystem ships as a plugin. See [RPC](rpc.md) for `rpc()` and `createRPCGroup`.

## Related

- [Features](features.md) — CORS, cookies, HTML
- [Middleware](middleware.md) — custom middleware patterns
- [Routing](routing.md) — `route()` for sub-routers without the plugin interface
