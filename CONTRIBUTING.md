# Contributing to ServeX

Thank you for your interest in contributing! ServeX is a performance-first HTTP framework for Bun — every change should preserve or improve throughput.

## Before You Start

1. Read [`.agents/AGENTS.md`](.agents/AGENTS.md) and the rules under [`.agents/rules/`](.agents/rules/) — especially V8/Bun JIT optimization and benchmarking guidelines.
2. Browse the guides in [`docs/`](docs/) for architecture context (routing, compiler, adapters, middleware). Start at [`docs/README.md`](docs/README.md).

## Development

```bash
bun install
bun test
bun run bench   # if benchmarking your change
```

## Pull Requests

- Keep diffs focused — no drive-by refactors.
- Run `bun test` before submitting.
- If your change touches the hot path (router, compiler, `fetch`, adapters), run relevant benchmarks and report results.
- Do not regress performance for ergonomics without explicit discussion.

## Reporting Issues

Open an issue on [GitHub](https://github.com/judeadeniji/servex/issues) with reproduction steps, Bun version, and expected vs actual behavior.
