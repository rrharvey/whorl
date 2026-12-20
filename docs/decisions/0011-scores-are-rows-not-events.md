# 0011. Scores are rows, not events

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`eval-scoring.md`.

## Context

The first design wrote each score as a `score.evaluated` event. A score is written after
a run ends, sometimes again under a new scorer version, by code that must not reopen the
finished run's stream. Every stream belongs to a conversation or a run, and a score
belongs to neither.

## Decision

Whorl writes each score as a row in the eval store, with the fields the event would
have had: `scorerId`, `scorerVersion`, the case, the experiment, `value`, `passed` and
`judgeRunId`. Rescoring is append-only. A new scorer version writes new rows beside the
old ones.

## Consequences

- A finished run's stream stays closed.
- The storage driver needs no third kind of stream.
- Reports pin a scorer and its version, the way a rebuild pins versions.
- If scores ever become events, the shape is already settled
  ([`packages/whorl/src/eval/record.ts`](../../packages/whorl/src/eval/record.ts)).

## Options rejected

- **A `score.evaluated` event.** It would need a third stream scope, which changes the
  storage driver interface for every driver anyone writes.
