# Event taxonomy

This is the shape of an event. It covers the envelope every event carries, how types are
named, the durable and transient split, payload rules, the type list, and versioning.

Three choices decide everything else here: the envelope, the naming rule, and the durability
split. The list of event types matters least.

---

## The envelope

Every event is an envelope plus a typed payload.

| Field                                                         | Notes                                                                                                                                                                                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                                                          | Unique event ID, a ULID                                                                                                                                                                                      |
| `type`                                                        | The discriminant                                                                                                                                                                                             |
| `ev`                                                          | Envelope version. Which rules read this record. Not the same as `v`                                                                                                                                          |
| `v`                                                           | Schema version of this type's payload. Not of the stream, not of the envelope                                                                                                                                |
| `conversationId`                                              | Required on every event. Conversation-scoped events have no `runId`, so it cannot be derived, and it cannot be backfilled                                                                                    |
| `seq`                                                         | Counts up per scope, assigned by the single writer at the log. Per-run when `runId` is present, per-conversation when absent. Durable events only                                                            |
| `ts`                                                          | Wall clock. For humans reading logs. Never used for ordering                                                                                                                                                 |
| `traceId`, `runId?`, `parentRunId?`, `stepId?`, `toolCallId?` | The correlation ids. A missing `runId` means the event belongs to the conversation scope                                                                                                                     |
| `causedBy?`                                                   | The event ID that triggered this one                                                                                                                                                                         |
| `tenantId`                                                    | Which tenant owns this                                                                                                                                                                                       |
| `durability`                                                  | `durable` or `transient`. Derivable from `type`, but reading a field is cheaper for subscribers                                                                                                              |
| `initiator`                                                   | `model` \| `user` \| `system`. The kind of actor                                                                                                                                                             |
| `principal`                                                   | Which actor: a specific user, service account, or API key. Host-issued and pseudonymous. For model-initiated events, the identity the run acts on behalf of. Raw names, emails, and usernames are prohibited |
| `fulfilledBy?`                                                | The actor that resolved a suspended call. Same shape as `principal`, same pseudonymity rule                                                                                                                  |

**The envelope has no redaction flag, no sink hints, and no severity.** Those are projection
concerns. Putting them here re-couples the sinks the log exists to keep apart. Redaction
works through field-level tags inside payloads, described under `ContentPart` below.

`initiator` exists for audit. A model-initiated tool call and a user-initiated one run through
the same code and are different facts. Without the field, audit records a call and cannot
answer the question it exists to answer. `fulfilledBy` separates a call a human resolved from
one a service resolved.

`principal` says which user acted. `initiator: user` names a category, not a person. Any
product with shared conversations, human takeover, or approvals needs the difference, because
an `approval.granted` that cannot name the approver is not an approval record. The framework
treats the value as opaque, like `tenantId`. The host defines identity.

This has to be an envelope field from day one. Events are permanent, and "who was it" cannot
be backfilled.

### Pseudonymity is a contract

`principal` must be a pseudonym. `usr_8f3k2`, never an email address.

Events are permanent and erasure law is not optional. A raw identity inside a record nobody
may edit puts those two promises in direct conflict.

So the host owns the map from pseudonym to person, stores it outside the event system, and
can delete it. Erasure means deleting that mapping. It never means editing events.

Erasure by rewriting is rejected. Per-event crypto-shredding and record surgery both break
the records-never-change property that everything else here leans on, and neither buys
anything the mapping delete does not already cover.

Pseudonymity covers the envelope. Personal data inside payloads is governed by content tags.
Neither one substitutes for the other.

**Deleting the mapping does not make someone unidentifiable.** It severs the envelope's link
to a person, and that is all. Retained payload content can name someone outright, and
timestamps plus conversation structure can single someone out in combination.

So pseudonymized events stay personal data for as long as that content survives. The mapping
delete is one control, with content deletion and content tags carrying the rest. Whether the
combination satisfies a given erasure request is a host call that needs legal review.

### The envelope carries its own version

`ev` is an integer on every event. It says which rules read this record.

Bump it only when the reading rules change: a field's meaning shifts, a required field goes
away, or scope derivation changes. Never bump it for additions.

Must-ignore already makes adding an envelope field safe forever, so growth needs no version.
What must-ignore cannot cover is reinterpreting a field that already exists, and this envelope
has a live instance of that risk. Scope is derived from field presence, so `runId` present
means run scope and absent means conversation scope. Change that inference and every consumer
misreads all of history with no signal.

**A reader that meets an `ev` above its own refuses the record.** This is the one exception to
must-ignore, and it is the only reason the field earns its bytes. A bump means old rules
cannot safely read this record, so parsing on anyway produces confident nonsense. Unknown
types and unknown fields still pass.

### Run scope and conversation scope

Some events happen while no run is running. A user edits a message while idle. An approver
resolves an approval an hour later. A setting changes between runs. A suspension expires after
the client is gone.

These are permanent facts with no run to belong to. Wrapping them in a synthetic "session run"
would mean fake lifecycle events, noise in every run listing, and no answer to "when does it
end". So the schema says what is true instead.

- **Run scope.** `runId` is present and `seq` is the run's own counter. `run.*`, `step.*`,
  `model.*`, `tool.*`, `context.assembled`, `context.compacted`, and `guardrail.evaluated` are
  run-scoped only. They mean nothing without a run.
- **Conversation scope.** `runId` is absent and `seq` counts per conversation. Eligible types
  are `config.changed`, `approval.*`, `context.state.*`, `branch.created`, `path.moved`,
  `message.appended`, and `tool.call.expired` for suspensions that outlive their run. Several
  are dual-scope. The scope records when and where the fact happened, the type records what it
  was.

**Nothing promises a total order across scopes**, and nothing needs one. State is a fold over
tree-path operations, not over `seq`. Causality is `causedBy`. `ts` serves humans reading
logs. Each scope is gapless within itself, and each run's scope is independent of its
siblings'.

**Each conversation has a single writer.** Head movement serializes there, which is what makes
the compare-and-move below atomic. Conversation-scoped events are human-speed and effect-like,
so they sync one event at a time. One fsync per user action costs nothing, and losing "the
user approved this" to a crash is unacceptable.

---

## Naming: `entity.lifecycle`

Types are dotted and lowercase, `<entity>.<lifecycle>`. Two reasons for that shape.

**Prefix matching is how you subscribe.** `tool.*`, `*.delta`, `run.*`. That is how the
durability split gets implemented without a second mechanism.

**The verb set is closed and small:** `requested`, `started`, `completed`, `failed`,
`cancelled`, `denied`, `expired`, `appended`, `delta`, `evaluated`, `changed`, `marked`.

A new type reuses an existing verb or makes a case for a new one. Without the rule you end up
with `finished`, `done`, `ended`, and `complete` all meaning slightly different things, and no
consumer can write generic handling.

The last three verbs earn their place under that rule. `evaluated` is a point-in-time check
with its outcome in the payload. `changed` covers mutations of standing configuration that no
lifecycle verb fits.

`marked` is the newest, and it is here because `requested` would have lied. Everywhere else
`requested` promises a later event carrying the outcome — `tool.call.requested` and
`approval.requested` both do — and a consumer that pairs the two is right to. A deletion mark
has no such partner and never will, because the outcome destroys the stream the outcome would
be written on. So `marked` says: this record put something into a state it stays in, and
nothing further is coming. Reusing `requested` would have cost a generic consumer the one
property the closed set exists to give it.

---

## Durable and transient events

Two streams run side by side. Durable events are stable and low volume. Transient events are
token deltas and partial arguments.

One rule makes the split work:

> **Every transient event is redundant.** Anything a transient event conveys must appear in a
> later durable event.

This covers timing as well as content. A timing fact that only the transient channel witnesses
must be restated on a durable event. Stream timing is the instance of that.

The rule pays for three things at once. Coalescing and dropping become legal with no case
analysis. A replay window only has to hold durable events, which is far smaller than replaying
token deltas. And audit and conversation never subscribe to transient events, so their failure
semantics never involve high-volume traffic.

It also means the conversation store builds state from `message.appended`, never by
accumulating deltas.

**Transport follows durability.** Durable events go through the log. The single writer assigns
`seq` there, and every sink reads from the log. Transient events skip the log on a separate
non-durable channel to the client, and optionally to diagnostics. That is safe because
transient events repeat what a later durable event carries, so nothing downstream of the log
can lose information.

**Transient events never take a `seq` number.** That is what makes two properties true at
once. The durable log has no gaps, because nothing droppable ever took a number. And `seq`
recovery from the durable tail works, because the tail holds every number ever issued.

Deltas order locally instead. Every delta payload carries `anchorId`, naming the model request
or tool call being streamed, and `deltaIndex`, which is 0-based per anchor and gap-free as
emitted. A consumer that sees a gap is seeing coalescing or a drop, which is legal.

**The anchor is an event id, and the index is one counter per anchor.** For a model response,
`anchorId` is the `model.request.started` event's `id`; for output streamed by a running tool it
is the `tool.call.started` event's `id`.

`tool.arguments.delta` is the exception, and anchors on `model.request.started` like the rest of
the response. It has to: the arguments arrive while the model is still answering, before the
call has been requested, let alone started. Which call they belong to rides the envelope's
`toolCallId`, which the provider supplies when the block opens. `model.output.delta` and `model.reasoning.delta` share one
counter under that anchor, because they are two kinds of output from one request and a reader
that wants their relative order gets it for free. Two counters would leave a consumer unable to
tell whether a reasoning delta arrived before or after the text delta beside it.

Transient events have no global ordering on purpose. Durable events establish which response
follows which. Local-only ordering makes the transient channel useless for building state,
which is the point.

### Eager echo

A durable event may also be emitted on the transient channel when it is created, before its
durable write. Same `id`, same payload. Consumers already dedupe on `id`, so an echo costs
clients nothing new. It satisfies the redundancy rule trivially, because it is its own later
durable event.

Echoes exist so "step started" reaches the client immediately instead of after the batch
flush.

**An echo is not yet a fact.** A crash after the echo and before the flush orphans it. The
client heard about an event the durable log never recorded, and resume may redo that work
differently or not at all. Only the durable copy is a fact. Clients may render on echoes but
must reconcile on reconnect, exactly as they already must for dropped deltas.

Which events get echoed is emitter policy, not schema. Likely `run.started`, `step.started`,
and `tool.call.started`. Completions coincide with step-boundary flushes anyway.

The echo buys little for an effectful `tool.call.started`, which syncs regardless. Echoes are
not an argument for relaxing that barrier.

### Reasoning deltas are redundant with the tree

Some providers require signed reasoning blocks to continue a turn. For those, the block is
conversation state. It rides `message.appended` as a provider-bound `ContentPart`, and
`model.reasoning.delta` is redundant with that.

A host retention knob applies only to the human-readable observability copy, and only after a
turn completes. It never applies to the signed block while its node exists. Using the knob
downgrades `contextIntegrity` for the affected steps, because the exact provider payload can
no longer be rebuilt.

Whether reasoning is state or telemetry depends on the provider. The framework supports the
stricter case. Providers where it is mere telemetry never populate the slot.

### Interruption

A cancelled run or a failed response has shown the user tokens that would otherwise land in no
durable event. This is the one case where transient events stop being redundant, and the two
records would disagree about what the user saw.

The repair: the terminating event carries the partial output as `ContentPart`s. That means
`run.cancelled` and `model.response.failed`, plus any partial reasoning the provider makes
available. The size is bounded by one response, not by run length, so the
no-unbounded-collections rule holds. The UI can honestly re-show partial output after a
refresh, and audit has a record of text the user actually read.

The terminating event may also carry the emitted delta count, so a client can check how much
of the partial output it displayed by arithmetic instead of guesswork.

**The partial output also becomes a tree node, marked `interrupted`.** Two arguments force it.
"Continue where you stopped" is a normal user move, and content living only on an event cannot
be assembled into context. And the conversation store builds state from `message.appended`
alone, so an event-only home would make it read `run.cancelled` too.

The node is excluded from provider rendering by default, and a declared assembly policy can
include it. The copy on the event stays, so audit's record of what the user saw does not
depend on tree retention.

---

## Payload rules

### No unbounded collections

> No event payload may contain a collection whose size grows with the length of the run.

Frameworks routinely ship a fat `turn.start` carrying the whole message history, because it
makes the event self-describing for a consumer joining mid-run. Persisted, that stores every
message once per turn, which is quadratic. A 100-turn run with 2KB messages carries ~200KB on
the final turn and ~10MB in total to represent 200KB of content. Multiply by every sink that
persists it. Audit is worst, with the longest retention and the least pruning.

The rule is lintable against the type definitions. It catches the same mistake in its other
disguises: the tool registry serialized into every `step.started`, accumulated usage restated
per event, a running cost total, a full config snapshot on every run event.

**The rule bounds cumulative cost, not just the size of one event.** A collection can be small
in every event and still be written hundreds of times. Restating full slot membership on every
`context.assembled` costs steps × slot size across a session. That is the same fat payload,
spread out. `slots[]` is the case that forced this, and the restated-field shape below is its
answer.

### What `context.assembled` carries

Identity plus proof, instead of the payload itself:

| Field                                                                               | Notes                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `headNodeId`                                                                        | The leaf. Walk parents to recover the path                                                                                                                                                                                                                                                                                                                                 |
| `substitutions[]`                                                                   | Which summaries stood in for which ranges. Ordered, non-overlapping `{fromNodeId, toNodeId, summaryNodeId}`                                                                                                                                                                                                                                                                |
| `deviations[]`                                                                      | What the assembler did that the tree does not imply. Drops, truncations, injected retrieval, slot budget evictions, and the two unpaired-tool-call resolutions: a synthesized error result, and a dropped call. Recorded so reconstruction replays each decision instead of re-deciding it                                                                                 |
| `slots`                                                                             | Active slot members with pins and hashes, once slots exist. A restated field, like the two below                                                                                                                                                                                                                                                                           |
| `model`, `providerId`                                                               | Which model, at which provider. `eval-harness.md` already treats these as a variant axis, so the recipe states them rather than leaving a reader to guess them from `rendererVersion` — one renderer serves every model a provider offers                                                                                                                                  |
| `systemPrompt`                                                                      | The prompt text itself, restated: the text and its hash in full on the first step of a run, on every change, and again at the cadence `restatementSteps.systemPrompt` sets; a `{hash, seq}` pointer back to the last full statement in between                                                                                                                             |
| `tools`                                                                             | The offered tools, restated the same way under `restatementSteps.tools` — for each one, exactly the request-facing slice: name, description, input schema. Recorded because the schemas enter the payload and so `renderedHash`, and a version string cannot rebuild those bytes                                                                                           |
| `systemPromptVersion`, `toolSchemaVersions`, `guardrailPolicyId`, sampling params   | Explainability inputs, on every record. `systemPromptVersion` names which template produced the text; `toolSchemaVersions` is `name@schemaVersion` per offered tool. The values are recorded beside them, so neither has to identify the bytes on its own                                                                                                                  |
| `assemblyPolicyId`, `assemblyPolicyVersion`, `reducerVersion`                       | Which assembly policy ran, and under which reducers. The id names which policy it was. The version names how that policy behaved                                                                                                                                                                                                                                           |
| `rendererVersion`, `resolverVersions[]`, `budgetEstimatorVersion?`                  | The rest of the recipe: any code whose output enters the payload. `budgetEstimatorVersion` is required whenever budgeting is size-based                                                                                                                                                                                                                                    |
| `memberRendererVersions[]?`                                                         | `id@version` per member renderer that actually turned a slot member into text this step. Its own field rather than more entries in `resolverVersions[]`, which means "every resolver that ran" and would say something different to every reader already using it                                                                                                          |
| `placementPolicy`, `slotOrderingVersions`, `restatementSteps`, `slotBlockPosition?` | Declared configuration that changes the rendered bytes or the record's shape. `restatementSteps` carries one cadence per restated field. `placementPolicy` is `substitute` \| `supersede`, default `substitute`. `slotBlockPosition` says which side of the transcript the slot block went on, and is absent when the writing policy has no such setting                   |
| `rngSeed?`                                                                          | The only entropy assembly may read. A policy that samples takes its seed from here, so reconstruction makes the same selection                                                                                                                                                                                                                                             |
| `proposalHookVersions[]?`                                                           | Which proposal-phase hooks ran, and which hook emitted each recorded operation. An explainability input, and what lets a rerun suppress the operations a hook produced                                                                                                                                                                                                     |
| `assembledAt`                                                                       | The clock value assembly used. If the current date or time enters the prompt in any form, it comes from this field. Reading the wall clock inside assembly breaks reconstruction. Nothing pins it independently today: a turn takes its clock from the `now` it is handed, and pinning that pins every timestamp the log writes, so an experiment declares no clock policy |
| `cacheBreakpoint?`                                                                  | Where the policy said the payload stops being the same next step, so a renderer can tell the provider what to cache. A region, plus a node id when the region is the transcript — never a block number, since how many blocks a payload has belongs to whichever policy laid it out. Absent when there was nothing stable to cache                                         |
| `renderedHash`                                                                      | Hash of the exact provider payload sent                                                                                                                                                                                                                                                                                                                                    |
| `contextIntegrity`                                                                  | `reconstructible` \| `snapshot-only`                                                                                                                                                                                                                                                                                                                                       |

`deviations[]` and `substitutions[]` are bounded by assembler divergence and compaction
activity, not by run length. The restated fields — `slots`, `systemPrompt`, `tools` — are
each bounded by their own size within one event, and by the restatement cadence across a
session.

**Recipe fields are named after roles, not after one way of filling them.** Four were renamed
for this: `systemPromptVersion`, `assemblyPolicyVersion`, `rendererVersion`, and
`budgetEstimatorVersion`. A host that fills a role differently reads a specific name as
inapplicable, and the recipe loses the record. A host that builds its system prompt in code
has no template, but something still produced the prompt.

**`deviations[]` forces assembly to decide first and render second.** Live assembly and
reconstruction have to produce identical bytes, and that is a classic source of silent
divergence. So a decision phase records the deviations, and a render phase builds the payload
from what was recorded. Reconstruction runs that same render phase over the same records. One
render path, shared, so drift between what we did and what we say we did cannot happen.

**Every deviation names its `kind`, from an open vocabulary.** The kinds the framework's own
policies write:

| Kind                             | Payload                                      |
| -------------------------------- | -------------------------------------------- |
| `evicted`                        | `nodeIds[]`, `estimatedTokens`               |
| `unpaired-tool-call:synthesized` | `toolCallId`, the synthesized result text    |
| `unpaired-tool-call:dropped`     | `toolCallId`, `nodeIds[]` dropped with it    |
| `slot-member-drifted`            | `slot`, `key?`, `pinnedHash`, `observedHash` |
| `slot-budget-evicted`            | `slot`, `evictedCount`, `maxMembers`         |

The vocabulary grows, and a host's own assembly policy may add to it. So this is a known field
holding a value a reader may not know, which is the same case as `branch.created`'s `reason`
and takes the same answer: **a reader that meets a kind it does not recognize keeps the
deviation rather than dropping it.** Dropping one would turn "the assembler did something the
tree does not imply" into "nothing happened", which is the one reading that is never safe. A
reader that cannot act on a kind can still count it, show it, and refuse to claim the context
was reconstructible.

The one thing an unknown kind does forbid is replaying it. A reconstructor that meets a kind it
cannot apply reports **inputs unavailable** — the third reconstruction outcome — and never
re-decides the question itself.

Not everything an assembly policy does is a deviation. A rule that always fires the same way on
the same tree is implied by the recipe, so it goes unrecorded: excluding `interrupted` nodes
under `includeInterrupted: false`, rendering a `secret` part as its tombstone, and omitting a
reasoning block that belongs to another provider. Recording those would make every event carry
the policy's definition back to the reader that already has it.

**Restated fields: one shape for everything too big to write on every step.** `slots`,
`systemPrompt`, and `tools` are each written as either a full statement — the value plus its
hash — or a pointer: the same hash plus the `seq` of the event carrying the last full
statement. A full statement goes on the first step of a run, on every change, and again every
N steps. The cadence bounds how far back a pointer can reach, so a point read — "what prompt
did step 14 use" — walks back at most N events instead of scanning to the start of the run.
The walk always lands, because every event on the way is durable; the cadence only sets its
length. A run shorter than its cadence never triggers one, and under the default `maxSteps`
no run is longer, so the periodic statement earns its keep on runs a host allows to go long.

The pointer is a `seq` rather than an event `id`, because a reader folding forward already
tracks `seq`. Following it is a read at a known position in the same stream — the one join
this design allows, where the rest of it says "one record, no joins". One hop, and no
further, because a pointer always names a full statement. The hash rides both sides of the
shape, so the reader checks the statement it lands on instead of trusting the join.

N is host policy, per field. It rides the recipe as `restatementSteps` — one cadence per
restated field rather than one shared number, because a host with a 200-byte prompt and forty
slots and a host with a 60KB prompt and no slots want opposite cadences. A reader learns how
far back a pointer may reach from the record itself.

What the cadence cannot bound is repetition across runs. A pointer is a `seq` in one run's
stream, so every run states each restated field in full at least once, and a conversation of
many short runs pays prompt size times run count however the cadence is set.

**The blob store answers that, and it is built.** A full statement is size-gated the way
`ContentPart` already is: the value stays in the event when small, and goes to the
conversation's blob namespace when large, with the cutoff host policy. So a full statement now
has two shapes — the value and its hash, or the hash and a uri — and both are full statements,
which a pointer may name. The pointer side does not change.

Three things about it. The blob holds `JSON.stringify(value)` and is addressed by the hash of
those bytes, one rule for every restated field, so the code that writes these needs no more
per-field knowledge than the code that reads them. The field's own hash rides the record
unchanged, so a pointer still checks against it with nothing fetched. And the cutoff is not
recorded anywhere: it changes where a value is kept and never what a reader has to do, since
both shapes are stated and the record says which one it is.

**The system prompt is recorded, not just named.** Every other input to assembly is in the log.
The tree is. The deviations are. The sampling params are. The prompt used to be the one
exception: the record named a version and a reconstructor had to find the text somewhere else.

That made `systemPromptVersion` load-bearing in a way no other recipe field is. It had to
identify the exact bytes, so a host templating anything into its prompt — a user name, a tenant,
a tool list, a date — had to move the version with the text or lose the ability to rebuild. Every
part of that failure is quiet. Nothing throws. `contextIntegrity` still says `reconstructible`.
It surfaces months later as a hash that will not verify, with no way left to tell whether the log
is wrong or the template moved.

Prompt templating is ordinary practice, and a design that turns it into a correctness trap is
the design's problem, not the host's. So the text goes in the record.

**The tools are recorded for the same reason.** The schemas go out in the request, so they
are bytes `renderedHash` covers, and `toolSchemaVersions` alone put reconstruction back where
the prompt used to be: dependent on a registry keyed by `name@version`, with a forgotten
version bump as the quiet failure. So the record states the request-facing slice of each
declaration — name, description, input schema — and nothing else, because the matching and
effect fields never reach the provider. And since restatement is triggered by the hash, an
edited schema restates itself, bump or no bump.

**`systemPromptVersion` and `toolSchemaVersions` stay, with smaller jobs.** They name which
template and which schema revisions produced the values — "did this run use the prompt we
shipped on Tuesday" — answerable without diffing bytes, and present on every record so the
question needs no pointer to follow. They are explainability inputs again, not keys
reconstruction depends on.

**The general rule, which the prompt was only the loudest case of: declared configuration that
changes the rendered bytes belongs in the recipe.** A policy's own settings count. Anything a
reconstructor would otherwise have to be handed out of band is a way for a rebuild to go quietly
wrong, and "the host will pass the same config next time" is an assumption with nothing checking
it. Configuration that changes only which nodes survive, rather than how a surviving node
renders, stays out — those decisions are in `deviations[]` already.

**A recorded prompt is a durable copy of whatever is in it.** A credential or a piece of PII
templated into a prompt now lives on a stream with its own retention rules, and gets carried into
any eval fixture exported from it. The `secret` tag and its tombstone answer this the same way
they answer it for content parts, and a host that redacts after the fact has falsified
`reconstructible` — which reads as **inputs unavailable**, the third outcome above, never as
tampering.

A prompt large enough that recording it is the wrong trade is the escape hatch's case, not this
one: stored as a `ref`, never inline. That needs the resolver machinery, so it is not settled
here.

**`renderedHash` turns "we didn't store it" into "we can prove what it was."** Reconstruct
later, hash, compare. A match proves the reconstruction is the exact input the model received.
A mismatch surfaces drift instead of quietly reporting a plausible wrong answer. A stored
snapshot only tells you what something claimed was sent.

**Reconstruction has three outcomes, not two.** Match, mismatch, and inputs unavailable. The
third happens when redaction deleted content out of a live conversation, or a recipe version
falls outside the support window. `contextIntegrity: reconstructible` describes write time, and a later
deletion can falsify it. Tooling reports that as "can't try", never as tampering.

**Reconstruction is promised for a support window, not forever.** Every historical reducer,
resolver, assembly policy, and renderer version has to stay runnable, which costs real
maintenance. Beyond the window, the escape hatch below is the fallback.

The system prompt came off that list when the text moved into the record. It is data now, not
code that has to keep executing, so it ages with the stream's retention rather than with the
support window.

The budget estimator is not on that list either. Evictions are recorded in `deviations[]`, so
reconstruction replays the decision rather than re-deciding it. Nobody has to keep an old
tokenizer runnable. `budgetEstimatorVersion` answers "why did it drop that message", which is
a debugging question.

**Escape hatch.** Full capture stays available for regulated actions and error cases. It is
sampled rather than universal, stored as a `ref` and never inline, and deduped at message
level. Payload-level dedup does nothing, because each snapshot is a strictly longer string
than the last.

### `ContentPart`

One type wherever content appears: message body, tool arguments, tool result.

```
ContentPart =
  | { kind: "inline", data, mediaType, bytes, hash, tags[] }
  | { kind: "ref",    uri,  mediaType, bytes, hash, tags[], preview? }
```

Three properties matter more than the exact shape.

1. **The metadata is identical across both variants and never optional.** `bytes`, `hash`,
   `mediaType`, and `tags` let audit record proof, diagnostics record shape, and the client
   decide whether to resolve, none of them touching the blob store.
2. **Inline content is a reference with the bytes already there.** The size threshold is host
   policy, not schema, so it can move in a point release. Separate types would bake today's
   threshold into the public contract permanently.
3. **Consumers branch once, in a resolver.** Not everywhere content is touched.

**Write the blob first, the event second.** Blob-then-crash leaves an orphan, which is
invisible and collectable. Event-then-crash leaves an event pointing at content that does not
exist, and nothing records what it was supposed to be.

**Blobs are immutable and content-addressed.** A mutable reference would mean an event's
meaning changes after the fact. Content addressing also gives audit tamper-evidence for free,
because the hash in the event is the proof.

**Blob addresses are scoped to a conversation**, so dedup happens within one conversation and
never across. The principle: scope shared storage to the unit of deletion, and dedup only
inside it. A shared address space leaks existence — a reader can learn that content exists
elsewhere from dedup behavior alone, encrypted or not — and the tenant boundary is not the
only one that matters; the same oracle sits between two conversations in one tenant.

Scoping to the unit of deletion also ties a blob's lifetime to the events that reference it.
Deleting the conversation drops the namespace, one retention clock covers blob and event
alike, and a ref inside a live conversation always resolves. The cost is that content shared
across conversations — a product-wide prompt, the tool schemas — stores one copy per
conversation. That gives up the small factor. The large one, one copy per run, is what dedup
within the conversation kills.

Encrypting blob content is host policy. When it is enabled for a tenant, address by plaintext
hash and encrypt at rest, so the hash still proves content and within-conversation dedup
still works.

**Two kinds of hash: plain for machinery, keyed for what outlives deletion.** Content
addressing, dedup, and reconstruction checks use plain content hashes, because that is how the
machinery works.

Plain hashes are not a privacy control. A plain hash of short, guessable content like an email
address can be reversed by hashing candidate guesses, and can itself be personal data. So
hashes the audit projection keeps past content deletion are keyed, with an HMAC under a
host-held key. Audit's tamper-evidence then survives erasure without becoming a guessing tool.

Two limits. A keyed hash is still a stable correlator, so equal hashes mean equal content to
anyone holding two records. And it protects nothing once the key leaks. Key rotation and
destruction are host policy these documents do not settle.

### Content tags

**Content with no tags is treated as sensitive.** Every projection withholds untagged content
until a tag says otherwise.

What an absent tag means has to be settled now, because events persisted before the extended
vocabulary ships are permanent. Get it wrong one way and every untagged event leaks to the
least trusted consumers, with no way to take it back. Get it wrong the other way and old data
is over-redacted. Only one of those is recoverable.

**Five tags ship with the framework**, from the first persisted event. Default-deny with no
vocabulary at all cannot render a conversation, because the user's own screen would refuse the
user's own message. The predictable workaround is hard-coded per-type exceptions, which erode
the rule into folklore.

| Tag            | Meaning                                                 |
| -------------- | ------------------------------------------------------- |
| `user-content` | The user's own words and uploads                        |
| `model-output` | Text the model produced for the user                    |
| `internal`     | Reasoning, system prompts, scaffolding                  |
| `tool-io`      | Tool arguments and results                              |
| `secret`       | Credential-shaped content — **drop-at-emit**, see below |

Three properties matter more than the names.

**The framework applies baseline tags at emit.** A user message is `user-content`, a reasoning
block is `internal`. Tagging cannot depend on hosts remembering to do it. Hosts may refine
toward more restrictive, never less.

**Tags say what content is, never who may see it.** `internal`, not `hide-from-client`. The
tag is stamped into a permanent event, and visibility is per-sink policy that can change next
quarter.

**`secret` means drop-at-emit.** A secret-tagged part keeps its metadata and keyed hash, and
the data is discarded before the event is written. The event honestly records that a
credential-shaped thing was there. The value never enters the log, so backups, retention
windows, and deletion cascades have nothing to leak.

A `secret` tag is applied by declaration or by detection. Declaration means a tool marks its
own result, such as a provisioning tool whose job is minting a credential. Detection means
host-supplied matching for pasted credentials, which is best-effort. Nothing here catches
every secret: the rule that secrets never transit the model prevents the systematic flow, and
drop-at-emit contains the declared cases.

**Assembly renders a fixed tombstone where a secret was.** The transcript node is permanent,
the value is gone, and the model will see something at that position. That something states
kind, media type, and byte count. `[secret removed: text/plain, 41 bytes]` is the spirit of
it.

The wording is fixed rather than host-chosen so that `renderedHash` covers it like everything
else in the payload. Let a host pick the wording and reconstruction of any conversation
containing a secret becomes host-specific. This is the one tombstone the host does not
control.

**`preview` is debug-only.** It holds the first N characters, it keeps a log file readable
during development, and it is never legal to build state from.

**Resolution is a projection decision, not a storage one.** Each sink declares what it may
resolve and how much it inlines, through the same mechanism as redaction. Conversation
resolves lazily at assembly. Audit wants the hash and the reference, and explicitly not the
content. The client inlines text and references binary. Diagnostics wants neither.

So audit gets proof of content, not content. If a user deletes a conversation the blobs go and
audit's references stop resolving. That is intended, but anyone expecting to read message text
out of an audit record in three years needs to know now.

---

## The type list

| Entity        | Events                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run           | `run.started`, `run.completed`, `run.failed`, `run.cancelled`, `run.paused`, `run.resumed`, `run.status.changed`                                       |
| Step          | `step.started`, `step.completed`, `step.failed`                                                                                                        |
| Context       | `context.assembled`, `context.compacted`                                                                                                               |
| Context state | `context.state.appended`, `context.state.denied`                                                                                                       |
| Model         | `model.request.started`, `model.response.completed`, `model.response.failed`                                                                           |
| Message       | `message.appended`                                                                                                                                     |
| Tree          | `branch.created`, `path.moved`                                                                                                                         |
| Deletion      | `conversation.deletion.marked`                                                                                                                         |
| Tool          | `tool.call.requested`, `tool.call.authorized`, `tool.call.denied`, `tool.call.started`, `tool.call.completed`, `tool.call.failed`, `tool.call.expired` |
| Guardrail     | `guardrail.evaluated`                                                                                                                                  |
| Config        | `config.changed`                                                                                                                                       |
| Score         | `score.evaluated`                                                                                                                                      |
| Approval      | `approval.requested`, `approval.granted`, `approval.denied`, `approval.expired`                                                                        |
| _Transient_   | `model.output.delta`, `model.reasoning.delta`, `tool.arguments.delta` — each carries `anchorId` and `deltaIndex`, and no `seq`                         |

**Which scope a type may use is part of the spec, not the emitter's mood.** Config, Approval,
Context state, Tree, Deletion, and Message types may appear on the conversation scope. Run,
Step, Context, Model, Tool, and Guardrail types are run-scoped only, with two exceptions:
`tool.call.expired`, for suspensions whose run is gone, and `run.status.changed`, the marker
that tells a conversation reader which run to follow. Deletion is the mirror image — it may
appear on the conversation scope only, because it is a fact about the conversation and the
streams it destroys include every run's.

A fact that outlives the run is a conversation fact, even if a run happened to be executing
when it occurred. A setting change is the example.

**`run.started` carries `runKind` and an eval provenance block.** The block says what the run
was an eval of, and comes in two shapes. A run-sourced eval — a replay — holds `sourceRunId`
and `sourceConversationId`, and may hold `sourceCaseRef`, `experimentRef`, `variantId`, and
`trialIndex`. A case-sourced eval holds `sourceCaseRef` and may hold the last three. One shape
with every field optional would let a record say "this is an eval" and not say what of, which
is a record nothing can use; two shapes make that unwritable.

`sourceConversationId` is required beside `sourceRunId` rather than derived, because a run
stream and its blobs are addressed by conversation and the eval run lives in a conversation of
its own. The source tenant is not recorded: an eval run is in the same tenant as the run it
re-ran, and the envelope says which one.

These are payload fields and must-ignore-safe, so they are cheap now and awkward to bolt on
once consumers assume every run is production.

**An assistant `message.appended` may carry provider-bound parts.** Where a provider's
continuation requires a signed reasoning block, the block is stored verbatim on the message
node. It is opaque, blob-ref'd, and tagged `internal`.

**`context.assembled` fires once per step**, so audit's reconstruction reads a single record
instead of joining five.

**`context.compacted` carries ranged substitutions, not a single node.** The payload is
`substitutions[]`, an ordered list of non-overlapping `{fromNodeId, toNodeId, summaryNodeId}`
ranges. A single node id could only represent one summary standing in for one prefix, and real
sessions are compacted repeatedly, partially, and hierarchically.

It also names the `runId` of the sub-run that produced the summaries, because summarization is
a model call and runs as one. Its spend is metered and its failures are evented like any other
run's.

**`model.response.completed` carries `usage` and stream timing.** `usage.normalized` holds the
portable subset: `inputTokens`, `outputTokens`, `cacheReadTokens?`, and `cacheWriteTokens?`.
`usage.provider` holds the provider's raw usage object verbatim, because providers disagree
about what they report.

`firstTokenAt` and `lastTokenAt` sit on the same event, measured by the model adapter. The
redundancy rule requires them: the first delta's arrival time is otherwise witnessed only by
the droppable transient channel.

Both are per-response, never cumulative. Run totals are the projection's job.

**`model.response.failed` and `run.cancelled` carry partial `usage` and timing** where deltas
arrived, alongside the partial output and delta count. Where the provider reports nothing the
field is absent, and the projection may estimate from the delta count. The projection labels
that an estimate. The event never fakes a fact.

**The tree's structure is evented.** Edits, regenerations, retries, and forks are
`branch.created`. Moving the current-path pointer is `path.moved`. Both carry `initiator`.
`message.appended` carries a `parentNodeId`, so it places the message in the tree instead of
implying a flat list.

Without these, the current path changes with no record. Resume cannot find it, and audit
cannot answer "the user edited this message and regenerated."

**`message.appended` moves the head.** A send at the current head writes one event, not a
`message.appended` chased by a `path.moved` that says the obvious.

`path.moved` is for a move that appends nothing: a rewind, or a switch between two branches
that both already have messages. Its payload is `{fromNodeId?, toNodeId}`, absent `fromNodeId`
when the conversation had no head yet. `fromNodeId` is derivable by folding but carried anyway
under the one-record rule, so audit reads "moved from X to Y" off a single record.

**`branch.created` carries a `reason`:** `edit`, `regenerate`, `retry`, or `fork`. The four
moves are the same write, so the reason is the only thing that tells them apart afterwards.
The vocabulary may grow, so a reader that meets a reason it does not know keeps the fork point
rather than dropping it.

**`guardrail.evaluated` records allow and deny.** The outcome, `allowed` or `blocked`, lives
in the payload. A security review asks for proof the check ran, and an event that only fires
on block cannot provide it.

**`config.changed` records mid-flight configuration changes.** A run behaving differently
because a setting flipped is what audit exists to catch.

**`approval.*` and `tool.call.authorized` are sequential, not synonyms.** Approval events
record the human or policy decision. `tool.call.authorized` records the framework acting on
that outcome, linked by `causedBy`.

**Sub-agents get no types of their own.** A sub-agent is `run.started` with `parentRunId` set.
A parallel vocabulary would need maintaining in lockstep forever.

Each sub-agent run has its own `seq` space and its own durable log stream. Children are found
by index on `parentRunId`, never by scanning payloads. The child's `run.started` points back
with `causedBy` and `parentRunId`, and replay tooling interleaves child streams between spawn
and completion.

**There is no generic `error` event.** Errors are a payload shape on `*.failed`, which keeps
the failure attached to the thing that failed. A standalone error type becomes the dumping
ground for everything nobody modeled.

**`tool.call.started` is the write-ahead intent record.** That makes the halt condition
implementable: halt when a durable write of `tool.call.started` fails for a tool declared
effectful.

**Every `tool.call.started` carries an `idempotencyKey`.** The framework generates it before
execution, writes it into the intent record, and passes it to the tool. It is always present,
and the tool implementer decides whether to use it.

Tools declare `honorsIdempotencyKey` alongside effectfulness, and that flag is what resume
branches on. An honored key means retrying is safe because the external system dedupes, so a
crash between intent and outcome reconciles to exactly-once. An unhonored key means resume
must not blindly retry, so the outcome is recorded as unknown and surfaced to a status-check
hook or a human.

**The limit:** effectful tools that do not honor the key get at-least-once with
unknown-outcome detection, never exactly-once.

**`tool.call.requested` carries the candidate set** where the model constructed one, so a
client-fulfilled result can be checked against what was actually offered.

**The `fulfilledBy` on a tool outcome may carry a `fixture` block** of
`{sourceRunId, sourceToolCallId, matchTier}`, recording where a replayed run's result came
from. It is a documented convention so generic consumers can render replayed runs with no
harness-specific knowledge. This is the payload's own `fulfilledBy`, a `{kind, fixture?}` shape
on the outcome — not the envelope's field of the same name, which names the actor that resolved
a suspended call.

**`tool.call.failed` carries the same `fulfilledBy`, optionally.** A replayed failure does not
complete, so without it a timeout read back from a recording would be indistinguishable on the
eval log from a timeout that happened there. The field is optional and the type's version stays
at 1: a failure written before it existed reads back as "not replayed", which is what it was,
and a failure that really happened leaves it out.

**A `system` fulfilment with no `fixture` block is the harness answering for itself** — a
declared stand-in result, or a failure saying nothing recorded matched. The absence is the
signal, because a stand-in has no recorded call to name and inventing one would be a false
statement in a permanent event.

**`context.state.denied` records rejected operations.** Permission failures, stale removals,
and members outside the offered candidate set. A stale client is a bug worth surfacing, not a
silent no-op.

**Deleting a conversation writes one event, `conversation.deletion.marked`.** It is the first
of the two phases in `event-log.md`: the content is closed to users and to assembly from that
moment, and physical removal waits for every registered reader to fold past it.

**Destruction writes no event, because there is no stream left to write it on.** Deletion
takes the whole conversation, so the stream that would carry "and then it was destroyed" is
one of the things destroyed. What survives is audit's own copy of the mark, in a store built
to outlive the conversation, plus whatever the driver keeps to stop the stream coming back.
A host that needs a durable "these bytes are gone" record wants somewhere tenant-wide to put
it, and no such stream exists. Inventing one to hold a single event would be a bigger change
than the record is worth today.

**The mark carries a `reason`:** `user-request`, `retention`, or `admin`. A person asking, a
policy clock running out, and an operator acting are three different things, and afterwards
the reason is the only thing that tells them apart — the same argument `branch.created`'s
reason won. Who asked is the envelope's `principal`, not a payload field. The vocabulary may
grow, so a reader that meets a reason it does not know still treats the conversation as
deleted.

**The mark carries no range.** It deletes the whole conversation, which is also the unit
blobs are scoped to. Destroying part of a live conversation is partial redaction, and that
gets its own type when it is designed, rather than an optional field here that every reader
would have to guess the meaning of in the meantime.

**The mark freezes the conversation, and that is what lets destruction finish.** After it,
every write through the conversation's writer is refused and no run may start or resume. A
gate that waits for readers to reach the end of a stream never gets there if the stream keeps
growing, so the freeze is not politeness about a deleted conversation — it is the thing that
makes the wait terminate.

**A write refused by the freeze is answered, not evented.** Writing an event onto a
conversation to record that the conversation is closed to writes contradicts itself, and the
record that matters — that it was deleted, and on whose authority — is the mark itself. The
head-touching commands answer the way they answer a stale head, with a rejection the caller
reads. The generic write path has no such result to put one in, so there it throws. A caller
that already treats its write as best-effort, like the `run.status.changed` marker, swallows
that and carries on, which is the right behaviour and needs no change.

---

## Suspension and resume

A client-side tool suspends the run. The sequence is `tool.call.requested`, then
`tool.call.started`, then `run.paused`, and the process may exit.

Resuming needs two things: the current path pointer and the pending call ID. Both are readable
from the log, and the pointer is the most recent `path.moved`. There is no in-memory
continuation, because the loop's position can be rebuilt from the log. Suspension and
crash-resume are one mechanism, not two.

That only holds if the log keeps pace with the loop. Not every write is synchronous.
Durability is required at barriers, in three tiers.

### What a step is

**A step begins when the loop starts assembling context. It ends when the loop begins the next
assembly, or the run completes, fails, cancels, or suspends.** One assembly, one model
exchange, and all the tool activity that response demanded.

This definition is normative, because the tier-2 contract below hangs on it. "A crash loses at
most the current step" means nothing until "step" is pinned down, and implementers who pin it
differently ship different crash semantics.

### The three tiers

**Tier 1 syncs, with no exceptions.** Six things:

- `tool.call.started` for an effectful tool, before the tool executes. A lost intent record
  means an effect happened with no evidence it was attempted, and idempotency reconciliation
  never triggers.
- Any suspending `tool.call.started`, whatever its effectfulness declaration. Handing work to a
  client is an effect on the world. A tab now holds work the log must know exists, or resume
  cannot reconcile the result that comes back.
- A completed model response's `message.appended`, flushed at response completion. The response
  is a paid-for fact the user already read. A crash that loses the buffered record makes resume
  regenerate a different answer to replace one the user saw.
- Everything through `run.paused`, before the process may exit. "Resume reads its position from
  the log" is only true if the position is in the log.
- The signed reasoning block, where the provider requires one, before `run.paused`. A suspended
  turn without its block cannot resume.
- Every conversation-scoped event. These are human-speed and effect-like, so one fsync per user
  action costs nothing.

**Tier 2 batches at step boundaries.** Remaining durable events may buffer within a step and
flush together at its boundary, one fsync per step. A crash loses at most the current step's
tail, and resume redoes only work with no external consequences. The tier-1 list is what makes
that true rather than approximately true.

**Tier 3 never syncs.** Transient events never enter the durable log at all.

The rule those tiers add up to: **the durable log may lag reality by at most the current step,
except at effect boundaries, where it may not lag at all.** Losing a step of pure work is a
nuisance. Losing an effect record is corruption.

So `seq` assignment must be recoverable from the durable log tail. A resumed process continues
the sequence by reading it, never from process memory. Transient events never consume sequence
numbers, so the tail holds every number ever issued and recovery has no gaps to reason about.

### Barriers flush everything before them, in order

Reaching a sync barrier does not write one event. It flushes the buffer through that event and
waits.

**The log on disk is always a gapless prefix of the event sequence.** No event is durable while
an earlier one is not. Otherwise a crash yields an intent record whose causal history is
missing.

This is the write-ahead discipline every database uses. One ordered buffer, one primitive
("flush through seq N and wait"), and the whole durability policy is just where that primitive
gets called. Awaited at effect boundaries, batched at step boundaries. There is no second
mechanism.

### A stream is opened under an epoch

The gapless-prefix property holds per writer, and this system will eventually run two. A run
pauses, the process stalls, a new process resumes, and the old one wakes up still holding its
handle. Both would read the same durable tail and continue from `seq N+1`.

So opening a stream for append mints an epoch, a number that only goes up, recorded durably in
the stream. Every append and flush carries it, and the driver rejects any write under a stale
epoch. Resume takes a fresh epoch before its first append, so the zombie's next write fails and
it halts.

Fencing bounds duplicate appends and sequence corruption. It does not bound duplicate effects.
A zombie that already passed its intent barrier before stalling is the idempotency key's
problem. The two compose, and neither substitutes for the other.

The conformance kit carries the scenario: two live handles, interleaved writes, asserting
stale-epoch rejection and a gapless prefix under the surviving epoch.

### Log streams are per-run

Each run has its own sequence space and its own durable log stream, including each sub-agent
run. So barriers and flush discipline are per-run, and no run's durability waits on a sibling.

The alternative is one shared counter and log across concurrent sub-agents. That would
serialize every effect-boundary fsync across all of them, so parallel agents would run
single-file at exactly the moments that matter.

A flat merged sequence would also record a fiction: a total order over genuinely concurrent
events. Per-run order, plus spawn and completion events, plus `causedBy` records exactly what
is true.

### Three details

1. **Resume is a submission, not a check-then-act.** Resume proposes "continue from node X"
   through the same expected-head mechanism as every other head-touching command. If the user
   forked while suspended, the pointer has moved, the submission is rejected with the actual
   head, and the arriving result is surfaced as belonging to an abandoned branch. There is no
   window between validation and action, because they are one atomic step at the conversation
   writer.
2. **Suspensions expire**, through `tool.call.expired`. Otherwise runs accumulate forever
   waiting on clients that closed the tab.

   **The deadline is a host default that a tool may override.** The host sets one number in run
   config. A tool that knows better states `suspensionTimeoutMs` on its declaration and wins.
   Under both sits a framework fallback, so there is never no answer and a host that configures
   nothing still gets expiry.

   Three layers rather than one, because the two ends want different things. A host wants one
   number it can reason about across every tool it ships. A confirm dialog and a human approval
   that waits for someone to come back from lunch do not want the same deadline, and a single
   global number gives the second one the first one's answer. The declaration already reserved
   the field for exactly this, so no tool anyone has written has to change shape.

3. **Resume reconciles rather than re-executes.** A dangling intent is resolved through the
   `idempotencyKey`: retry with the same key where the tool honors it, unknown-outcome
   surfacing where it does not. "Re-executes nothing" is not achievable from an intent record
   alone.

---

## Concurrency on the head

Two tabs. A human takeover. A suspended run resuming while the user rewinds. All of these are
races on the current-path pointer. Without a rule, who wins is whatever the code accidentally
does, and the two tabs end up believing different things about the conversation.

The rule is optimistic concurrency, nothing fancier. **Every inbound command that moves the
pointer or appends at it carries `expectedHeadNodeId`.** The conversation writer compares
atomically. On a match it applies the command. On a mismatch it rejects and returns the actual
head.

The losing client learns it was stale immediately and refreshes, instead of silently landing a
message on a branch the user just abandoned. There are no locks, so a dead tab can freeze
nothing, and there is no merging. One extra field and one comparison. Each conversation already
has a single writer, so compare-and-move is atomic for free.

Sends carry the field too. "Append a message" in a forked-away tab is a pointer question:
append where? In practice the field is almost always right and nobody notices it exists. It
only speaks when it would have prevented a mess.

Stale-head rejections are returned to the caller as a value, not written to the log as an
event. There is no event type defined for "this command was rejected" yet — adding one is a
bigger design decision than it sounds, better made once there is an audit trail that would
actually read it.

This field is client-visible API, which is why it is settled now. The client surface is the
hardest thing to change, and adding a required field to a shipped command set breaks every
client.

---

## Versioning

The consumer contract is published in
[`packages/events/README.md`](../packages/events/README.md), which is where a consumer reads
it. This section is where the reasoning lives. Change one and change the other.

**Must-ignore, in the public contract from day one.** Consumers ignore unknown event types and
unknown fields. With it, adding a type or an optional field is non-breaking forever. Without
it, every addition is a major version, and additions stop happening. This is the cheapest
decision in the document.

**Consumers dedupe on `id`.** Delivery is at-least-once, and eager echoes arrive ahead of the
durable write, so duplicates are legal and expected. A sink that double-counts on a retry or
an echo has a consumer bug, not a delivery bug.

**Consumers tolerate a dangling `causedBy`.** Cause and effect cross streams, but the no-gaps
guarantee holds only inside one stream. So a pointer to an event that never became durable is
legal, and a consumer must not crash on one. Surface it, because it usually means a tail was
lost.

Concretely: a run crashes and loses its tail. The client, having rendered an eager echo, still
shows an approval request. The approver grants it an hour later, and the `approval.granted`
points back at an event the log never recorded.

**Version per type, not per stream.** A stream-wide schema version means changing one tool
payload forces every consumer to re-certify.

**Two version axes, doing different jobs.** `v` says what shape this payload is. `ev` says
what rules read this record. A new payload field bumps `v` on one type and nothing else. A
change to how the envelope is interpreted bumps `ev` for everything.

**Breaking changes get a `v` bump with a dual-emission window**, at least for the client, since
that is the public surface. In-place bumps are acceptable for internal sinks.

**Persisted events are permanent.** An audit record written this year must be readable by code
that knows only the current version. Never reuse a type name with different semantics.

---

## Still to decide

Each of the three below is deferred rather than unresolved, and each names what would end the
deferral.

**How long historical recipe versions stay runnable.** Reconstruction needs old system
prompts, reducers, renderers, resolvers, and assembly policies to still run. The window length
decides a maintenance cost. The trigger is reconstruction tooling acquiring a customer, which
it may never do — audit is its only candidate, and answering this before then would be paying
maintenance for a capability nobody asked for.

**The extended tag vocabulary.** PII subtypes, compliance categories, per-field tagging. Under
must-ignore, growing the set later is non-breaking, so deferring costs nothing. The trigger is a
host that needs a distinction the five tags cannot express.

**Which usage fields are portable across providers.** Reasoning tokens, cache tiers, and batch
discounts may or may not normalize. This wants a provider survey rather than a guess, and
`packages/anthropic` is the only provider package — a survey of one is not a survey. The trigger
is the second one. `usage.provider` carries the raw object either way, so nothing is lost while
the normalized set settles.

Nothing in this list blocks the event model. Each one shapes tooling or policy, not the
schema.
