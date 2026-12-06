# The conversation

<!-- covers: packages/conversation/src/** packages/slots/src/** packages/run/src/state-reader.ts packages/run/src/state-writer.ts -->

A Whorl conversation is a tree of messages, and nothing in it is ever edited or removed.
Editing a message, regenerating an answer, retrying a failed turn and starting a
sub-agent all work the same way: Whorl adds a new branch and moves the pointer to the
current path. One mechanism gives four features and destroys nothing.

Whorl stores messages in its own shape and turns them into a provider's format only when
it builds a request, so a [conversation](./glossary.md#conversation) can switch models part way.

Beside the messages sit [slots](./glossary.md#slot): named pieces of state that are true right now, such as the
files open in a coding agent or a selected item. Messages are only ever added. Slot
members come and go. The two use separate mechanisms, so removing a slot member can never
reach into the message history.

Whorl never stores slot state as a table. It computes it by replaying the recorded slot
writes along the [path](./glossary.md#path) from the first message to the current one. A write recorded on
one [branch](./glossary.md#branch) is not on another branch's path, so forking needs no cleanup.

This page covers the tree and slot state.
[`context-assembly.md`](./context-assembly.md) covers what is sent to the model.

## Storing messages

- **Whorl keeps its own message shape.** The [renderer](./glossary.md#renderer) turns it into a provider's format
  for each request. [Record 0029](./decisions/0029-messages-are-stored-in-whorls-own-shape.md)
  covers the alternative.
- **Reasoning a provider must get back goes on the [node](./glossary.md#node).** Some providers require their
  signed reasoning blocks to be sent back word for word, especially across tool calls.
  An assistant node keeps that block in its own `reasoning` field, apart from `parts`,
  tagged `internal`. The default policy leaves it out of requests to other providers.
- **A response the user stopped becomes a node marked `interrupted`**, because "continue
  where you stopped" needs it in the tree. The default policy leaves it out of requests
  unless the [host](./glossary.md#host) sets `includeInterrupted`.
- **Large content is stored by reference** in the [blob](./glossary.md#blob) store
  ([`content-parts.md`](./content-parts.md)), so message records stay small.
- **Every record is scoped to a tenant**, including blob addresses. A [tenant](./glossary.md#tenant) is one of the
  host's customers, kept apart from the others.

## Summaries

A summary is a new assistant node, and the messages it covers stay in the tree.
`context.compacted` records which ranges the summary replaces, as a list, because a long
conversation gets summarized repeatedly and in layers. The summary runs as a child run,
with its own `run.started`, model [events](./glossary.md#event) and usage, so its cost is metered like any other
run.

## Slot state is computed from the log

```
state(node) = replay(slot writes along the path from the first message to node)
```

Whorl owns the operations, the order, the path and the replay. Removing a member is an
operation too, never a deletion of the earlier write, because that write is still true on
the branches where the member was present.
[Record 0030](./decisions/0030-slot-state-is-replayed-along-the-path.md) explains why.

- **Conversation-scoped writes** go on the conversation's stream and are replayed along
  the path.
- **Run-scoped and local writes** go on the [run](./glossary.md#run)'s own stream. A [step](./glossary.md#step) reads only its own
  run's stream, so a run's state never reaches the next run.
- **There is no snapshot cache.** Each step reads the conversation's stream and replays.
  The replay functions are pure and nodes never change, so a cache could be added later
  without changing any contract.

## Operations

The operations are fixed. Hosts choose the values, never new operation types, so any
reader can read any stream.

| Shape    | Operations                                 | What wins                       |
| -------- | ------------------------------------------ | ------------------------------- |
| register | `state.set`, `state.clear`                 | The last write on the path      |
| set      | `state.add`, `state.remove`, `state.clear` | Membership, safe to apply twice |

Selecting an item is `state.add` on a set slot. A user preference is `state.set` on a
register. `state.clear` empties a slot without naming keys, so "dismiss everything" is
one write.

The reducer, the code that applies each operation, belongs to Whorl. There is one,
`whorl/reducer@1`, and a host cannot replace it, so replay stays pure.

## Slot declarations

A host declares each slot. The declaration carries everything specific to the host's
domain:

```
slot "<name>" {
  shape:     register | set
  member:    ref<...> | value<...>
  resolver:  <resolver id>
  order:     insertion | recency | rank(<member field>)
  scope:     conversation | run | local
  addBy:     [model, user, system]
  removeBy:  [user]
  budget:    { maxMembers, evict }
  trust:     external | host
  position:  before | after
  onRemoved: tombstone | silent
}
```

Whorl understands the shape without the meaning, so budgets, permission checks, replay
and audit work for any slot.

- **`order` sets the order members appear in.** Only `insertion` is built. `recency` and
  `rank` parse, and assembly refuses them so nothing is silently mis-sorted
  ([#62](https://github.com/rrharvey/whorl/issues/62)).
- **`budget` limits what is shown, never what is stored.** `maxMembers` decides how many
  of a set slot's members reach the request, newest first. Every write still stays in the
  log and is replayed on every step.
- **`onRemoved` is not read.** Assembly renders no marker where a member was
  ([#61](https://github.com/rrharvey/whorl/issues/61)).
- **`trust` and `position`** are covered in
  [`slot-content-trust.md`](./slot-content-trust.md) and
  [`default-assembly-policy.md`](./default-assembly-policy.md).

## Scope

A slot's declaration fixes its [scope](./glossary.md#scope), and Whorl refuses a write that names another. Pick
by how long the state stays true:

- `conversation`: until something changes it. Use it for things like a user's settings.
  A member stays on every later turn of the branch.
- `run`: one [turn](./glossary.md#turn). Members are dropped when the run ends. Use it for anything that goes
  stale. A [hook](./glossary.md#hook) that fills the slot on each turn's first step shows a fresh copy every
  turn.
- `local`: a sub-agent's own working state, which its parent never sees. Whorl stores and
  replays it the same way as `run`.

## Who may write

| Writer             | Initiator | Where it runs | The run   |
| ------------------ | --------- | ------------- | --------- |
| Server-side tool   | model     | in the host   | continues |
| Client-side tool   | model     | in the client | pauses    |
| Direct user action | user      | in the client | is idle   |
| Proposal hook      | system    | in the host   | continues |

Every [writer](./glossary.md#writer) goes through one path, so pinning, hashing and audit happen in one place.

- **A server-side tool writes slots by returning `slots` on its result.** The run marks
  each write `model`, so a tool cannot claim to be the host. It writes them after the
  result message, so a fork that drops the result drops the writes too.
- **A result fulfilled by the client cannot write slots.** A client that could write slots
  could write the prompt.

## When a write lands

- **No run in progress.** `appendSlotOperation` attaches the write at the [head](./glossary.md#head), and the
  next turn sees it.
- **A hook's write** lands before assembly, so the same step sees it.
- **A tool's write** lands after its result message, so the next step sees it.

## Archiving a conversation

Archive puts a conversation out of sight without losing anything. Use it for a
conversation you are done with but may want to read again.

- **`ConversationWriter.archive` writes `conversation.archived`, and `unarchive` writes
  `conversation.unarchived`.** The fold sets the tree's `archived` from whichever came
  last, so either can be undone any time.
- **Archive changes only listing.** An archived conversation still takes messages and
  runs, and its messages still reach the model. A listing such as the dev tools'
  conversation list leaves it out unless asked.
- **Asking for the state a conversation is already in writes nothing.** `archive` answers
  `already-archived` and `unarchive` answers `not-archived`.
- **A deleted conversation refuses both**, because deletion freezes it
  ([`deleting-a-conversation.md`](./deleting-a-conversation.md)).
- **The writer never unarchives on its own.** Whether a new message brings a
  conversation back is the host's choice. The dev tools do, the way a mail app does.

[Record 0050](./decisions/0050-archive-is-an-event-and-changes-only-listing.md) explains
why archive is an event and how it differs from delete.

## Open issues

- Sequence shape ([#26](https://github.com/rrharvey/whorl/issues/26))
- Where a member's rank is written ([#62](https://github.com/rrharvey/whorl/issues/62))
