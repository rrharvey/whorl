# 0040. The host records what a tool spends

**Status:** accepted. Recorded on 2026-12-05 from the design notes in `metrics.md`.

## Context

A tool's handler can pay for things on its own, such as a paid search API or a model
call of its own. Whorl sees the tool call start and end, and nothing that happens inside
the handler.

## Decision

Whorl records a tool call's name, outcome, duration and who answered it, and no spend.
The host records what its handlers spend in its own store, keyed by the run id and tool
call id that Whorl hands each tool. `whorl-metrics` exports `priceUsage` and
`priceSpend`, so a host can price those records with the same sheet Whorl uses.

## Consequences

- The log holds only facts Whorl observed.
- A run's total from the metrics projection covers its model calls and sub-runs. Adding
  a handler's spend to it is the host's job, and a spend cap that adds both is the host's
  policy.

## Options rejected

- **Ways for the host to hand these facts to Whorl:** a spend meter on the tool's
  context, a `detail` field on a tool's result, and a record of model calls made outside
  any turn. Whorl had all three, and removed them. Each asked Whorl to store a fact it
  never observed, and the host's store already keeps such facts under its own retention
  and erasure rules.
