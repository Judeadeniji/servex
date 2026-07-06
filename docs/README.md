# ServeX Documentation

ServeX is a high-performance, TypeScript-first HTTP framework built for [Bun](https://bun.sh).

## Getting started

1. [Quick start](../README.md#-quick-start) — install and run your first app
2. [Configuration](configuration.md) — all `createServer()` options
3. [Routing](routing.md) — methods, params, validation, nesting
4. [Context](context.md) — the `c` object API reference
5. [Deploy on Bun](deployment/bun.md) or [Cloudflare Workers](deployment/cloudflare.md)

## Core guides

| Guide | Description |
|-------|-------------|
| [Routing](routing.md) | HTTP methods, static handlers, params, wildcards, `route()`, `mount()` |
| [Configuration](configuration.md) | `ServerOptions`, compilation, performance knobs |
| [Context](context.md) | Request parsing, responses, state, cookies, streaming |
| [Middleware](middleware.md) | Writing and composing custom middleware |
| [Built-in Middlewares](middlewares.md) | CORS, JWT, static files, compression, rate limit, logger |
| [Hooks](hooks.md) | `onRequest`, `onBeforeHandle`, `onAfterHandle`, `onError` |
| [Trace](trace.md) | Per-phase performance timing with `app.trace()` |
| [Errors](errors.md) | `HttpException`, named error classes, `onError` |
| [Plugins](plugins.md) | Reusable modules with deep type inference |
| [Features](features.md) | CORS, cookies, HTML, inline static handlers |
| [State & Storage](state.md) | Context variables, `createStorage()` |
| [Routers](routers.md) | `RouterType.SONIC`, `RADIX`, `TRIE` |
| [Compiler](compiler.md) | JIT/AOT, compose-fetch, context-free fast path |
| [Adapters](adapters.md) | `BunAdapter`, `CloudflareAdapter`, `WebStandardAdapter` |

## Deployment

| Guide | Description |
|-------|-------------|
| [Bun](deployment/bun.md) | `listen()`, native routes, WebSockets, production config |
| [Cloudflare Workers](deployment/cloudflare.md) | Wrangler, bindings, `jit: false`, limitations |

## Clients & integration

| Guide | Description |
|-------|-------------|
| [HTTP Client](client.md) | Typed `createClient()` for your app's routes |
| [RPC](rpc.md) | Type-safe RPC registry, plugin, and client |

## Advanced

| Guide | Description |
|-------|-------------|
| [Signals](signals.md) | Hierarchical cancellation via `c.routine()` |
| [Helpers](helpers.md) | WebSockets, JWT, cookies, `showRoutes()` |

## Examples

Runnable examples live in [`examples/`](../examples/):

| Example | Topic |
|---------|-------|
| [`simple.ts`](../examples/simple.ts) | Minimal app |
| [`todo.ts`](../examples/todo.ts) | CRUD API + middleware |
| [`params.ts`](../examples/params.ts) | Route parameters |
| [`query.ts`](../examples/query.ts) | Query strings |
| [`body.ts`](../examples/body.ts) | Request bodies |
| [`cookie.ts`](../examples/cookie.ts) | Cookies |
| [`headers.ts`](../examples/headers.ts) | Response headers |
| [`redirect.ts`](../examples/redirect.ts) | Redirects |
| [`stream.ts`](../examples/stream.ts) | Streaming responses |
| [`html.ts`](../examples/html.ts) | HTML responses |
| [`html-import.ts`](../examples/html-import.ts) | HTML bundles |
| [`file.ts`](../examples/file.ts) | File responses |
| [`error.ts`](../examples/error.ts) | Error handling |
| [`hooks.ts`](../examples/hooks.ts) | Lifecycle hooks |
| [`defer.ts`](../examples/defer.ts) | Post-response `c.defer()` |
| [`trace.ts`](../examples/trace.ts) | Trace API |
| [`router.ts`](../examples/router.ts) | Sub-routing with `route()` |
| [`store.ts`](../examples/store.ts) | Storage adapters |
| [`rpc-client.ts`](../examples/rpc-client.ts) | RPC client |

Run an example:

```bash
bun run examples/simple.ts
```
