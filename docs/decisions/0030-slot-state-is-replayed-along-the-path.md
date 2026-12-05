# 0030. Slot state is replayed along the path, with Whorl's own reducer

**Status:** accepted. Recorded on 2026-12-05 from the design notes in `conversation.md`.

## Context

Slots hold state the model sees, such as open files. A conversation can fork, and each
branch must see only the state that is true on it. The rebuild of a past request also
needs slot state to come out the same every time.

## Decision

Whorl records each slot change as an operation in the log. A slot's state at a node is
the replay of the operations on the path from the first message to that node. Removal is
an operation too. Whorl owns the reducer, the code that applies each operation, and a
host cannot replace it. The operation set is fixed: register and set shapes, with hosts
choosing the values.

## Consequences

- A fork needs no cleanup. An operation on one branch is not on another branch's path.
- Any reader can replay any slot, including slots it has never heard of.
- Replay is pure because Whorl wrote it, so rebuilds can trust it.
- Each step replays every operation on the path. A slot that grows without limit makes
  that replay grow too. A snapshot cache could fix it later without changing a contract.

## Options rejected

- **A side table keyed by conversation.** It survives a fork and leaks state onto a path
  the user never took.
- **Deleting the record of an addition to remove a member.** It breaks the branches where
  the member was present.
- **Host-supplied reducers.** Purity would depend on every host, and one reducer that
  read the clock would break rebuilds.
