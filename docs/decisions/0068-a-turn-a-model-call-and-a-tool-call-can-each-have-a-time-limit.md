# 0068. A turn, a model call and a tool call can each have a time limit

**Status:** proposed. Recorded on 2026-12-21, for
[#124](https://github.com/rrharvey/whorl/issues/124).

## Context

A turn stops at `maxSteps` or when the host aborts its signal. Nothing stops a turn that
is slow: a model stream that hangs, or a tool that waits on a service that never answers.
The host has to build its own timers, and when one fires the log says only `cancelled`,
so metrics and the dev tools cannot tell a timeout from a person pressing stop.

The criteria for a fix:

- Each limit is optional, and an agent with none behaves exactly as it does today.
- A limit that fires leaves its own failure code on the log.
- Time a run spends paused, waiting for an approval or a client-side tool, does not count.
  A person who answers an approval an hour later should not find the turn timed out.

## Decision

`defineAgent` and `TurnRequest` take three optional limits, in milliseconds:

- `turnTimeoutMs` bounds the turn's working time. When it fires, the run's signal aborts,
  and the run ends with `run.failed`, code `turn-timeout`.
- `modelCallTimeoutMs` bounds each model request, retries included. When it fires, the
  run ends with `run.failed`, code `model-call-timeout`, and any partial text is kept the
  way an interrupted stream keeps it today.
- `toolTimeoutMs` bounds each tool call. A tool can set its own `timeoutMs`, which wins.
  When it fires, the call's signal aborts, Whorl stops waiting, and the call ends with
  `tool.call.failed`, code `tool-timeout`. The run carries on, and the model reads the
  failure like any other tool error. For an effectful tool the message says the call may
  still have finished, because Whorl cannot know.

Working time is worked out from the run's own events: the time from `run.started` or a
resume to the next pause or the last event written. A resumed run, or one a crash
recovery carries on, starts with the time it has already used.

## Consequences

- Hosts get timeouts with no timers of their own, and each one is counted by its code.
- A handler that ignores its signal keeps running after its call timed out. Its result is
  dropped. Whorl cannot stop JavaScript that does not listen.
- No new event or field is needed, so no event version moves.
- Crash recovery ([#41](https://github.com/rrharvey/whorl/issues/41)) reads the same
  working-time helper when it decides whether a run it carries on is already out of time.

## Options rejected

- **A limit on the whole step:** a step's length is mostly its tool calls, which the tool
  limit already bounds one by one, and the turn limit bounds the rest. A hung model
  stream was the gap, so the limit sits on the model call.
- **Count wall-clock time, pauses included:** an approval that waits overnight would time
  the turn out before the person answered.
- **Record working time on `run.paused`:** a new field, and it would miss a run that
  crashed before it paused. The event times already hold the answer.
- **Default limits:** any number would be wrong for some agent, and a default would
  change how existing agents behave.
