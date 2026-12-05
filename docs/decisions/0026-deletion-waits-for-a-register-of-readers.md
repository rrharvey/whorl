# 0026. Deletion waits for a register of readers, with no default and no force flag

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`checkpoints-and-rebuilds.md`.

## Context

Whorl destroys a conversation only after every reader has read it, so no reader is left
with a hole. The gate needs to know which readers to wait for. The driver can list the
checkpoints it holds, but not who ought to have one. A stuck reader can also hold a
deletion up for as long as it stays stuck.

## Decision

The host passes a register of expected readers to `destroyMarkedConversation`. The
argument is required and has no default. A registered reader with no checkpoint counts
as position 0. A host may set `overdueAfterMs`, measured from the deletion mark, which
changes the outcome from `readers-behind` to `readers-overdue`. Nothing skips a reader.
To let a deletion through past a stuck reader, a person removes that reader from the
register.

## Consequences

- A host that forgets its projections fails safe: deletions wait.
- A host with no projections must pass an empty register on purpose.
- The overdue outcome names the readers holding the gate, so the person deciding knows
  what they are giving up.
- Whorl never announces an overdue deletion. The host has to call the gate, or
  `findMarkedConversations`, and raise its own alarm.

## Options rejected

- **Trust whatever checkpoint rows the driver holds.** A reader that never saved a
  checkpoint would be invisible, and deletion would leave it a hole.
- **A default register.** A default cannot tell a host with no projections from one that
  forgot to list them, and the second case destroys data nobody read.
- **A force flag on the overdue outcome.** Skipping a reader trades that reader's
  completeness for the erasure. Only someone who knows what the reader is for can make
  that trade, and a flag would give one decision two owners.
- **A deadline measured from the reader's lag.** The real question is how long a
  deletion may take, and that clock starts when the conversation is marked.
