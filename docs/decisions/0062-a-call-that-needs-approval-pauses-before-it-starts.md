# 0062. A call that needs approval pauses the run before it starts

**Status:** accepted. Recorded on 2026-12-21, when tools gained `needsApproval`
([#108](https://github.com/rrharvey/whorl/issues/108)).

## Context

Some tools should run only after a person says yes, such as a tool that deletes a note.
Today a host builds this by hand from a client-side tool. Whorl defines
`tool.call.authorized` and `tool.call.denied`, and audit reads both, but nothing writes
`tool.call.authorized`.

## Decision

- A tool may set `needsApproval`, either `true` or a function of the parsed arguments that
  answers `true` or `false`. The model never sees it, so it does not move `schemaVersion`.
- A call that needs approval writes `run.paused` with `waitingFor: "approval"` and stops,
  before `tool.call.started`. Nothing waits in memory, the same as a client-side tool.
- The answer comes through `resumeTurn` with a `decision` in place of a `result`, or
  `POST /runs/:id/tool-decision` on the HTTP host. A yes writes `tool.call.authorized`
  with `decidedBy: "human"`, and the server runs the handler. A no writes
  `tool.call.denied` with code `declined`, and the model reads that as the tool's error
  result, with the person's reason when they give one.
- When the function answers `false`, the call writes `tool.call.authorized` with
  `decidedBy: "policy"`, so audit shows the check ran. A tool with no `needsApproval`
  writes neither event, as today.
- An approval waits `suspensionTimeoutMs`, measured from `run.paused`, then expires.
- A tool that needs approval never runs in a concurrent batch, and a replay never asks:
  the recording answers, as it does for every call under a replay.

## Consequences

- One pause at a time. The run stops at the first call that needs approval. On resume,
  the calls after it in the same step run, and the next one that needs approval pauses
  the run again. Client-side tools resume the same way.
- The event's envelope already names who answered.
- `needsApproval` sits on the tool's handler, beside `run`, so a client-side tool, which
  has no handler, cannot set it. A client-side call already goes to the person.

## Options rejected

- **Sign the approval.** The answer arrives on an authenticated request, and the server
  checks it against the log: the run must be paused on that call, waiting for a decision.
  The call's arguments are on the log and cannot change, so a yes approves only what the
  person was shown. A signature would cross no boundary the host does not already guard.
- **Ask for every call in a step at once.** It reads better for a person, but it changes
  how a step settles its calls. It can come later without changing the events.
- **Build it on a client-side `confirm` tool.** The model would have to call it first and
  could skip it. Approval has to sit where the model cannot route around it.
