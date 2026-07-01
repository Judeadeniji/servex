# ServeX Features

This guide covers additional built-in features, APIs, and middlewares provided by ServeX.

## Plugins

ServeX allows you to modularize your application by writing reusable plugins. Inspired by frameworks like Elysia, ServeX plugins feature **Deep Type Inference**. When a plugin injects new variables into the environment, the `app.use()` method automatically merges those types into the application, giving you flawless autocomplete in downstream routes.

### Writing a Typed Plugin

A plugin is simply an object that implements the `ServeXPlugin<PluginSchema, PluginEnv>` interface.

```typescript
import type { ServeXPlugin, Context } from "servex";

// Define the variables this plugin injects into the context
type AuthEnv = {
  Variables: {
    user: { id: string; role: string };
  };
};

export const authPlugin: ServeXPlugin<{}, AuthEnv> = {
  name: "auth-plugin",
  setup(app, prefix) {
    // Middleware that injects the user into the Context
    app.use(async (c: Context<AuthEnv>, next) => {
       c.set("user", { id: "123", role: "admin" });
       await next();
    });

    return app;
  }
};
```

### Using a Plugin

You can register plugins globally or mount them under a specific prefix using `app.use()`. Once mounted, the generic types automatically merge.

```typescript
import { createServer } from "servex";
import { authPlugin } from "./auth-plugin";

const app = createServer();

// Mounts the plugin globally. The app's Env is mutated!
app.use(authPlugin);

app.get("/profile", (c) => {
  // `user` is fully typed thanks to Deep Type Inference!
  const user = c.get("user"); 
  return c.json({ profileId: user.id, role: user.role });
});
```

## CORS Middleware

ServeX ships with a highly optimized CORS middleware.

```typescript
import { createServer } from "servex";
import { cors } from "servex/middlewares/cors";

const app = createServer();

app.use(cors({
  origin: "https://my-frontend.com", // Can be a string, array, or function
  allowMethods: ["GET", "POST", "OPTIONS"],
  credentials: true
}));
```

## Cookies

The `Context` provides native methods to seamlessly set cookies on your outgoing response.

```typescript
app.post("/login", (c) => {
  // Set a single cookie
  c.setCookie("session_id", "12345", {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    maxAge: 3600
  });

  // Set multiple cookies at once
  c.setCookies(
    { theme: "dark", lang: "en" },
    { maxAge: 86400 }
  );

  return c.text("Logged in!");
});
```

To parse cookies, you can import the high-performance parser from `servex/cookie`.

## HTML Rendering

ServeX includes a dedicated `c.html()` method for returning HTML responses. It natively supports `HTMLBundlelike` objects and automatically sets the correct `Content-Type: text/html; charset=UTF-8` headers.

```typescript
app.get("/home", (c) => {
  return c.html("<h1>Welcome to ServeX!</h1>");
});
```
