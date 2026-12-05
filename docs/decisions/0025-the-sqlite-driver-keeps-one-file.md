# 0025. The SQLite driver keeps every conversation in one file

**Status:** accepted. Recorded on 2026-12-05 from the design notes in `storage.md`.

## Context

The reference driver could keep each conversation in its own SQLite file or keep all of
them in one. Metrics and eval scoring both read across conversations.

## Decision

`SqliteDriver` stores every stream in one database file, keyed by stream and `seq`. Each
run keeps its own stream, `seq` numbers and epoch. Only the disk sync is shared.

## Consequences

- Reads across conversations are plain SQL.
- SQLite allows one writer per file, so commits wait for each other. Ten sub-agents
  committing at once cost about ten milliseconds, inside steps that already wait seconds
  for a model.
- One corrupt file loses every conversation.
- Deleting a conversation is a `DELETE` over its rows. No file is removed.
- These costs fit a driver meant for development, tests and one user. A host that needs
  something else writes another driver.

## Options rejected

- **One file per conversation.** Metrics and evals would have to attach every file, or
  keep a separate store of totals. It also bought no real independence: `node:sqlite` is
  synchronous, so Node's single thread waits on each sync whichever file it targets.
