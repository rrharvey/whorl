# 0016. The dev tools run their own server

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`devtools.md`.

## Context

`packages/http` serves end users, the least trusted readers. It hides system prompts and
tool arguments, and its routes are shaped around what a chat client may do. The dev
tools read everything, replay runs, and spend money on model calls.

## Decision

The dev tools run a second server, apart from `packages/http`. It listens on localhost by
default. It shows content in full, because its reader is the operator looking at their
own database. A host that wants both servers runs both. What stands in front of the dev
tools server, such as a proxy or a tunnel, is the host's choice. The server has no user
accounts.

## Consequences

- The runtime routes never need operator login.
- Exposing the dev tools beyond the local machine takes a deliberate step.
- The dev tools read the raw log, so they went through the same security review as
  metrics and diagnostics. See [0004](./0004-redact-on-the-way-out.md).
- Secrets still never show, because they are dropped before the event is written.

## Options rejected

- **More routes on `packages/http`.** One listener would mix two levels of trust and two
  audiences, and the runtime routes would need operator login they otherwise never need.
