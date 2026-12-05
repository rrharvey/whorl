# 0035. Events have two scopes, and no stand-in session run

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`events-reference.md`.

## Context

Some facts happen while no run is running. A user edits a message while the agent is
idle. A setting changes between turns. These facts are permanent, and they need a stream
to be written on.

## Decision

Every event has one of two scopes. A run-scoped event carries a `runId` and counts its
`seq` on the run's own stream. A conversation-scoped event has no `runId` and counts its
`seq` on the conversation's stream. The spec fixes which scopes each event type may use.
The code that writes the event does not choose.

## Consequences

- A fact with no run has an honest home, and run listings show only real runs.
- A reader tells the scopes apart by whether `runId` is present. Changing that rule
  would make every reader misread old records, so it needs an `ev` bump.
- Nothing orders events across streams. Readers rely on `causedBy` for cause and on
  each stream's own gapless `seq`.

## Options rejected

- **Wrap idle-time facts in a stand-in "session run".** It would need fake start and end
  events, it would add noise to every run listing, and nobody could say when such a run
  ends.
- **Let the writer pick the scope.** Two writers would put the same fact on different
  streams, and a reader could not know where to look.
