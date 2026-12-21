# 0066. A host recovers every run a crash left open, and ends it unless told to carry on

**Status:** accepted. Recorded on 2026-12-21, for
[#41](https://github.com/rrharvey/whorl/issues/41).

## Context

A process can die anywhere in a run. Today recovery closes only a run with a model request
still open ([record 0041](./0041-the-host-closes-abandoned-requests.md)). A run that died
mid-tool, between steps, or while assembling context never ends. Its stream reads as
running for good, a client watching the conversation shows it running, and `reconcile`
labels its unfinished calls `re-execute`, `retry` or `unknown-outcome` without acting.

What decides the answer:

- **Every run ends or moves on.** No run may read as running after recovery.
- **No effect runs twice unless that is safe.** The labels already say which calls are.
- **No spend nobody asked for, by default.** Recovery runs when a host starts, often with
  nobody watching the turn.
- **Unknown outcomes belong to the host.** Only the host can check whether an email went.

## Decision

One host call, `recoverRuns`, replaces `recoverAbandonedRequests`. A host calls it for a
conversation before running a turn there, as now. It finds every run that never ended
and is not paused, closes any open request as record 0041 does, then picks the run's fate.

**By default it ends the run.** Each unfinished call gets `tool.call.failed` and a failed
tool result in the conversation. For an `unknown-outcome` call the result tells the model
the effect may have happened, so the next turn can check. Then `step.failed` and
`run.failed`, with the code `process-ended`, or `request-abandoned` when a request was
open. Nothing runs again.

**A host may ask it to carry on**, by passing the agent and an unknown-outcome handler:

- `re-execute` calls run again. `retry` calls run again under their recorded key.
- Each `unknown-outcome` call goes to the handler, which returns a result, asks for a
  retry, or fails the call.
- Calls the step asked for and never started then run, and the loop continues from the
  conversation head, the way a resumed pause does.
- A step whose model answer never reached the conversation is failed, and a new step
  asks again.
- A run whose head is already a finished answer has nothing left to do, so it ends.

Either way the run stream first gets a new durable event, `run.recovered`, listing each
call and what recovery did with it, so the dev tools show where the gap was.

Only the run the conversation's last status marker names as running is carried on.
Sub-runs, such as a compaction or a sub-agent, and older runs always end. A sub-run's
parent call is recovered by its own label, and carrying it on starts a fresh sub-run.

## Consequences

- Every run in the log ends or continues, so spans close and clients stop showing a dead
  run as running.
- A chat host keeps the safe default. A background agent with no user can opt in to finish
  its work.
- Carrying on takes over the run's stream, so a stalled process's next write is rejected,
  as with record 0041.
- `whorl-dev` keeps recovering each conversation the first time it opens it, and ends runs.

## Options rejected

- **Always carry on.** Starts turns and spend nobody is watching, and an
  `unknown-outcome` call has no safe default.
- **Always end, with no carry-on.** Leaves a background agent no way to finish.
- **A timer that sweeps runs left running too long.** Record 0041 already rejected a clock
  for this: only the host knows its process is gone.
- **A separate call per case.** Three start-up calls a host must remember, in the right
  order. One call can order them itself.
