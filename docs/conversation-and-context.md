# Conversation state and context assembly

This covers how a conversation is stored, and everything between the stored tree and the
payload sent to the provider.

**The central insight: the history the model sees, the history the user sees, and the record
of what happened are three different things.** One table trying to serve all three is where
this usually goes wrong.

## Storing a conversation

**Persist an internal message shape, and render to provider wire format at request time.**
Persisting one vendor's format locks the conversation to that vendor and blocks switching
models mid-thread.

**One deliberate dent: provider-bound reasoning.** Some providers require an assistant turn's
signed reasoning blocks to be sent back verbatim when the conversation continues, most
critically across tool use. That makes reasoning conversation state, not telemetry.

So the canonical form gains one opaque, provider-keyed slot on assistant message nodes, stored
verbatim as a blob-ref'd `ContentPart` tagged `internal`. The block cannot be rebuilt from
accumulated deltas, because the signature would be missing and `redacted_thinking` content is
encrypted and never visible. The stored artifact is the provider's own, taken as-is.

Renderers for a different provider omit the slot, so model-switching mid-thread still works.
What you cannot do is resume a suspended turn on a different model, which was always true.

A host may drop the human-readable observability copy after a turn completes, and doing so
downgrades `contextIntegrity` for those steps. Whether reasoning is state or telemetry is
provider-specific, so the framework stores it as state and lets lighter providers leave the
slot empty.

**The tree is append-only, not a mutable array.** Edits, regenerations, retries, and forking
into a sub-agent are all the same operation: a new branch plus a moved current-path pointer.
One choice buys four features, and nothing is destroyed, so the audit story survives.

**Interrupted output becomes a tree node**, marked `interrupted`. The partial output often has
to be in context on the next turn, because "continue where you stopped" is a normal user move,
and content that lives only on an event cannot be assembled. The node is excluded from
provider rendering by default and includable by declared assembly policy.

**Large results are stored by reference.** Files, images, and big tool outputs, so message
records stay small enough to query.

**The tenant partition key belongs in the schema from day one**, including scoped blob
addressing — a blob address lives in its conversation's namespace, which lives in its
tenant's. Encrypting content is optional host policy. The schema decision is the scoping,
not the cipher.

### Compaction produces a derived artifact

Summarization and truncation are context-assembly concerns, not storage concerns. A summary is
a new node referencing what it replaced, and the originals remain. Storage is never lossy on
the model's behalf.

**The compaction record is a list of ranged substitutions, not a single node.** A single
`compactionNodeId` can represent one summary standing in for one prefix. A long coding session
is compacted repeatedly, partially, and hierarchically. So `context.compacted` and the recipe
carry `substitutions[]` as ordered, non-overlapping ranges.

**Summarization is a model call and runs as one.** It is nondeterministic, costs tokens, and
can fail. A summary is produced by a sub-run: `run.started` with `parentRunId`, normal
`model.*` events, usage metered like any other spend, failures evented rather than swallowed.
The summary node pins the producing run's ID. Nothing about compaction is unaudited spend.

## The rule everything else follows

> Anything that can change the bytes sent to the model is either recorded as an operation in
> the log, or is a pure function of recorded operations plus a versioned policy identifier.

This is what makes forking correct, makes replacement correct, and makes audit reconstruction
possible.

Nondeterminism is not banned. It is relocated to the act of proposing an operation, where it
gets captured. Once an operation is recorded, everything downstream of it is pure.

Purity includes entropy, so assembly reads no randomness. A declared policy that samples takes
its seed from `rngSeed`, recorded in the recipe. Any other source of randomness breaks
`renderedHash` reconstruction invisibly, which is the worst kind of break.

## Two kinds of content

Both end up in the model's context. They behave differently and must not share a mechanism.

|            | Message tree                                                     | Slots                                                                       |
| ---------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------- |
| What it is | The transcript — user turns, model turns, tool calls and results | Things currently in effect — a selected item, open files, an active persona |
| Lifecycle  | Append-only, never edited                                        | Added and removed freely                                                    |
| Ordering   | Positional, meaningful                                           | Declared per slot                                                           |

A **slot** is a named piece of state that is in effect right now and gets rendered into the
prompt.

Compaction stays a message-tree concern. It is not unified with slot operations. Unifying them
would let slot-style removal reach into the transcript, which is what the append-only tree
exists to prevent.

## State is a fold, not a table

```
state(node) = reduce(operations along path(root → node))
```

A **fold** replays operations in order, applying each to a running value. The framework owns
the operations, the ordering, the path, and the fold.

This is the whole fork story. An operation recorded at `n4` is not on the ancestor path of a
branch taken at `n3`, so it never enters the fold. Nothing is undone, because nothing was ever
applied on that branch. A side table keyed by conversation ID survives the fork and leaks
state onto a path the user never took.

Removal is an operation, never a deletion. Deleting the record of an addition would break the
branch where the item was legitimately present.

**The fold takes a viewpoint, not just a node.** The real signature is
`state(node, viewpoint)`, where the path is filtered by which scopes are alive from where the
caller stands. A run-scoped operation physically remains on the path after its run ends, so
applied naively, expired run state leaks into the next run.

**Snapshots are a cache, not a requirement.** Fold cost grows with operations on the path, not
messages, and most nodes carry no operations at all. Four properties have to hold from day one
so the cache is addable without a contract change: reducers pure, nodes immutable, state
serializable, `reducerVersion` recorded. Because nodes are immutable, a snapshot at a node is
valid forever and is shared by every branch descending from it.

## Assembly policy

Something has to turn the tree path and the folded slot state into the provider payload:
which messages to include, how transcript and slots interleave, ordering, token budgeting,
templating. That component is context-management strategy, and "full developer control over
context" is a requirement.

Both obvious answers fail. Framework-owned-with-knobs means developers do not have control,
and every serious host ends up living in the raw transform hook. Host-owned-as-arbitrary-code
makes purity an honor system.

**So assembly policy is host-authored, under the resolver discipline.** A policy is a pure
function of the tree path, the folded slot state at the viewpoint, and its own versioned,
declared configuration. Its clock is `assembledAt` and nothing else. Its entropy is `rngSeed`
and nothing else. No network, no environment, no config reads outside the declared set.

It is verified the way resolvers are, through `renderedHash` at reconstruction plus the
schedule below. A policy that genuinely cannot promise this declares itself
non-reconstructible and downgrades `contextIntegrity` to `snapshot-only`.

That makes the assembly pipeline a harness that runs host policy — fold, hand over inputs,
verify output — rather than a policy with configuration points.

**A host that writes no code still works.** The framework ships a default assembly policy:
chronological transcript, a slot block at a configured position, and budget truncation under a
declared estimator with every drop recorded in `deviations[]`. Default policy plus no slots
plus the reference driver is a complete, reconstructible host. What it does exactly — down to
which of the three unpaired-tool-call responses it picks — is
[`default-assembly-policy.md`](./default-assembly-policy.md), and `whorl/default@1` in
`packages/run` implements that document.

The levels are meant to be climbed one at a time: nothing, then slot declarations, then
resolvers, then a custom assembly policy, then the raw hook. Each rung pays only its own
complexity.

**Control over the payload is not the top rung's privilege.** A host should be able to change
nearly anything about what reaches the model, and the ladder exists so that doing so costs
effort in proportion to how far it departs from the default — not so that the lower rungs come
with the framework's taste baked in and no way out short of writing a policy.

So where a layout decision could reasonably go either way and the framework has no strong
reason to prefer one, the default policy takes a configuration field rather than a position,
records it in the recipe, and says plainly what the non-default choice costs. `slotBlockPosition`
in [`default-assembly-policy.md`](./default-assembly-policy.md) is the first one settled that
way: the block renders after the transcript by default because that is what caches well, and a
host that wants state in front of the transcript may have it and may see the bill.

## The proposal phase

Nondeterminism has to happen somewhere. The motivating case is retrieval: a RAG host queries a
changing index each turn based on the latest user message, which is inherently impure.

**So there is a pre-assembly hook, first-class and explicitly impure.** It runs before assembly
each turn. It may read the network, the clock, live indexes, whatever it needs. It may
influence context only by emitting recorded operations onto the path before assembly reads it:
slot operations with pins and hashes, message appends, nothing else. It receives no handle on
the payload.

Retrieval becomes: query in the hook, pin what was retrieved, emit the additions. The messy
part is captured as operations, assembly stays pure, and RAG reconstructs.

Hook emissions go through the single existing operation path, so the hook is a caller of that
path rather than a second mechanism.

A hook error fails the step visibly by default. A hook may declare itself best-effort, in
which case a skipped execution is recorded in `deviations[]`. A silent skip would be
unexplainable context divergence.

**A mutation is invisible to assembly until re-pinned.** The coding-agent version of the same
problem is an open-files slot whose members the agent's own tools mutate continuously.

Tool-driven edits use the augmenting-tool pattern: the result plus a slot operation carrying
the new pin. Watcher-driven external changes emit `system`-initiated slot operations. And
resolvers read the pinned blob, never live disk. Under this rule staleness is a visible,
recorded state rather than silent drift.

## The operation set

Closed and domain-neutral. Hosts extend the value space, never the type space. Otherwise the
union stops being closed, must-ignore becomes meaningless, and no generic consumer can work
against an unfamiliar stream.

| Shape    | Operations                                 | Semantics                      |
| -------- | ------------------------------------------ | ------------------------------ |
| register | `state.set`, `state.clear`                 | last write on the path wins    |
| set      | `state.add`, `state.remove`, `state.clear` | membership, idempotent         |
| sequence | `state.insert`, `state.remove_at`          | ordered, positional — deferred |

`state.clear` empties a slot of either shape. It names no keys, so "dismiss everything" is
one blind write instead of a fold-enumerate-remove round trip — which would be the same
read-modify-write pattern the keyed operations exist to avoid.

Register and set ship first. Adding the sequence shape later is non-breaking under
must-ignore, and declared slot ordering covers the common need that was generating pressure
for it.

Domain gestures map onto this. Selecting an item is `state.add` on a set slot. A user
preference is `state.set` on a register. The framework never learns what the item is.

## Slot declarations

All domain specificity lives in host-supplied declarations, not host-supplied code:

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

Because the framework understands shape without understanding meaning, budget enforcement,
eviction, permission checks, tombstone rendering, replay inspection, and uniform audit records
all work for slots the framework has never heard of.

**Ordering is declared, not smuggled.** Position in a prompt matters, for recency-first file
lists and relevance-ranked retrieval. Resolvers cannot carry it, because each sees one member.
Without the `order` field, the first coding-agent host would have smuggled ordering into
resolver output or the transform hook, invisible to reconstruction. The field is a declared,
versioned ordering policy applied by the framework, and its version lands in the recipe.

Of the three, only `insertion` is applied today; the other two are declared, carried, and
refused at assembly rather than silently mis-sorted. `rank` also has a gap this syntax hides:
it names a member field, and a member has no field to name — it is a ref and a version, or a
piece of content whose fields are its media type, size, hash and tags. Where a host writes a
rank down is undecided, and deciding it means a new field on a permanent event.

**A budget bounds what renders, not what is stored.** `maxMembers` decides how many of a set
slot's members reach the prompt, and `evict: oldest` — the only ordering there is — keeps the
newest that many. Every accepted operation still lives on the log and every step still folds
all of them, so a slot that grows without bound costs a growing fold forever; the budget only
stops it costing a growing prompt. An evicted member is not a removed one: it comes back the
moment something newer leaves, so `onRemoved` has nothing to say about it. A least-recently-used
ordering is the obvious second one, and it needs the same missing fact `recency` needs —
nothing records when a member was last written.

**Reducers belong to the framework, not the host.** If hosts supply reducer functions, purity
is an honor system and the reconstruction guarantee dies the first time someone reads a clock
inside one. With a closed shape set, the framework owns the reducers and purity is true by
ownership. Custom reducers stay available as an escape hatch: declared, versioned, and
downgrading `contextIntegrity`.

### The resolver contract

A **resolver** is host code that turns a slot member's reference into the text the model sees.

Resolvers are one of two host-supplied components inside assembly, the other being assembly
policy. They cannot be taken away as reducers were, because turning a `ref<ticket>` into
ticket text is domain knowledge. So they carry by contract the discipline reducers get by
ownership.

A resolver reads only its pinned, hashed input. No clock, no network, no config, no live
filesystem. A source without stable versions is handled by the pinning rule: snapshot to the
blob store at write time and pin that.

Its output is deterministic per version. Output changes require a version bump, and
reconstruction runs the recorded version. A resolver that must call a live service declares
itself non-reconstructible and downgrades `contextIntegrity`.

**Slot members carry an immutable version ID plus a hash of the rendered form.** Referencing a
logical entity is not enough. If the upstream item changes, reconstruction silently produces
different text, and drift becomes indistinguishable from a bug.

### When resolver output is verified

Verify against the pinned hash at four moments: at pin time, because that is where a bad pin
is born; at every resolver version change; on every assembly that runs on an error path; and
on a sampled fraction of routine assemblies.

Verifying on every assembly does not work. A resolver's output is fully determined by
`(resolverId, version, inputHash)`, so implementers will cache it. A 50-member open-files slot
cannot afford one resolver execution per member in front of every model call. A cached
resolver never runs, so it is never verified.

Between verifications a rendered-output cache keyed by that triple is legal and expected, with
one clause: only a verifying execution may write an entry. The cache can then never hand back
an output nobody checked.

The tripwire is statistical rather than universal. Stated plainly so nobody believes
otherwise.

## Scoping

Every operation declares a scope at write time: `conversation`, `run`, or `local`. A sub-agent
folds its parent's conversation-scoped state at the fork point, writes freely to `local`, and
affects the parent only by emitting an operation onto the parent's path.

Without scoping, sub-agents either see nothing, which breaks delegation, or share a mutable
namespace with the parent, which breaks isolation and forking. Backfilling a scope onto
existing operations later is guesswork.

## Who may initiate

Two independent axes: who initiated, and where it executes.

|                    | Initiator | Execution  | Run lifecycle            |
| ------------------ | --------- | ---------- | ------------------------ |
| Server-side tool   | model     | in-process | continues                |
| Client-side tool   | model     | remote     | suspends, resumes        |
| Direct user action | user      | remote     | idle, or arrives mid-run |

**There is no separate proposer extension point.** Every one of these, the proposal phase
included, emits recorded operations through one path. A plain tool emits one. An augmenting
tool emits two. A pre-assembly hook emits zero or more. One code path, one audit story, one
place where pinning and hashing happen.

**A client-fulfilled result carries identifiers only, never content.** The framework
dereferences, pins, and hashes server-side. Returning content would hand the client write
access to the prompt and break determinism. Where the model constructed the candidate set,
record the candidate IDs on `tool.call.requested` and reject any result outside it.

## Secrets never transit the model

Credentials are injected by tool implementations from host configuration at execution time.
They are never placed in model context, never produced by the model, and never carried in tool
arguments, so they never enter the event stream. A tool requiring a secret declares the
requirement, and the host satisfies it out of band.

This is a load-bearing security property. Everything the model sees lands in permanent events,
provider logs, and context reconstructions, so a framework that routes credentials through
prompts has already lost.

The doors this rule cannot close are contained by the `secret` drop-at-emit tag: a user pastes
a key into chat, a tool's job is minting a credential, retrieved content contains someone's
`.env`. Metadata and keyed hash persist, and the value is discarded before the event is
written.

For a tool whose job is minting a credential, delivery to its human is out of band and outside
the framework by design. The event stream records that minting happened, never the material.

## Timing

- **Run idle.** The operation appends at head and takes effect immediately.
- **Run in flight.** The context for the current turn has already been sent and cannot be
  recalled. The operation is recorded with its true arrival timestamp and applied at the next
  turn boundary.

Recorded-when and applied-where are separate fields. That keeps the audit trail honest about
arrival time, keeps the fold deterministic, and lets the UI reflect the change immediately
without lying.

**Pending operations do not survive a fork.** A mid-flight operation awaits a turn boundary
that is a node not yet created. If the user forks from an earlier node first, the pending
operation stays recorded but never enters the new branch's fold. Carrying it over would
detach operations from paths and reintroduce the side-table leak the fold exists to prevent.
The UI should surface that the change did not carry over, since the user likely assumes it
did.

## Budget accounting

**Per-block budget counts are cached at write time, keyed by the estimator that produced
them.** Budgeting and eviction otherwise re-measure the whole path on every step, at a cost
that grows with the conversation. So a block is measured once, where its bytes are first
written, off the assembly path.

**The thing doing the measuring is an estimator, and a tokenizer is only one way to build
one.** Nothing here tokenizes in order to send; the provider does that. Measuring exists to
decide what to cut before the call, since `usage` comes back after the decision was needed.

A host has three ways to answer "how big is this". Two count tokens: a local tokenizer
library, or a heuristic like characters divided by four. The third does not count tokens at
all, and budgets by message count or slot member count. All three are estimators, which is why
the recipe field is `budgetEstimatorVersion`.

**The key is the load-bearing half of the cache.** A count is valid only under the estimator
that produced it, and this design supports switching models mid-thread. An unkeyed cache hands
the new model's budget the old model's numbers on the first assembly after a switch. The
budget then misjudges the payload, and nothing about the failure looks like a bug.

So the cache key is `(content hash, budgetEstimatorVersion)`, one entry per pair. A thread
alternating between two models keeps both counts. Where the estimator wraps a tokenizer, its
version names the tokenizer rather than the model, so adapters for models sharing a tokenizer
report the same string.

Cheap estimators may skip the cache. Character count and message count are pure functions of
bytes the store already has, so their version never changes and re-measuring costs nothing.
The cache exists for a local tokenizer paying real CPU per block on every step.

Keying on content rather than node ID keeps entries from going stale. Nodes are immutable,
blobs are content-addressed, and slot members are pinned, so a block's bytes never change
under its key. The one way this breaks is an estimator changing behavior without changing its
version, which is the resolver rule again.

Write time means wherever the bytes are already in hand and already being hashed. For
transcript content that is `message.appended`. For slot members it is the rendered-output
cache, whose entries now carry a count per estimator. A block is measured at write under the
conversation's current estimator and under any other lazily, so a model switch pays one pass
over the path and then runs warm.

The cache's integrity clause applies here too. An entry is written only by a real execution of
the named estimator version. A provider's reported usage never becomes an entry, because it
counts the whole request including provider-side scaffolding.

**Summed counts are approximate twice over.** A heuristic estimator is approximate to begin
with. A tokenizer is too at this granularity, because it merges across block boundaries, so
summed per-block counts are not the count of the concatenation.

Use the sum for the eviction search, which is the part costing one measurement per block per
step. Then measure the assembled payload once against the hard limit.

**The estimator version is an explainability input, not a reconstruction input.** Evictions
are recorded in `deviations[]`, so reconstruction replays the decision rather than re-deciding
it and never runs the estimator again. Nobody has to keep an old tokenizer library runnable.

**The cache is not state.** It is derived, droppable, and rebuildable from content the store
already holds. Losing it costs a re-measure and never correctness, so it stays out of the fold
and out of the tree.

## Rendering

Slot content is materialized by resolvers at assembly time and never written into a transcript
node. So content can be evicted, re-rendered at different verbosity, or dropped when no longer
relevant, and changing how an item renders is a resolver change rather than a data migration.

Re-rendering at different verbosity is a resolver version or a declared mode recorded in the
recipe, never ad-hoc variation. Otherwise the verification schedule would be unpassable.

**Tombstones.** A transcript node recording a selection is permanent, and the slot content is
not. After a removal the model would otherwise see history referencing an item absent from its
context, and will either hallucinate it or ask a confused question. So render a brief marker
at the position. Whether is host policy, declared as `onRemoved`. How loudly is not: the
wording is framework-fixed, for the reason the `secret` tombstone's is — text a host writes is
text `renderedHash` covers but no version names.

This is not built. A tombstone has no content, and `context.assembled`'s `slots` field records
a member as a pinned `ref` or an inline `value`, both of which do; the field cannot hold one
without a version bump, and a payload carrying a marker the record cannot express is a payload
nothing can rebuild. Two smaller gaps sit behind it — the fold deletes a removed member
outright, so there is no position left to mark, and one `state.clear` would leave a marker per
member forever. `implementation-plan.md` carries all three.

**Unpaired tool calls are the renderer's problem, not the store's.** The store has to be able
to hold a tool call with no result. A suspended client-side tool, a `tool.call.expired`, and a
run interrupted mid-stream all produce exactly that shape. A pairing constraint at the storage
layer would make the honest record illegal.

Providers reject a dangling `tool_use`, so the rule belongs at the renderer. Assembly never
hands the provider a path containing an unmatched tool call. Three responses are legal, each
declared by the assembly policy and versioned with it: synthesize a paired error result, drop
the call along with anything referencing it, or refuse to render and fail the step.

A drop or a synthesis is recorded in `deviations[]` like every other assembler decision, so
reconstruction replays it. This needs no new recipe field, because the choice is declared
configuration of the assembly policy.

Which response is right depends on what the model should believe. An expired or failed call
wants `synthesize`, because the model asked and the world answered badly. A call whose
arguments never finished streaming wants `drop`, since there is nothing honest to report about
a request that was never fully made. `refuse` is for hosts that would rather fail loudly than
send an altered path.

**Placement policy is a recipe field.** Removing content from the middle of the rendered array
invalidates the provider's cached prefix from that point on. Leaving it in place marked
superseded keeps the cache warm, keeps token cost high, and relies on the model respecting the
marker.

For long coding sessions, prefix-cache economics are most of the cost model, and either choice
changes the rendered bytes. An ad-hoc knob would make `renderedHash` reconstruction undefined.

So `placementPolicy` is `substitute` or `supersede`, declared per host, overridable per
conversation, recorded in the recipe and hash-covered. The default is `substitute`, for honest
context and lower tokens. `supersede` is available where cache economics dominate.

## Integrity degradation

`contextIntegrity` on `context.assembled` is either `reconstructible` or `snapshot-only`. The
flag describes write time, and a later redaction can remove pinned inputs, so
reconstruction tooling distinguishes "mismatch" from "inputs unavailable".

A raw transform hook, a custom reducer, a non-reconstructible resolver, or a
non-reconstructible assembly policy sets `snapshot-only`, and the fully rendered payload is
captured as a blob reference rather than reconstructed on demand.

The escape hatch ships, because refusing it means hosts fork or wrap the framework. Its cost
is explicit and filterable rather than silently poisoning reconstruction for every run.

The three biggest legitimate reasons to reach for the raw hook are now gone: assembly policy
is authorable under contract, retrieval is housed in the proposal phase, and slot ordering is
declared. The hatch remains for genuinely irreducible cases. If telemetry shows it is still
the default road for sophisticated hosts, that is a framework bug to investigate.

## Replay when a version has changed

A reducer, a resolver, or an assembly policy can be edited after a run is recorded. Replaying
that run then has two possible right answers, and they are opposites.

**The caller says which one it wants. There is no default.** Reconstruction is asking "what did
this run actually send", so a changed version means the answer is the captured snapshot, and a
run with no snapshot is an error rather than a guess. Counterfactual replay is asking "what
would the current code do", so a changed version is the entire point and running it is correct.
A single default would be wrong for one of these every time, and the one it was wrong for would
have no way to say so.

**Counterfactual replay records the change rather than hiding it.** A run replayed against an
edited reducer is not a clean comparison against the original, and a score computed from it
means something different. The version is already on `context.assembled`, so the replay has
both numbers and can say which fields moved.

**This only ever bites historical replay.** Verifying at pin time and on a sample catches a
resolver whose output drifts while the version stayed the same, which is the other half of the
problem and the half that would otherwise go unnoticed.

## Still to decide

**The sampling rate for resolver verification.** Host-tunable, but the default is unset. The
posture matches diagnostics — verify everything until a host says otherwise — but the cost here
falls on latency rather than storage, so it wants a measurement the diagnostics answer did not.

**Whether the sequence shape ships.** `state.insert` and `state.remove_at` are deferred until
something needs them. Declared slot ordering removed most of the pressure, and the trigger is a
host that needs a member placed at a position rather than sorted into one.
