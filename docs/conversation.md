# The conversation

A whorl conversation is a tree of messages, never a flat list, and the tree is append-only:
nothing in it is ever edited or removed. Editing a message, regenerating an answer, retrying
a failed turn, and forking off a sub-agent are all the same operation, a new branch plus a
moved current-path pointer, so one mechanism buys four features and destroys nothing.

The tree stores messages in whorl's own shape and renders them into a provider's wire
format only at request time, so a conversation is never locked to the vendor that started
it. Beside the transcript sits a second kind of content: slots, named pieces of state
that are in effect right now, like the open files in a coding agent or a selected item.
Messages append forever. Slot members come and go freely. The two must not share a
mechanism, because slot-style removal reaching into the transcript is exactly what the
append-only tree exists to prevent.

Slot state is never stored as a table. It is computed by replaying the recorded slot
operations along the path from the root to wherever you are standing, the same way every
other view in whorl is computed from the log. That is the whole forking story: an
operation recorded on one branch never enters another branch's replay, so nothing needs
undoing, because nothing was ever applied there.

This page covers the tree and slot state. What gets sent to the model is the next page,
[`context-assembly.md`](./context-assembly.md).

## Storing messages

**Whorl persists its own message shape and renders to the provider's format at request
time.** Persisting one vendor's format would lock the conversation to that vendor and
block switching models mid-thread.

**One deliberate dent: provider-bound reasoning.** Some providers require an assistant
turn's signed reasoning blocks to be sent back word for word when the conversation
continues, most critically across tool use. For those providers, reasoning is
conversation state, so assistant nodes carry one provider-labeled part holding the
provider's own block, stored untouched as a blob reference and tagged `internal`. It
cannot be rebuilt from streamed deltas, because the signature would be missing. Renderers
for a different provider omit the part, so switching models mid-thread still works. What
you cannot do is resume a suspended turn on a different model, which was always true.

**Interrupted output becomes a tree node**, marked `interrupted`, because "continue where
you stopped" is a normal user move and content that lives only on an event cannot be
assembled into a prompt. The node is excluded from what the provider sees by default, and
an assembly policy can include it.

**Large content is stored by reference.** Files, images, and big tool outputs live in the
blob store ([`content-parts.md`](./content-parts.md)), so message records stay small
enough to query.

**The tenant is in the schema from day one**, including blob addressing: a blob address
lives inside its conversation, which lives inside its tenant. Encrypting content is
optional host policy. The schema decision is the scoping, never the cipher.

## Summaries are derived, and they cost real money

Summarizing old history is a context-assembly concern, never a storage one. A summary is
a new node referencing the range it replaced, and the originals remain, so storage is
never lossy on the model's behalf.

The record of it, `context.compacted`, carries a list of ranged substitutions instead of
a single node id, because a long session gets summarized repeatedly, partially, and in
layers, and one id could only describe one summary standing in for one prefix.

Summarization is a model call, so it runs as one: a sub-run with its own `run.started`,
normal `model.*` events, metered usage, and failures recorded instead of swallowed. The
summary node pins the producing run's id. Nothing about it is unaudited spend.

## State is computed by replay

```
state(node) = replay(operations along the path from root to node)
```

The framework owns the operations, the ordering, the path, and the replay. An operation
recorded on a branch you did not take is simply not on your path, so a fork needs no
cleanup. The alternative, a side table keyed by conversation id, survives the fork and
leaks state onto a path the user never took. For the same reason, removal is an
operation, never a deletion: deleting the record of an addition would break the branch
where the item was legitimately present.

**The replay takes a viewpoint as well as a node.** The real signature is
`state(node, viewpoint)`: the path is filtered by which scopes are still alive from where
the caller stands. A run-scoped operation physically stays on the path after its run
ends, so applying everything naively would leak an expired run's state into the next run.

**Snapshots are a cache, never a requirement.** Replay cost grows with operations on the
path, not with messages, and most nodes carry no operations at all. Four properties hold
from day one so a snapshot cache can be added without changing any contract: the
replay functions are pure, nodes are immutable, state is serializable, and
`reducerVersion` is recorded. Because nodes are immutable, a snapshot at a node is valid
forever and shared by every branch descending from it.

## The operation set

The operations are closed and domain-neutral. Hosts extend the value space, never the
type space. Otherwise no generic consumer could read an unfamiliar stream.

| Shape    | Operations                                 | Semantics                       |
| -------- | ------------------------------------------ | ------------------------------- |
| register | `state.set`, `state.clear`                 | last write on the path wins     |
| set      | `state.add`, `state.remove`, `state.clear` | membership; safe to apply twice |
| sequence | `state.insert`, `state.remove_at`          | ordered, positional, not built  |

Domain gestures map onto these. Selecting an item is `state.add` on a set slot. A user
preference is `state.set` on a register. The framework never learns what the item is.

`state.clear` empties a slot of either shape and names no keys, so "dismiss everything"
is one blind write instead of a read-the-members-then-remove-each round trip. Register
and set are built. Declared slot ordering (below) covers the common need that a sequence
would serve ([#26](https://github.com/rrharvey/whorl/issues/26)).

## Slot declarations

All domain specificity lives in host-supplied declarations, never host-supplied code:

```
slot "<name>" {
  shape:     register | set
  member:    ref<...> | value<...>
  resolver:  <resolver id>
  order:     insertion | recency | rank(<member field>)   // versioned; see below
  scope:     conversation | run | local
  addBy:     [model, user, system]
  removeBy:  [user]
  budget:    { maxMembers, evict }
  onRemoved: tombstone | silent
}
```

Because the framework understands shape without understanding meaning, budget
enforcement, eviction, permission checks, removal markers, replay inspection, and uniform
audit records all work for slots the framework has never heard of.

**Ordering is declared, never smuggled.** Position in a prompt matters: a file list wants
newest first, retrieved documents want relevance order. A resolver cannot carry the
ordering, because each resolver sees one member. Without the `order` field, the first
coding-agent host would have hidden its ordering inside resolver output, invisible to any
rebuild. The field is a declared, versioned ordering the framework applies, and its
version lands on the context record. Today only `insertion` actually runs. `recency` and
`rank` are declared, carried, and refused at assembly instead of silently mis-sorted.
`rank` names a member field, and a member has no field to name, because a member is a
reference and a version, or a piece of content whose only fields are its media type,
size, hash, and tags ([#62](https://github.com/rrharvey/whorl/issues/62)).

**A budget bounds what renders, never what is stored.** `maxMembers` decides how many of
a set slot's members reach the prompt, and `evict: oldest`, the only ordering there is,
keeps the newest that many. Every accepted operation still lives on the log and every
step still replays all of them, so a slot that grows without bound costs a growing replay
forever. The budget only stops it costing a growing prompt. An evicted member is not a
removed one: it comes back the moment something newer leaves, so `onRemoved` has nothing
to say about it.

**Reducers belong to the framework, never the host.** (A reducer is the code that applies
one operation to the running state.) If hosts supplied reducer functions, purity would be
an honor system, and the rebuild guarantee would die the first time someone read a clock
inside one. With a closed shape set, the framework owns the reducers and purity is true
by ownership. Custom reducers stay available as an escape hatch: declared, versioned, and
downgrading `contextIntegrity` ([`context-assembly.md`](./context-assembly.md)).

## Scoping

Every operation declares a scope at write time: `conversation`, `run`, or `local`. A
sub-agent replays its parent's conversation-scoped state at the fork point, writes freely
to `local`, and affects the parent only by emitting an operation onto the parent's path.
Without scoping, sub-agents either see nothing, which breaks delegation, or share mutable
state with the parent, which breaks isolation and forking. Backfilling a scope onto
existing operations later would be guesswork, which is why the field exists from day one.

**Choosing a scope.** A slot's declaration fixes its scope, and the framework refuses a
write that names a different one. Pick it by how long the state stays true:

- `conversation` is for state that holds until something changes it, such as a user's
  profile or settings. A member stays on every later turn of the branch.
- `run` is for state that is true only for one turn. Its members drop when the run ends.
  A hook that writes the slot on step 0 then shows its source as it stood when each turn
  began, and a stale value never reaches the next turn.
- `local` is for a sub-agent's own working state, which its parent never sees. Today the
  framework stores and replays it exactly like `run`, on the run's own stream.

A run-scope write stays on the conversation path after its run ends. The replay skips them
because it reads the path from a viewpoint, as
[the section on replay](#state-is-computed-by-replay) explains.

## Who may write, and through what

Two independent axes: who initiated an operation, and where it executes.

|                    | Initiator | Execution  | Run lifecycle            |
| ------------------ | --------- | ---------- | ------------------------ |
| Server-side tool   | model     | in-process | continues                |
| Client-side tool   | model     | remote     | suspends, resumes        |
| Direct user action | user      | remote     | idle, or arrives mid-run |

**There is no separate extension point for proposing state.** Every one of these,
including the pre-assembly hook in [`context-assembly.md`](./context-assembly.md), emits
recorded operations through one path. A plain tool emits one. A tool that also updates a
slot emits two. One code path, one audit story, one place where pinning and hashing
happen.

A server-side tool updates a slot by returning `slots` on its result. The run stamps
every such write `model`, on both the operation and the event, so a handler cannot claim
to be the host. It writes them after the result node, anchored there, so a fork that
drops the result also drops the write. A conversation-scope write names the call's
`tool.call.completed` event as its cause. A run-scope write carries the call's id.

**A client-fulfilled result carries identifiers only, never content.** The framework
looks the identifiers up, pins, and hashes server-side. Returning content would hand the
client write access to the prompt. Where the model constructed the candidate set, the
candidate ids are recorded on `tool.call.requested`, and any result outside the set is
rejected.

## When an operation lands

- **Run idle.** The operation appends at the head and takes effect immediately.
- **Run in flight.** The context for the current step has already been sent and cannot be
  recalled, so the operation is recorded with its true arrival time and applied at the
  next step boundary. Recorded-when and applied-where are separate fields, which keeps
  the audit trail honest about arrival, keeps the replay deterministic, and lets the UI
  show the change immediately without lying.

**A pending operation does not survive a fork.** A mid-flight operation waits for a step
boundary that is a node not yet created. If the user forks from an earlier node first,
the operation stays recorded but never enters the new branch's replay. Carrying it over
would detach operations from paths, which is the side-table leak the replay design
exists to prevent. The UI should say the change did not carry over, because the user
likely assumes it did.

## Open issues

- Sequence shape ([#26](https://github.com/rrharvey/whorl/issues/26))
- Where a member's rank is written ([#62](https://github.com/rrharvey/whorl/issues/62))
