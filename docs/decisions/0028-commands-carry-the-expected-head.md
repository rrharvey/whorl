# 0028. Commands carry the head they expect

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`surviving-a-crash.md`.

## Context

The head is the message where a conversation's current branch ends. Two tabs, a person
taking over from the agent, or a run that resumes while the user rewinds can all try to
move it at once. Without a rule, the winner is whatever the code happens to do.

## Decision

Every command that moves the head or adds a message carries `expectedHeadNodeId`. The
conversation writer compares it with the real head and applies the command only if they
match. Otherwise it rejects the command and returns the real head. The field is required
on every such command, including sending a message.

## Consequences

- A client that is behind learns at once and refreshes. It never adds a message to a
  branch the user just left.
- A dead tab cannot block anything, because nothing is locked.
- The comparison is atomic without extra work, because each conversation has one writer.
- A rejected command leaves no event. A rejected run write fails the run, and the log
  records `run.failed` with `stale-head`.

## Options rejected

- **Locks.** A tab that dies while holding one blocks the conversation.
- **An event for each rejected command.** No reader needed one yet, and adding an event
  type is permanent.
- **Making the field optional at first.** Making a field required later breaks every
  client that already sends the command.
