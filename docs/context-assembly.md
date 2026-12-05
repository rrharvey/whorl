# Context assembly

Something has to turn the conversation tree and the current slot state into the exact
bytes the provider receives: which messages to include, where slot content goes, what to
cut when the budget is tight. In whorl that component is the assembly policy, and the
host owns it. The framework runs it inside a harness that enforces one rule:

> Anything that can change the bytes sent to the model is either recorded as an operation
> in the log, or is a pure function of recorded operations plus a versioned policy
> identifier.

Pure means: same recorded inputs, same output, touching nothing else. No network, no
environment, no wall clock, no randomness beyond a recorded seed. That rule is what makes
forking correct and makes it possible to rebuild any past request and check it against
its recorded hash ([`context-record.md`](./context-record.md)).

Messy, impure work is not banned. It is moved to a pre-assembly hook that runs first,
may read anything it likes, and influences the prompt only by emitting recorded
operations. Retrieval is the motivating case: query the live index in the hook, pin what
came back, and assembly stays pure.

A host that writes no code still works, because the framework ships a complete default
policy ([`default-assembly-policy.md`](./default-assembly-policy.md)). The levels climb
one at a time: nothing, then slot declarations, then resolvers, then a custom policy,
then a raw escape hatch, and each rung pays only its own complexity.

## The policy is host code, under contract

Both obvious designs fail. A framework-owned assembler with configuration knobs means
developers do not actually control their context, and every serious host ends up living
in a raw transform hook. Host-owned arbitrary code makes purity an honor system.

So the policy is host-authored under the same discipline as resolvers: a pure function of
the tree path, the slot state at the viewpoint, and its own versioned, declared
configuration. Its clock is `assembledAt` and nothing else. Its randomness is `rngSeed`
and nothing else, so a policy that samples records its seed and a rebuild makes the same
selection. It is verified through `renderedHash` at rebuild time plus the sampling
schedule below, and a policy that genuinely cannot promise this declares itself
non-reconstructible and downgrades `contextIntegrity` to `snapshot-only`.

Control is not the top rung's privilege. Where a layout decision could reasonably go
either way, the default policy takes a configuration field, records it, and states what
the non-default choice costs, instead of baking the framework's taste in with no way out
short of writing a whole policy. `slotBlockPosition` is the first field settled that way.

A step's settings may name a system prompt of their own
([`how-a-turn-runs.md`](./how-a-turn-runs.md)). The loop hands that prompt to the policy as
`config.systemPrompt` for that step. A policy therefore never reads step settings, and a
custom policy needs no change to honor a per-step prompt.

## The proposal phase

The pre-assembly hook runs before assembly each turn, and it is explicitly impure: it may
read the network, the clock, live indexes, whatever it needs. It may influence context
only by emitting recorded operations onto the path before assembly reads it, slot
operations with pins and hashes, or message appends, and nothing else. It receives no
handle on the payload.

Retrieval (fetching relevant documents into the prompt from a changing index) becomes:
query in the hook, pin what was retrieved, emit the additions. The messy part is captured
as operations, and retrieval-augmented prompts rebuild like everything else.

Hook emissions go through the single operation path from
[`conversation.md`](./conversation.md), so the hook is a caller of that path, never a
second mechanism. A hook error fails the step visibly by default. A hook may declare
itself best-effort, in which case a skipped execution is recorded in `deviations[]`,
because a silent skip would be unexplainable divergence.

A run takes its hooks in `hooks`, and the slots they write in `slots`. `runTurn`,
`resumeTurn`, `createHttpHost` and `whorl-dev` all take both. An agent definition holds
them beside its tools, so `agentRunOptions` and `createAgent` fill both fields
([`configuring-an-agent.md`](./configuring-an-agent.md)). `replayCase` takes no hooks,
since a replay reads its slots from the recorded case.

One registry serves every turn a host runs, for every tenant. So the loop passes each hook
a `ProposalHookContext` that says whose turn it is:

| Field         | What it holds                                                          |
| ------------- | ---------------------------------------------------------------------- |
| `scope`       | `{tenantId, conversationId}`: the tenant and conversation of the run   |
| `runId`       | The run the step belongs to. A resumed run keeps its first id          |
| `stepIndex`   | The step the hook runs before, counting from 0                         |
| `assembledAt` | The clock value the step uses, which a hook reads instead of the clock |
| `path`        | The conversation from its first message to the head                    |

A hook that loads a user's settings into a slot reads `context.scope` to know whose
settings to load. The loop runs the hooks before every step, and that includes the first
step after a client-side tool's answer resumes the run.

**A mutation is invisible to assembly until re-pinned.** The coding-agent version of the
problem is an open-files slot whose members the agent's own tools edit continuously.
Tool-driven edits use the augmenting-tool pattern: the tool returns its result with a
slot operation carrying the new pin in `slots`, and the run writes the operation as the
model's. External changes noticed by a watcher emit
`system`-initiated slot operations. Resolvers read the pinned blob, never the live disk.
Under this rule, staleness is a visible, recorded state instead of silent drift.

## Resolvers

A resolver is host code that turns a slot member's reference into the text the model
sees. Resolvers cannot be taken away from hosts the way reducers were, because turning a
ticket reference into ticket text is domain knowledge. So they carry by contract the
discipline reducers get by ownership.

A resolver reads only its pinned, hashed input. No clock, no network, no config, no live
filesystem. Output is deterministic per version, an output change requires a version
bump, and a rebuild runs the recorded version.

**The log holds a resolver's hash, never its output.** A rebuild works only while the host
can still produce the pinned version. A source without stable versions, such as a file
edited in place, needs one of two fixes. The host can copy each version into its own
store when the hook pins it, and the resolver reads that copy. Or the hook can render the
content itself and write a `value` member, which the log records in full. Whorl gives a
hook no way to write to the conversation's blob store, so the copy lives in the host's
store. A resolver that must call a live service declares itself non-reconstructible and
downgrades `contextIntegrity`.

**Slot members carry an immutable version id plus a hash of the rendered form.**
Referencing a logical entity is not enough: if the upstream item changes, a rebuild
silently produces different text, and drift becomes indistinguishable from a bug.

**Verification is scheduled, never universal.** The output is checked against the pinned
hash at four moments: at pin time, because that is where a bad pin is born, on every
resolver version change, on every assembly that runs on an error path, and on a sampled
fraction of routine assemblies. Checking every assembly does not work, because a
resolver's output is fully determined by `(resolverId, version, inputHash)`, so
implementers will cache it, and a cached resolver never runs, so it is never checked. The
cache is legal and expected, with one clause: only a verifying execution may write an
entry, so the cache can never hand back an output nobody checked. The tripwire is
statistical, stated plainly so nobody believes otherwise.

## Budget accounting

Assembly has to decide what to cut before the request goes out, and the provider's token
count comes back after the decision was needed. So the thing doing the measuring is an
estimator, and a tokenizer is only one way to build one. A host has three ways to answer
"how big is this": a local tokenizer library, a heuristic like characters divided by
four, or no token counting at all, budgeting by message count or member count. All three
are estimators, which is why the recorded field is `budgetEstimatorVersion`.

**Per-block sizes are measured once, at write time, and cached under
`(content hash, budgetEstimatorVersion)`.** Measuring the whole path on every step would
cost more as the conversation grows, so a block is measured where its bytes are first in
hand: `message.appended` for transcript content, the resolver output cache for slot
members. The estimator half of the key is load-bearing, because whorl supports switching
models mid-thread: an unkeyed cache would hand the new model's budget the old model's
numbers on the first assembly after a switch, and nothing about that failure would look
like a bug. A thread alternating between two models keeps both counts. Where the
estimator wraps a tokenizer, its version names the tokenizer, never the model, so
adapters for models sharing a tokenizer report the same string.

Cheap estimators may skip the cache: character count and message count are pure functions
of bytes the store already has, so re-measuring costs nothing. The cache exists for a
local tokenizer paying real CPU per block. Its integrity clause is the resolver one: an
entry is written only by a real execution of the named estimator version, and a
provider's reported usage never becomes an entry, because it counts the whole request
including provider-side scaffolding.

**Summed counts are approximate twice over**: a heuristic is approximate to begin with,
and even a tokenizer merges across block boundaries, so per-block counts do not sum to
the count of the concatenation. So the sum drives the eviction search, and the assembled
payload is then measured once against the hard limit.

The estimator's version is recorded to explain decisions, never to rebuild bytes:
evictions land in `deviations[]`, a rebuild replays them, and nobody has to keep an old
tokenizer runnable. The cache itself is not state: derived, droppable, and rebuildable,
so it stays out of the replay and out of the tree.

## Rendering rules

**Slot content is turned into text by resolvers at assembly time and never written into a
transcript node.** So content can be evicted, re-rendered at a different verbosity, or
dropped when no longer relevant, and changing how an item renders is a resolver change
instead of a data migration. A different verbosity is a resolver version or a declared
mode on the record, never ad-hoc variation, because ad-hoc variation would make the
verification schedule unpassable.

**Removal markers.** A transcript node recording a selection is permanent, and the slot
content is not. After a removal, the model would see history referencing an item absent
from its context, and would either invent it or ask a confused question. Assembly renders
no marker at the position today
([#61](https://github.com/rrharvey/whorl/issues/61)).

**Unpaired tool calls are the renderer's problem, never the store's.** The store must be
able to hold a tool call with no result, because a suspended client-side tool, an expired
suspension, and a run interrupted mid-stream all produce exactly that shape. A pairing
constraint at the storage layer would make the honest record illegal. Providers reject a
dangling tool call, so the rule lands at assembly: never hand the provider a path
containing an unmatched call. Three responses are legal, each declared and versioned by
the assembly policy: synthesize a paired error result, drop the call along with anything
referencing it, or refuse to render and fail the step. A drop or a synthesis is recorded
in `deviations[]`, so a rebuild replays it. Which is right depends on what the model
should believe. An expired or failed call wants `synthesize`, because the model asked and
the world answered badly. A call whose arguments never finished streaming wants `drop`,
because nothing honest can be reported about a question never fully asked. `refuse` is
for hosts that prefer failing loudly to sending an altered path.

**Placement is a recorded field.** When a summary replaces old messages, removing them
from the middle of the payload invalidates the provider's cached prefix from that point
on. Leaving them in place marked as superseded keeps the cache warm, keeps token cost
high, and trusts the model to respect the marking. For long coding sessions,
prefix-cache economics are most of the cost model, and either choice changes the bytes,
so `placementPolicy` is `substitute` or `supersede`, declared per host, overridable per
conversation, and recorded. The default is `substitute`, for honest context and lower
tokens.

## Secrets never transit the model

Credentials are injected by tool implementations from host configuration at execution
time. They are never placed in model context, never produced by the model, and never
carried in tool arguments, so they never enter the event stream. A tool requiring a
secret declares the requirement, and the host satisfies it out of band.

This is a load-bearing security property: everything the model sees lands in permanent
events, provider logs, and rebuilt requests, so a framework that routes credentials
through prompts has already lost. Three doors this rule cannot close: a user pasting a
key into chat, a tool whose job is minting a credential, and retrieved content containing
someone's `.env` file. The `secret` drop-at-emit tag
([`content-parts.md`](./content-parts.md)) contains all three. The metadata and the keyed
hash persist, and the value is discarded before the event is written. For a credential-minting tool, delivery
to its human happens outside the framework by design. The events record that minting
happened, never the material.

## When the record cannot be rebuilt

`contextIntegrity` on the context record is `reconstructible` or `snapshot-only`. A raw
transform hook, a custom reducer, a non-reconstructible resolver, or a
non-reconstructible policy sets `snapshot-only`, and the fully rendered payload is then
captured as a blob reference instead of rebuilt on demand.

That escape hatch ships, because refusing it would make hosts fork or wrap the framework.
Its cost is explicit and filterable instead of silently poisoning rebuilds for every run.
The three biggest legitimate reasons to reach for the raw hook are gone: the policy is
authorable under contract, retrieval lives in the proposal phase, and slot ordering is
declared. If telemetry ever shows the hatch is still the default road for sophisticated
hosts, that is a framework bug to investigate.

**Replay against changed code has no default.** A reducer, resolver, or policy can be
edited after a run is recorded, and replaying that run then has two right answers that
are opposites. Rebuilding asks "what did this run actually send," so a changed version
means the answer is the captured snapshot, and a run with no snapshot is an error, never
a guess. What-if replay asks "what would the current code do," so a changed version is
the entire point and running it is correct. The caller says which it wants, because a
single default would be wrong for one of them every time. A what-if replay records the
version change instead of hiding it: the original version is already on the record, so
the replay carries both and can say which fields moved.

## Open issues

- Resolver verification sampling rate ([#24](https://github.com/rrharvey/whorl/issues/24))
- Removal markers ([#61](https://github.com/rrharvey/whorl/issues/61))
