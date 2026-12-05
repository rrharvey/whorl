# 0027. Each run has its own stream and its own sequence

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`surviving-a-crash.md`.

## Context

Several runs can work at once: a turn, the sub-agents it starts, and the run that writes
a summary of old messages. Each flushes to disk before every effect. The log needs an
order for their events.

## Decision

Every run, including every sub-agent run, writes to its own stream with its own `seq`
numbers. A child run names its parent with `parentRunId` on `run.started`, and events
name what caused them with `causedBy`.

## Consequences

- One run's flush never waits on another's. Sub-agents that run side by side stay side
  by side at the moments that matter most, the flushes before effects.
- The log records only the orders that really exist: each run's own order, and the
  links between runs.
- A reader that wants every run of a conversation asks the driver to list its streams.

## Options rejected

- **One counter shared by all runs.** Every flush before an effect would wait in one line
  across all runs, so parallel agents would run one at a time. A single merged order
  would also claim an order between events that happened at the same time.
