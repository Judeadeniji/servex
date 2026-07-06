# Internal Compiler (AOT & JIT)

ServeX achieves its extreme performance by abandoning traditional array-iteration middleware chains (like Express or Koa). Instead, it compiles the entire routing and middleware stack into a single, perfectly flat JavaScript function at runtime.

You can configure the compiler behavior when instantiating the server:

```typescript
const app = createServer({
  jit: true,  // Just-In-Time compilation (default: true)
  aot: true,  // Ahead-Of-Time compilation (default: true)
});
```

Set `aot: false` only when debugging — handlers are still JIT-compiled on demand, but executors are not pre-cached at `listen()` / `compile()` time.

## Why Compilation?

In standard frameworks, calling `await next()` creates a new closure, pushes to the call stack, and iterates over an array of functions. Over millions of requests, allocating these closures causes severe Garbage Collection (GC) pauses.

ServeX's `compileHandlerChain` converts your middleware arrays into a monolithic string evaluated via `new Function()`.

**The resulting compiled function:**

1. **Monomorphic Call Sites**: V8 can optimize flat `switch` cases perfectly, preventing CPU pipeline stalls.
2. **Zero Allocations**: Allocates exactly 1 closure per request instead of `N` closures.
3. **State Optimization**: Uses a simple integer state machine to track `next()` calls, short-circuiting, and duplicate call prevention without array allocations.

## AOT vs. JIT

- **JIT (Just-In-Time)**: Route executors are compiled the *first time* a specific route is hit (or when `app.compile()` runs). This speeds up server boot time.
- **AOT (Ahead-Of-Time)**: All route executors are pre-compiled synchronously when you call `app.listen()` or `app.compile()`. This adds a few milliseconds at boot but guarantees maximum throughput from the very first request. **Recommended for production.**

## Route Lifecycle Compilation

`compileRouteLifecycle` in `src/compiler/index.ts` unrolls the full request lifecycle for each route into one async function:

- Global and route middlewares
- `onRequest`, `onBeforeHandle`, `onAfterHandle`, `onError` hooks
- Trace phases (when enabled)

`src/core/fetch.ts` matches a route, resolves params, and dispatches the cached executor — no per-request middleware array iteration.

## Context-Free Fast Path (`compose-fetch`)

Routes with no middleware, no hooks, and a trivial handler (e.g. `() => "Hello"` or `(c) => c.text("Hello")`) are detected as **context-free** at compile time.

For those routes, `compileFetch` (`src/compiler/compose-fetch.ts`) generates a dedicated `fetch` function with:

1. Inlined URL parsing
2. A `switch` on static paths
3. Direct `new Response(...)` bodies when `tryInlineHandler` can extract them (`src/compiler/inline.ts`)

Dynamic routes still fall through to the normal `dispatchFetch` pipeline. Routes with middleware or hooks always use the full lifecycle executor.

### Options

```typescript
const app = createServer({
  bareResponseHeaders: false, // default — keep Content-Type on text responses
  nativeStaticResponse: false, // pass context-free GETs into Bun.serve routes table
});
```

`bareResponseHeaders: true` omits explicit `Content-Type` headers on compiled static responses. This is a **benchmark-only** knob — omitting headers is not HTTP-spec faithful and can break clients.

## SonicRouter Param Capture

The SonicRouter JIT returns `paramValues` (a positional `string[]`) instead of a keyed `params` object in the hot match path. `resolveRouteParams` in `fetch.ts` reconstructs `{ [key]: value }` from `paramValues` and `store.paramsKeys` when handlers need named params.
