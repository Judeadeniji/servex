# HTTP Client

ServeX provides a typed HTTP client via `servex/client`. It mirrors your app's route tree at compile time — path segments become property accessors, HTTP methods become function calls.

## Basic usage

Export your app type (or the app instance type) and pass it to `createClient`:

```typescript
// server.ts
import { createServer } from "servex";

export const app = createServer()
  .get("/users", (c) => c.json([{ id: 1, name: "Ada" }]))
  .get("/users/:id", (c) => c.json({ id: c.params("id") }));

export type App = typeof app;
```

```typescript
// client.ts
import { createClient } from "servex/client";
import type { App } from "./server";

const client = createClient<App>("http://localhost:3000");

const all = await client.users.get();
const one = await client.users[":id"].get({ params: { id: "42" } });
```

## Path building

The client builds URLs from property access:

| Client call | HTTP request |
|-------------|--------------|
| `client.users.get()` | `GET /users` |
| `client.users[":id"].get({ params: { id: "1" } })` | `GET /users/1` |
| `client.api.v1.health.get()` | `GET /api/v1/health` |

Dynamic segments use bracket notation with the param name: `client.users[":id"]`.

## Request options

```typescript
await client.users.post({
  body: { name: "Bob" },
  headers: { Authorization: "Bearer token" },
  query: { draft: true },
  params: { id: "1" },       // path params
  onRequest: (req) => req,   // mutate Request before send
  onResponse: (res) => res,  // mutate Response after receive
});
```

## Client options

```typescript
const client = createClient<App>("http://localhost:3000", {
  fetch: app.fetch,          // in-process — no network
  onRequest: (req) => req,
  onResponse: (res) => res,
});
```

Pass `fetch: app.fetch` in tests to call the app directly without starting a server.

## RPC client

For the RPC subsystem (separate from route-based HTTP), see [RPC](rpc.md) and `createRPCClient` from `servex/rpc`.
