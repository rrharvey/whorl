# Whorl

An agent framework built on an append-only event log.

> **Status: pre-alpha.** Nothing is published. The design is written down in
> [`docs/`](./docs) and the code is being built in the order set out in the
> [implementation plan](./docs/implementation-plan.md).

The core premise is that the event log is the source of truth, not a side effect of it.
Conversation state, audit records, metrics, and the client stream are all projections of
one ordered, durable log — so they can never quietly disagree with each other.

## Design docs

Read these in roughly this order:

| Document                                                            | What it covers                                                             |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [`event-log.md`](./docs/event-log.md)                               | One log, its readers, and what the client and audit each see               |
| [`storage-driver.md`](./docs/storage-driver.md)                     | The interface a host implements, and the reference driver                  |
| [`scaling.md`](./docs/scaling.md)                                   | The ladder from one SQLite file to many nodes, and what swaps              |
| [`event-taxonomy.md`](./docs/event-taxonomy.md)                     | The envelope, naming, the type list, payload rules, versioning             |
| [`conversation-and-context.md`](./docs/conversation-and-context.md) | The message tree, slots, and what gets sent to the model                   |
| [`default-assembly-policy.md`](./docs/default-assembly-policy.md)   | What the framework's own assembly policy does, rule by rule                |
| [`metrics-and-cost.md`](./docs/metrics-and-cost.md)                 | Token counts, timings, and where dollar figures come from                  |
| [`eval-harness.md`](./docs/eval-harness.md)                         | Replay modes, fixtures, matching, datasets, experiments, scoring           |
| [`diagnostics.md`](./docs/diagnostics.md)                           | Sampled traces, the transient channel, and faults that never become events |
| [`devtools.md`](./docs/devtools.md)                                 | The dev tools surface: one function library, an HTTP server, a CLI         |
| [`implementation-plan.md`](./docs/implementation-plan.md)           | Build order, and what must be right before the first real event            |
| [`turn-sequence.md`](./docs/turn-sequence.md)                       | What one turn actually does today, in order, as sequence diagrams          |

## Packages

| Package                                           | What it holds                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------- |
| [`whorl-events`](./packages/events)               | The envelope, identifiers, ULIDs, content tags, and `ContentPart`     |
| [`whorl-tools`](./packages/tools)                 | The tool declaration, and how a replay matches its calls              |
| [`whorl-slots`](./packages/slots)                 | Slot declarations, the operation set, and the fold over them          |
| [`whorl-log`](./packages/log)                     | The driver interface, the writer that owns `seq`, and projections     |
| [`whorl-sqlite`](./packages/sqlite)               | The reference storage driver, on `node:sqlite`                        |
| [`whorl-memory`](./packages/memory)               | A second driver, in memory, that proves the contract is portable      |
| [`whorl-conformance`](./packages/conformance)     | The kit that qualifies a storage driver                               |
| [`whorl-conversation`](./packages/conversation)   | The conversation tree, and the commands that move its head            |
| [`whorl-run`](./packages/run)                     | Assembly, the model interface, the two streams a turn writes          |
| [`whorl-client`](./packages/client)               | What the least trusted consumer may see, and nothing else             |
| [`whorl-audit`](./packages/audit)                 | What was done and on whose authority, kept for as long as it must     |
| [`whorl-metrics`](./packages/metrics)             | Tokens, latency, and cost, derived from the log rather than in it     |
| [`whorl-eval`](./packages/eval)                   | Scorers over recorded runs, replay under a new setup, and experiments |
| [`whorl-diagnostics`](./packages/diagnostics)     | Sampled traces, live deltas, and the faults that never become events  |
| [`whorl-sqlite-stores`](./packages/sqlite-stores) | Durable rows for every projection and store, in the log's own file    |
| [`whorl-http`](./packages/http)                   | An HTTP host over the client stream, on SSE                           |
| [`whorl-browser`](./packages/browser)             | The other end of that host: transport, and the tree it rebuilds       |
| [`whorl-anthropic`](./packages/anthropic)         | The Anthropic renderer and model adapter                              |
| [`whorl-devtools`](./packages/devtools)           | The dev tools surface: one function library, an HTTP server, a CLI    |
| [`whorl-devtools-ui`](./packages/devtools-ui)     | The web UI skin for `whorl-devtools`, served by its `uiDir` option    |

Every package but `whorl-anthropic` has no runtime dependencies. That one has exactly
one, `@anthropic-ai/sdk`, and it is the only reason the claim needs a qualifier — a host
that ships its own provider package never installs it.

## Examples

[`examples/chat`](./examples/chat) is a terminal chat that uses the whole stack, and the
quickest way to see what a turn records. `pnpm chat` runs it; `/log` prints the run stream and
`/verify` rebuilds the payload from that record and checks it against the stored hash. `/cost`
and `/audit` read the two projections that follow the same log, each keeping its own place in
the same file. `/diag` reads the third reader, which is the one that is not a projection: it
writes to a file that rotates, keeps no place at all, and so can never hold up a deletion.

More land in the order the [implementation plan](./docs/implementation-plan.md) sets out.
That plan's [Where we are](./docs/implementation-plan.md#where-we-are) section tracks what
is built.

## Getting started

Requires [Node.js](https://nodejs.org) 24+ and [pnpm](https://pnpm.io) 11+. A
[dev container](./.devcontainer/devcontainer.json) is included; opening the repo in it
gives you the pinned toolchain with nothing to install locally.

```sh
pnpm install
pnpm check
```

`pnpm check` runs lint, build, typecheck, type-aware lint, and tests. It never calls a
provider: `*.live.test.ts` files are excluded from the default run rather than gated on a
key, so a test that costs money is not one environment variable away from every commit.
`pnpm test:live` is the opt-in, and reads `ANTHROPIC_API_KEY` (or `CLAUDE_API_KEY`) from a
`.env` at the repo root.

Individual steps:

```sh
pnpm build          # tsc --build across the workspace
pnpm watch          # incremental rebuild on change
pnpm test           # run the test suite once
pnpm test:watch     # re-run tests on change
pnpm test:live      # the tests that call a real provider — opt-in, costs money
pnpm typecheck      # type-check sources and tests
pnpm lint           # lint rules and formatting
pnpm lint:types     # the lint rules that need type information (slower)
pnpm format         # apply fixes
pnpm clean          # remove build output
```

## Conventions

- **TypeScript** is strict, ESM-only, and NodeNext. `verbatimModuleSyntax` is on, so
  type-only imports need `import type`; relative imports need the `.js` extension.
- **Tests** live next to the code as `*.test.ts` and run under
  [Vitest](https://vitest.dev). The build excludes them from `dist`; `pnpm typecheck`
  type-checks them.
- **Linting and formatting** come from the [oxc](https://oxc.rs) toolchain — `oxlint` for
  rules, `oxfmt` for formatting. Don't hand-format; `pnpm format` decides.

## Adding a package

A package is `packages/<name>/` containing:

```
package.json          name "@rharvey/whorl-<name>", "type": "module", version 0.0.0,
                      exports "." -> { types: ./dist/index.d.ts, default: ./dist/index.js },
                      scripts: build "tsc --build", typecheck "tsc --project tsconfig.test.json"
tsconfig.json         extends ../../tsconfig.base.json; rootDir src, outDir dist;
                      include ["src/**/*.ts"], exclude ["src/**/*.test.ts"];
                      add types ["node"] if the package imports node: builtins
tsconfig.test.json    extends ./tsconfig.json with noEmit + composite:false, exclude []
                      — this is what type-checks the tests
src/index.ts
```

Then add a reference to it in the root [`tsconfig.json`](./tsconfig.json) so `tsc --build`
picks it up, depend on siblings with `"workspace:^"`, and pull shared tools from the
`catalog:` in [`pnpm-workspace.yaml`](./pnpm-workspace.yaml) so versions stay in step.
