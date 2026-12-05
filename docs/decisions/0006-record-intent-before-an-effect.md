# 0006. Record the intent before a tool's outside effect

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`event-log.md`.

## Context

Some tools change things outside Whorl. They send an email, charge a card or update a
record. If the process crashes while such a tool runs, someone has to answer a hard
question afterwards: did the effect happen? Without a record that the tool was started,
nobody can say.

## Decision

A tool declares itself `effectful` when it changes something outside Whorl. Before an
effectful tool runs, the run writes its `tool.call.started` event and waits until the
event is on disk. If that write fails, the run stops and the tool never runs. The
outcome follows as
`tool.call.completed` or `tool.call.failed`.

## Consequences

- After a crash, the log always shows whether an effectful tool was attempted. A started
  event with no outcome means the effect may or may not have happened, and the host can
  check.
- An effectful tool waits for one disk write before it runs.
- A tool not declared effectful pays no extra wait.
- Audit keeps both the intent and the outcome. See
  [0005](./0005-audit-scope-is-a-filter.md).

## Options rejected

- **Recording only the outcome.** A crash in the middle would leave no trace of the
  attempt.
