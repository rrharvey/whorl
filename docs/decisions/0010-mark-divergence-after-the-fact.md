# 0010. A replay's departure is marked afterwards, never policed

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`eval-matching.md`.

## Context

A replayed model will not ask for exactly the recorded tool calls. That departure is
often what an experiment wants to measure. Once a replay departs, though, comparing it
step by step with its recording means less.

## Decision

Whorl lets a replay depart and marks the first departed step, and every step after it,
as tainted. `taintOf` computes taint afterwards by comparing the two runs' logs. Taint is
never an event and never a field on the run. A step departs when a call had no good
match, the model's message differs from the recording, or Whorl refused a different call
than it did the first time. The comparison carries a version, `TAINT_VERSION`, because a
change to what counts as departing changes every number computed from it.

## Consequences

- The run loop does not know it is being replayed, and taint cannot change control flow.
- A departed replay stays a valid run that can be scored.
- Taint can only be computed while the source run's log still exists.
- No scorer reads taint yet ([#70](https://github.com/rrharvey/whorl/issues/70)).

## Options rejected

- **Stopping a replay at the first departure.** It would throw away the result the
  experiment was run to get.
- **Writing taint into the run.** The run would have to know it was a replay.
