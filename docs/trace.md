# Trace API

ServeX exposes a low-level **Trace API** for measuring time spent in each lifecycle phase. Trace handlers are registered with `app.trace()` and receive listeners for `onRequest`, `onBeforeHandle`, `onHandle`, `onAfterHandle`, `onError`, and `onResponse`.

> Trace hooks add overhead. Use them for development, profiling, and observability — not on every production route unless you have measured the cost.

## Basic usage

```typescript
import { createServer } from "servex";

const app = createServer()
  .trace(async ({ onHandle, onRequest }) => {
    onRequest(({ begin, onStop }) => {
      onStop(({ end }) => {
        console.log(`[trace] request phase: ${(end - begin).toFixed(2)}ms`);
      });
    });

    onHandle(({ begin, onStop }) => {
      onStop(({ end, error }) => {
        if (error) {
          console.log(`[trace] handle failed after ${(end - begin).toFixed(2)}ms`);
        } else {
          console.log(`[trace] handle: ${(end - begin).toFixed(2)}ms`);
        }
      });
    });
  })
  .get("/", (c) => c.text("Hello"));
```

See [`examples/trace.ts`](../examples/trace.ts) for a runnable demo.

## Lifecycle phases

| Listener | When it runs |
|----------|----------------|
| `onRequest` | Start of request processing, before routing |
| `onBeforeHandle` | After route match, before handler/middleware chain |
| `onHandle` | During the main handler execution |
| `onAfterHandle` | After handler returns, before response is finalized |
| `onError` | When an error is caught in the lifecycle |
| `onResponse` | After the response is produced, before post-response work |

Each listener is called with a **process** object:

```typescript
onHandle((process) => {
  const { begin, name, onStop } = process;

  onStop(({ end, error, elapsed }) => {
    // end: timestamp when phase completed
    // error: Error if phase failed (may be null)
    // elapsed: end - begin
  });
});
```

## Multiple trace handlers

You can register more than one `app.trace()` handler. Each runs for every request.

```typescript
app
  .trace(metricsTrace)
  .trace(loggingTrace);
```

## Trace vs hooks

| | Hooks (`onRequest`, etc.) | Trace (`app.trace`) |
|--|---------------------------|---------------------|
| Purpose | Modify behavior, return responses | Observe timing, no side effects on response |
| Can return `Response` | Yes (most hooks) | No — observation only |
| Compiled into JIT | Yes | Yes — inlined when trace handlers are registered |

For modifying responses globally, use [Hooks](hooks.md). For timing and profiling, use Trace.

## Context access

The trace callback receives the request `context` and `set` for the current request:

```typescript
app.trace(({ context, set, onHandle }) => {
  onHandle(({ onStop }) => {
    onStop(() => {
      // context is the same Context instance as the handler
      console.log(context.req.method, context.req.url);
    });
  });
});
```

## Related

- [Hooks](hooks.md) — `onRequest`, `onAfterHandle`, `onError`, etc.
- [Compiler](compiler.md) — trace phases are unrolled into compiled executors
