# 0002. One writer per stream, enforced by the driver

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`event-log.md`.

## Context

The log is split into streams, one per conversation and one per run. Each event in a
stream gets a `seq`, a number that counts up with no gaps. Readers rely on that order. If
two processes wrote one stream at once, their numbers could collide or interleave, and a
reader could no longer trust the order.

## Decision

Whorl allows one writer per stream at a time. The `LogWriter` assigns every `seq`, so
ordering has one authority. When a writer opens a stream, the storage driver gives it a
new epoch number. The driver rejects any write made under an older epoch. If two
processes both write one stream, the newer one takes over and the older one's next write
is rejected.

## Consequences

- Order inside a stream has one source, and readers can resume from a `seq`.
- A process that lost a stream finds out on its next write, never later.
- Every storage driver must check epochs. The conformance suite in
  `packages/conformance` tests that a driver rejects a stale epoch.
- Two processes cannot share one stream. A host that runs
  several processes should send each conversation to one of them.

## Options rejected

- **Trusting the host to run one writer.** Nothing would notice a second writer until
  the log was already wrong.
