# 0041. The host closes requests left open by a dead process

**Status:** superseded by [0066](./0066-a-host-recovers-every-run-a-crash-left-open.md), which
keeps its rule and widens it to every run a crash left open. Recorded on 2026-12-05 from
the design notes in `metrics.md`.

## Context

The loop writes `model.request.started` to disk before a request goes out, because a
request costs money. If the process dies before the response arrives, that request stays
open in the log, and its run never ends.

## Decision

A host calls `recoverAbandonedRequests` for a conversation when it starts, before it
runs a turn there. Each open request in a run that never ended gets
`model.request.abandoned`, then `step.failed` and `run.failed`, all with the code
`request-abandoned`. The metrics projection shows the request with outcome `abandoned`
and no latency. A host estimator may price it, and otherwise it counts as `unmetered`.

## Consequences

- Every run in the log ends, so totals and spans close.
- Recovery takes over the run's stream. If another process still has that turn going,
  that process's next write is rejected. The second writer wins.
- A spend cap has to treat `unmetered` like `unpriced`, because it cannot know the
  amount.

## Options rejected

- **Close a request after a timeout.** A timeout would replace a fact with a clock. It
  would mark live requests as dead on a slow day, and it would invent spend that may
  never have happened. Only the host knows that its own process is gone.
