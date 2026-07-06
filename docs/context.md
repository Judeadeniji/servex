# The Context Object

The `Context` (commonly abbreviated as `c`) is the central object passed into every handler, middleware, and lifecycle hook. It encapsulates the incoming Request and provides performant, type-safe utilities to parse data, read parameters, manage execution lifecycles, and construct a Response.

## 1. Request Data & Parsing

- **`c.req`**: The underlying standard Fetch `Request` object.
- **`c.req.json()`**: Reads and parses the body as JSON.
- **`c.formData()`**: Reads and parses the body as `FormData`.
- **`c.urlEncoded()`**: Reads the body as `URLSearchParams`.

### URL Parameters

- **`c.params()`**: Returns all matched route parameters as a record.
- **`c.params("id")`**: Gets a single path parameter (e.g. from `/users/:id`).
- **`c.setParams(params)`**: Overrides route parameters (advanced).

### Query Parameters

- **`c.query()`**: Returns all query parameters as `URLSearchParams`.
- **`c.query("search")`**: Gets the first value of a query parameter.
- **`c.queries()`**: Returns all query values as `Record<string, string[]>`.
- **`c.queries("tags")`**: Gets all values for a key (e.g. `?tags=a&tags=b`).

### Validation Data

- **`c.valid(target)`**: Returns strictly-typed data when using the `validator` middleware. Targets: `"body"`, `"query"`, or `"params"`.

## 2. State & Environment

- **`c.set("key", value)`**: Sets a strongly-typed request-scoped variable.
- **`c.get("key")`**: Retrieves a variable.
- **`c.env`**: Runtime environment variables and bindings (Cloudflare KV, D1, `process.env`, etc.).
- **`c.executionCtx`**: Underlying serverless execution context (e.g. Cloudflare `ctx.waitUntil()`).

## 3. Modifying the Response

- **`c.setCookie(name, value, options)`**: Sets a single cookie.
- **`c.setCookies(cookiesObj, options)`**: Sets multiple cookies at once.
- **`c.setHeaders({ "Cache-Control": "..." })`**: Appends or overwrites outgoing response headers.
- **`c.header()`**: Returns the mutable `Headers` object for the outgoing response.
- **`c.res()`**: Builds the final `Response` from accumulated headers and cookies.

## 4. Constructing Responses

- **`c.json(obj, status?)`**: JSON response with `application/json` headers.
- **`c.text(string, status?)`**: Plain text response.
- **`c.html(string | stream, init?)`**: HTML response.
- **`c.stream(readableStream, status?, headers?)`**: Streaming response body.
- **`c.redirect(url, status?)`**: Redirect (defaults to 302).
- **`c.status()`**: Current response status code.

### Errors

There is no `c.notFound()` helper. Use one of:

```typescript
import { NotFoundError } from "servex";
import { HttpException } from "servex/http-exception";

// Named error class (recommended)
throw new NotFoundError("User not found");

// HttpException static helper
throw HttpException.notFound("User not found");

// Context shorthand — returns an HttpException (throw or return it)
throw c.error(404, "User not found");
```

See [Errors](errors.md) for the full error API.

## 5. Lifecycles & Advanced Utilities

- **`c.defer(fn)`**: Runs a function *after* the response is sent. Ideal for logging or analytics.
- **`c.routine()`**: Returns the hierarchical `SignalContext` for cancellation and scoped values.
- **`c.setRoutine(signalCtx)`**: Overrides the active routine for the rest of the request.
- **`c.markFinished()`**: Called internally when the request lifecycle completes.

See [Signals](signals.md) for `withCancel`, `withTimeout`, and related helpers.
