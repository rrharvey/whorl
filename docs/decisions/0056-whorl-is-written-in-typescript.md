# 0056. Whorl is written in TypeScript, and other languages join through the log

**Status:** accepted. Recorded on 2026-12-20, when the choice of language was reviewed before the open-source release.

## Context

Whorl is being prepared for open source, so its language was weighed once more against
Python, Go and Rust. Whorl runs on both ends of the wire: a server writes the log, and a
browser client and the dev tools UI read it. Its adopters are teams building agents into
their own products. A turn spends most of its time waiting on a model or a tool, and the
storage engines do the heavy work.

## Decision

Whorl stays in TypeScript. Code in another language joins by reading and writing the
same log and the same client protocol, through published JSON Schemas and fixtures
([#249](https://github.com/rrharvey/whorl/issues/249)), never through a port.

## Consequences

- The server, the browser client and the dev tools share one set of types.
- Event unions, closed tool schemas and typed tool arguments lean on TypeScript's type
  system.
- Types vanish at runtime, so records read back from storage are checked at the boundary.
- Teams that work in Python, where most data, ML and eval tooling lives, cannot use Whorl
  directly until the log has a language-neutral contract.
- Storage on `node:sqlite` and the Node 24 floor keep the stores off Bun, Deno and edge
  runtimes. Only the HTTP handler runs there.

## Options rejected

- **Python.** It has the largest agent audience, but the browser client and dev tools
  would stay in TypeScript, leaving two codebases.
- **Go.** It suits a long-running server and single-binary deploys, but it has no sum
  types to model an event union, a small agent ecosystem, and no browser.
- **Rust.** It is correct and fast, but slow to change in a field that moves monthly, and
  hard for adopters to pick up. Speed does not matter much when a turn mostly waits.
- **A second full implementation.** Two copies of the run loop and stores would drift.
  One implementation with a shared log contract gives other languages the parts they need.
