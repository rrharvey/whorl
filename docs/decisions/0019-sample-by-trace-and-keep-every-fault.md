# 0019. Sample by trace, and keep every fault

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`diagnostics-sampling.md`.

## Context

A host may not want every trace sent to its tracing service. Dropping single events
would leave traces with holes. Several processes write events for the same trace, and
they cannot coordinate a decision about each one.

## Decision

Diagnostics keeps or drops a whole trace. It hashes the event's `traceId` and compares
the result against a rate. The hash is 32-bit FNV-1a with a mixing step on the end,
written out in `sample.ts`. Faults are always kept, whatever the rate. The default rate
keeps everything.

## Consequences

- Every process reaches the same answer about a trace, with nothing recorded and no
  new field on any event.
- A sub-run inherits its parent's `traceId`, so one decision covers a whole tree of
  runs.
- A host that adopts an inbound `traceparent` header gets the same decision as the
  system that sent it, because both hash the same string.
- A fault kept from a dropped trace arrives alone, without the steps that led to it.
- Sampling is something a host turns on. A too-high rate shows up on a bill. A too-low
  rate shows up as a missing trace during an incident.

## Options rejected

- **Sample by `runId`.** Conversation events have no `runId`, so an expiry or a deletion
  mark would have nothing to hash. A sub-run has its own `runId`, so the parent could be
  kept while its summarization was dropped.
- **Plain FNV-1a.** It clumps ids that differ only at the end, such as counters or
  timestamps. In a test, a host asking to keep a quarter of its traces got a fifth.
- **Hold each trace until it ends, so a late fault could keep it.** Memory would grow
  without limit, and nothing can say when a run that stopped writing is over.
- **A `sampled` flag on `run.started`.** It would put a permanent field on a permanent
  event for the sake of a short-lived, best-effort view.
