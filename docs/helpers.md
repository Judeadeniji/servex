# ServeX Helpers

Standalone utilities under `servex/helpers/*` and `servex/cookie`.

## WebSockets

WebSockets are **Bun-only**. ServeX does not integrate WebSockets into `app.listen()` — you pass the manager's `websocket` object to `Bun.serve()` manually.

**Full walkthrough:** [Deploying on Bun — WebSockets](deployment/bun.md#websockets)

### Quick reference

```typescript
import { createWebSocketManager } from "servex/helpers/websocket";

const { websocket, createHandler } = createWebSocketManager({
  maxPayloadLength: 1024 * 1024,
  idleTimeout: 120,
});

const wsHandler = createHandler({
  open(ws) { console.log("connected"); },
  message(ws, msg) { ws.send(`Echo: ${msg}`); },
  close(ws, code, reason) { console.log(code, reason); },
  drain(ws) { /* backpressure cleared */ },
});

app.get("/ws", (c) => wsHandler(c));

Bun.serve({ port: 3000, fetch: app.fetch, websocket });
```

### `ServerWebSocket` API

| Method | Description |
|--------|-------------|
| `send(data)` | Send string or binary |
| `close(code?, reason?)` | Close connection |
| `subscribe(topic)` / `unsubscribe(topic)` | Pub/sub topics |
| `publish(topic, data)` | Broadcast to topic subscribers |
| `cork(fn)` | Batch sends |
| `remoteAddress` | Client address |
| `data` | Custom data from upgrade |

### Passing custom data

```typescript
app.get("/ws/:room", (c) => wsHandler(c, { room: c.params("room")! }));
```

Access via `ws.data` in handler callbacks.

## Signed Cookies

```typescript
import { getSignedCookie, setSignedCookie } from "servex/helpers/cookie";

const SECRET = "super-secret-server-key";

app.post("/login", async (c) => {
  await setSignedCookie(c, "session", "user-data", SECRET, {
    httpOnly: true,
    secure: true,
  });
  return c.text("Logged in");
});

app.get("/profile", async (c) => {
  const session = await getSignedCookie(c, "session", SECRET);
  if (!session) return c.text("Unauthorized", 401);
  return c.text(`Welcome back, ${session}`);
});
```

Low-level: `signCookie(value, secret)`, `verifyCookie(signed, secret)`.

## JWT Utilities

Manual JWT issue/verify outside the [JWT middleware](middlewares.md#jwt):

```typescript
import { sign, verify, decode } from "servex/helpers/jwt";

const SECRET = "secret-key";
const token = await sign({ userId: 123 }, SECRET);
const payload = await verify(token, SECRET);
const { header, payload: p } = decode(token); // no verify
```

## Show Routes

```typescript
import { showRoutes } from "servex/helpers/show-routes";

showRoutes(app);
const text = showRoutes(app, { returnString: true });
```

Also exported from `servex` main entry: `import { showRoutes } from "servex"`.

## Cookie parser (`servex/cookie`)

Low-level `parse` and `serialize` for cookie strings — used internally and available for custom middleware:

```typescript
import { parse, serialize } from "servex/cookie";
```

## Related

- [Deploying on Bun](deployment/bun.md)
- [Context — cookies](context.md#3-modifying-the-response)
- [Built-in Middlewares — jwt](middlewares.md#jwt)
