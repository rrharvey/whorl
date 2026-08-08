# Agent framework — event taxonomy

Status: **draft — revised after the 2026-08 design review.** Companion to
`observability-and-state-design.md`. Same tagging: `[decided]` is settled, `[proposed]` is a
recommendation not yet accepted, `[open]` needs a call. This revision ratifies the scope
split, per-scope sequencing, head concurrency, pseudonymous identity, reasoning-as-state,
the launch tag set, and nested sub-agent sequences.

**Appendix A of the design doc is now empty.** Its last eight items landed here: the recipe
fields on `context.assembled` and their renames, `slots[]` amortization, the
`context.compacted` payload, the amended barrier tiers with a normative step definition, the
canonical `secret` tombstone, and the unpaired-tool-call deviations. Every one of them is
argued in the design doc and only stated here.

Scope: the envelope, the naming rule, the durability split, the type list, payload conventions, and
versioning. This is the artifact all four sinks project from — §5 of the design doc depends on
it.

---

## Three decisions before enumeration

Enumerating event types is the easy part and the least consequential. Three structural choices
determine everything else: the **envelope**, the **naming rule**, and the **durability split**.
Everything after those is filling in a table.

---

## 1. Envelope `[proposed]`

Every event is envelope + typed payload.

| Field                                                         | Notes                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                          | Unique event ID (ULID or similar)                                                                                                                                                                                                                                            |
| `type`                                                        | The discriminant                                                                                                                                                                                                                                                             |
| `ev`                                                          | `[decided]` Envelope version — which rules read this record (§1b). Distinct from `v`                                                                                                                                                                                         |
| `v`                                                           | Schema version _of this type's payload_, not of the stream and not of the envelope                                                                                                                                                                                           |
| `conversationId`                                              | `[decided]` Required on every event. Previously derivable via `runId`; conversation-scoped events have no `runId`, and this cannot be backfilled                                                                                                                             |
| `seq`                                                         | `[decided]` Monotonic **per scope**, assigned by the single writer at the durable log: per-run when `runId` is present, per-conversation when absent. Durable events only — **transient events do not carry `seq`** (§3)                                                     |
| `ts`                                                          | Wall clock — observational only, never used for ordering                                                                                                                                                                                                                     |
| `traceId`, `runId?`, `parentRunId?`, `stepId?`, `toolCallId?` | The correlation ids (§4). `runId` is optional: absent means the event belongs to the conversation scope (§1a)                                                                                                                                                                |
| `causedBy?`                                                   | Event ID that triggered this one                                                                                                                                                                                                                                             |
| `tenantId`                                                    | From the tenancy decision (§3)                                                                                                                                                                                                                                               |
| `durability`                                                  | `durable` or `transient` — derivable from `type`, but explicit is cheaper for subscribers                                                                                                                                                                                    |
| `initiator`                                                   | `model` \| `user` \| `system` — the _kind_ of actor                                                                                                                                                                                                                          |
| `principal`                                                   | `[decided]` **Pseudonymous**, host-issued identifier for the specific actor — _which_ user, service account, or API key. For model-initiated events, the chain root: the identity on whose behalf the run executes. Raw identities (names, emails, usernames) are prohibited |
| `fulfilledBy?`                                                | Actor that resolved a suspended call — kind plus principal, same shape and same pseudonymity rule                                                                                                                                                                            |

**Deliberately absent:** no redaction flag, no sink hints, no severity. Those are projection
concerns; putting them in the envelope re-couples the sinks the event log exists to decouple. The
redaction primitive lives as field-level tags inside payloads (see `ContentPart`), which also
means it can be designed later without renumbering anything.

`initiator` is load-bearing for audit. A model-initiated tool call and a user-initiated one use
the same plumbing and are different facts; without the field, audit records a call and can't
answer the question it exists to answer. `fulfilledBy` distinguishes a call resolved by a
human from one resolved by a service.

`principal` is what makes §2's attribution chain real rather than aspirational. `[decided]`
`initiator: user` is a category, not a person — in any surface with shared conversations,
human takeover, or approvals, it cannot say _which_ user acted, and an `approval.granted`
that can't name the approver is not an approval record. The framework treats the value as
opaque, exactly as it treats `tenantId`; the host defines identity. This must be an envelope
field from day one: events are permanent, and "who was it" cannot be backfilled.

**Pseudonymity is a contract, not a convention.** `[decided]` Events are permanent; erasure
law is not optional. A raw identity inside an uneditable record is a collision between two
promises. So `principal` must be a pseudonym (`usr_8f3k2`, never an email address), and the
pseudonym-to-person mapping is host-owned, stored _outside_ the event system, and deletable.
Erasure is performed by deleting the mapping — never by editing events. Erasure-by-rewriting
(per-event crypto-shredding, record surgery) is explicitly rejected. It breaks the
records-never-change property everything else leans on. And it buys nothing for the envelope
that the mapping delete does not already cover. Pseudonymization covers the envelope; PII
inside _payloads_ is governed by content tags (§4). Neither substitutes for the other.

**What the mapping delete does not buy.** `[decided]` It severs the envelope's link to a
person. It does not make that person unidentifiable. Retained payload content can name
someone outright, and timestamps plus conversation structure can single someone out by
combination.

So pseudonymized events stay personal data for as long as that content survives. The mapping
delete is one control, with content deletion (design doc, tension 1) and content tags (§4)
carrying the rest. Whether that combination satisfies a given erasure request is a host call
that needs legal review (design doc, open question 24).

### 1b. The envelope carries its own version `[decided]`

An earlier draft said the envelope was fixed for the life of the framework. That is a
statement of intent, not a property anything enforces, and it is the kind of promise that
gets broken once and unfixably.

Most of what it was protecting is already covered: must-ignore makes _adding_ an envelope
field non-breaking forever, so growth needs no version at all. What must-ignore cannot
cover is **reinterpreting a field that already exists** — and this envelope has a live
instance of exactly that risk. Scope is derived from field presence: `runId`
present means run scope, absent means conversation scope. If that inference ever changes,
every consumer silently misreads all of history, and no additive discipline can signal it.
The same applies to `seq` if scopes are ever redefined.

So: `ev`, an integer, on every event. Bumped only when the reading rules change — a field's
meaning shifts, a required field goes away, scope derivation changes. Never bumped for
additions.

The name is short for the same reason `id`, `ts`, `seq`, and `v` are: the envelope spells
out fields that some events carry and abbreviates the ones every event carries and every
consumer reads. `ev` and `v` sit next to each other because they are a pair — envelope
version and payload version — and §7 is where the pairing is explained.

**A reader that meets a version above its own refuses the record.** This is the single
exception to must-ignore, and it is the only reason the field is worth its bytes: a bump
means "old rules cannot safely read this," so parsing on anyway produces confident
nonsense. Unknown _types_ and unknown _fields_ still pass, unchanged.

Cost is a few bytes per event and an integer that should stay at `1` for years. The
asymmetry is the implementation plan's own: a version nobody reads costs almost nothing; a
version missing when it is needed costs every event ever written.

### Run scope and conversation scope `[decided]`

Some events happen while no run is running: a user edits a message while idle, an approver
resolves an approval an hour later, a setting changes between runs, a suspension expires
after the client is gone. These are permanent facts with no run to belong to. Rather than
wrapping them in a synthetic "session run" — fake lifecycle for real events, noise in every
run listing, an unanswerable "when does it end" — the schema tells the truth:

- **Run scope:** `runId` present; `seq` is the run's own counter. `run.*`, `step.*`,
  `model.*`, `tool.*`, `context.assembled`, `context.compacted`, and `guardrail.evaluated`
  are run-scoped only — they are meaningless without a run.
- **Conversation scope:** `runId` absent; `seq` is a per-conversation counter. Eligible
  types: `config.changed`, `approval.*`, `context.state.*`, `branch.created`, `path.moved`,
  `message.appended`, and `tool.call.expired` for suspensions that outlive their run
  (`causedBy` the original `tool.call.started`). Several of these are dual-scope — the scope
  records _when and where_ the fact occurred, the type records _what_ it was.

**No total order across scopes is promised.** Nothing needs one: state is a fold over
tree-path operations, not over `seq`; causality is `causedBy`; `ts` serves humans reading
logs. Each scope is gapless within itself, and each run's scope is independent of its
siblings' (§6).

**The conversation scope has a single writer per conversation.** Head movement
(`path.moved`, `branch.created`) serializes there — see §6a. Conversation-scoped events are
human-speed and effect-like (an edit, an approval decision), so they are **tier-1 sync,
per event** (§6): one fsync per user action costs nothing, and losing "the user approved
this" to a crash is unacceptable.

---

## 2. Naming: `entity.lifecycle`, closed verb set `[proposed]`

Dotted, lowercase, `<entity>.<lifecycle>`. Two reasons for this specific shape:

**Prefix matching is the subscription primitive** — `tool.*`, `*.delta`, `run.*`. That's how
the durability split gets implemented without a second mechanism.

**The verb set is closed and small**: `requested`, `started`, `completed`, `failed`,
`cancelled`, `denied`, `expired`, `appended`, `delta`, `evaluated`, `changed`. The last two
earn their place per the rule below: `evaluated` is a point-in-time check with an outcome in
the payload (replacing the earlier `triggered`, which was outside the set and fired only on
one outcome), and `changed` covers mutations of standing configuration that no lifecycle verb
fits. A new type must reuse an existing verb
or make a case for a new one. Without the rule you get `finished`, `done`, `ended`, and
`complete` all meaning slightly different things, and no consumer can write generic handling.

---

## 3. Durability, and the invariant `[decided]`

Two streams braided: **durable** (stable, low volume) and **transient** (token deltas, partial
arguments). The rule that makes the split work:

> **Every transient event is redundant.** Anything a transient event conveys must appear in a
> later durable event.

This pays for three open questions in the design doc:

- **Backpressure (4)** — coalescing and dropping are legal by construction, no case analysis.
- **Resumability (1)** — the replay window only has to hold durable events, a far smaller
  commitment than replaying token deltas.
- **Sink failure policy (3)** — audit and conversation never subscribe to transient events,
  so their failure semantics never involve high-volume traffic.

**Corollary:** the conversation store builds state from `message.appended`, never by
accumulating deltas.

**Transport follows durability.** `[decided]` Durable events go _through_ the event log —
the single writer assigns `seq` there, and every sink reads from the log. Transient
events bypass the log entirely on a separate non-durable channel to the client projection
(and optionally diagnostics). This is legal precisely because of the redundancy invariant:
transient events are duplicates by construction, so nothing downstream of the log can lose
information. Full topology in the design doc's core premise.

**Transient events are unsequenced globally.** `[decided]` They never consume a `seq`
number — which is what makes both invariants true at once: the durable log has no gaps
because nothing droppable ever took a number, and `seq` recovery from the durable tail
works because the tail contains every number ever issued. Deltas order _locally_: every
delta payload carries `anchorId` (the model request or tool call being streamed) and
`deltaIndex` (0-based, per anchor, gap-free as emitted; gaps observed by a consumer
indicate coalescing or drop, which is legal). Transient events have deliberately no global
ordering — durable events establish which response follows which, and local-only ordering
makes the transient channel structurally useless for state-building, which is a feature.

**Eager echo.** `[decided]` A durable event may additionally be emitted on the transient
channel at creation time, before its durable write — same `id`, same payload. Consumers dedupe
on `id` per the existing contract (§7), so an echo costs clients nothing new to handle, and
it trivially satisfies the redundancy invariant: it _is_ its own later durable event.
Echoes exist so "step started" reaches the client instantly instead of after the batch
flush. **Echoes are provisional:** a crash after echo, before flush, orphans it — the
client heard about an event the durable log never recorded, and resume may redo that work
differently or not at all. Only the durable copy is a fact; clients may render on echoes
but must reconcile on reconnect, exactly as they already must for dropped deltas. Which
events are echoed is emitter policy, not schema (likely `run.started`, `step.started`,
`tool.call.started`; completions coincide with step-boundary flushes anyway). The echo buys
little for _effectful_ `tool.call.started`, which is tier-1 sync regardless — its existence
is not an argument for relaxing the effect barrier.

**Reasoning deltas are redundant with the tree, not with telemetry.** `[decided]` For
providers whose continuation requires signed reasoning blocks (design doc §3), the block is
conversation state: it rides `message.appended` as a provider-bound `ContentPart`, and
`model.reasoning.delta` is redundant with _that_. A host retention knob applies only to the
human-readable observability copy after a turn completes — never to the signed block while
its node exists — and exercising it downgrades `contextIntegrity` for affected steps, since
the exact provider payload can no longer be reconstructed. Whether reasoning is state or
telemetry is provider-specific; the framework supports the stricter case, and providers
where it is mere telemetry simply never populate the slot.

**Interruption does not break the invariant.** `[proposed]` A run cancelled or a response
failed mid-stream has shown the user tokens that would otherwise land in no durable event —
the one case where transient events stop being redundant, and the two records would disagree
about what the user saw. Repair: the terminating durable event (`run.cancelled`,
`model.response.failed`) carries the partial output — and any partial reasoning the
provider makes available — as `ContentPart`s. Bounded by one response's length, not run
length, so the no-unbounded-collections rule holds. The UI can honestly re-show partial
output after a refresh, and audit has a record of text the user actually read.
`[proposed]` The terminating event may also carry the emitted delta count for the
interrupted response, so a client can verify how much of the partial output it actually
displayed — arithmetic instead of vibes.

**The partial output also becomes a tree node, marked `interrupted`.** `[decided]` This
closes question 14. Two arguments force it. "Continue where you stopped" is a normal user
move, and content living only on an event cannot be assembled into context. And the
conversation store builds state from `message.appended` alone, so an event-only home would
make it read `run.cancelled` too, breaking the rule it depends on. The node is excluded from
provider rendering by default and includable by declared assembly policy. The event-payload
copy stays, so audit's record of what the user saw does not depend on tree retention.

---

## 4. Payload rules

### No unbounded collections `[proposed]`

> No event payload may contain a collection whose size grows with the length of the run.

Frameworks routinely ship a fat `turn.start` carrying the entire message history, because it
makes the event self-describing for a consumer joining mid-run. Persisted, that stores every
message once per turn — quadratic. A 100-turn run at 2KB average messages carries ~200KB on the
final turn and ~10MB total to represent 200KB of content, multiplied by every sink that
persists it. Audit is worst: longest retention, least prunable.

The rule is lintable against the type definitions, and it catches the same mistake in its other
disguises — the tool registry serialized into every `step.started`, accumulated usage restated
per event, a full config snapshot on every run event.

**The rule bounds cumulative cost too, not only the size of one event.** `[decided]` A
collection can be small in every event and still be written hundreds of times. Restating
full slot membership on every `context.assembled` is O(steps × slot size) across a session.
That is the same fat payload in cumulative disguise. `slots[]` is the case that forced this,
and the amortization below is its answer.

**What replaces the fat payload.** `context.assembled` carries identity plus proof:

| Field                                                                             | Notes                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `headNodeId`                                                                      | The leaf; the path is recoverable by walking parents                                                                                                                                                                                                                                                        |
| `substitutions[]`                                                                 | Which summaries stood in for which ranges — ordered, non-overlapping `{fromNodeId, toNodeId, summaryNodeId}` (§5, `context.compacted`)                                                                                                                                                                      |
| `deviations[]`                                                                    | What the assembler did that the tree doesn't imply. Drops, truncations, injected retrieval, slot budget evictions, and the two unpaired-tool-call resolutions: a synthesized error result and a dropped call (design doc §5). Recorded so reconstruction _replays_ each decision rather than re-deciding it |
| `slots[]`                                                                         | Active slot members with pins and hashes (§5). Stated in full on membership change, and again at the cadence `slotRestatementSteps` sets                                                                                                                                                                    |
| `slotsHash`, `slotsSeq`                                                           | Written instead of `slots[]` when membership has not changed. `slotsSeq` is the `seq` of the event carrying the last full statement                                                                                                                                                                         |
| `systemPromptVersion`, `toolSchemaVersions`, `guardrailPolicyId`, sampling params | Explainability inputs (§2)                                                                                                                                                                                                                                                                                  |
| `assemblyPolicyId`, `assemblyPolicyVersion`, `reducerVersion`                     | Which assembly policy ran, and under which reducers. The id names which policy it was. The version names how that policy behaved                                                                                                                                                                            |
| `rendererVersion`, `resolverVersions[]`, `budgetEstimatorVersion?`                | The rest of the recipe — any code whose output enters the payload. `budgetEstimatorVersion` is required whenever budgeting is size-based. Resolver outputs are hash-verified against pinned member hashes at every assembly (design doc §5)                                                                 |
| `placementPolicy`, `slotOrderingVersions`, `slotRestatementSteps`                 | Declared configuration that changes the rendered bytes or the record's shape. `placementPolicy` is `substitute` \| `supersede`, default `substitute` (design doc §5)                                                                                                                                        |
| `rngSeed?`                                                                        | The only entropy assembly may read. A policy that samples takes its seed from here, so reconstruction produces the same selection                                                                                                                                                                           |
| `proposalHookVersions[]?`                                                         | Which proposal-phase hooks ran. Optional, and an explainability input only — their _outputs_ are already recorded as operations                                                                                                                                                                             |
| `assembledAt`                                                                     | The clock value used during assembly. If the current date/time enters the prompt in any form, it must come from this field — reading the wall clock inside assembly breaks reconstruction                                                                                                                   |
| `renderedHash`                                                                    | Hash of the exact provider payload sent                                                                                                                                                                                                                                                                     |
| `contextIntegrity`                                                                | `reconstructible` \| `snapshot-only`                                                                                                                                                                                                                                                                        |

`deviations[]` and `substitutions[]` are bounded by assembler divergence and compaction
activity rather than run length. `slots[]` is bounded by slot count within one event, and by
the amortization below across a session.

**Recipe fields are named after roles, not after one way of filling them.** `[decided]` Four
were renamed for this: `systemPromptVersion`, `assemblyPolicyVersion`, `rendererVersion`, and
`budgetEstimatorVersion`. A host that fills a role differently reads a specific name as
inapplicable, and the recipe loses the record. A host that builds its system prompt in code
has no template, but something still produced the prompt. `rendererVersion` also shares a
stem with `renderedHash`, which names the thing it produced.

**`deviations[]` obliges assembly to decide first and render second.** `[decided]` Live
assembly and reconstruction have to produce identical bytes, which is a classic
silent-divergence generator. So a decision phase records the deviations, and a render phase
produces the payload by consuming what was recorded. Reconstruction runs that same render
phase over the same records. One render path, shared, so drift between what we did and what
we say we did is structurally impossible rather than carefully avoided. Design doc §4a
argues it.

**Amortizing `slots[]`.** `[decided]` A full `slots[]` statement goes on every membership
change, and again every N steps. In between, the event carries `slotsHash` and `slotsSeq`
instead. Those name the content and the event holding the last full statement.

The periodic restatement is what keeps the pointer cheap to follow. Without it, a reader
joining mid-stream walks back to the first step of the run to resolve a hash.

`slotsSeq` is a `seq` rather than an event `id`. A reader folding forward already tracks
`seq`, so following the pointer is a read at a known position in the same stream. An `id`
would need an index to resolve.

N is host policy, because hosts differ by orders of magnitude in slot count. It rides the
recipe as `slotRestatementSteps`, so a reader knows how far back a hash may point.

The cost is taken knowingly. Reconstruction accepts a one-hop join, where the rest of this
design says "one record, no joins". One hop, and no further.

`renderedHash` is what turns "we didn't store it" into "we can prove what it was."
Reconstruct later, hash, compare. A match proves the reconstruction is the exact input the
model received; a mismatch surfaces drift instead of silently reporting a plausible wrong
answer. That is a stronger property than storing the snapshot — a stored blob tells you what
something claimed was sent.

**Reconstruction has three outcomes, not two.** `[proposed]` _Match_, _mismatch_ (real
drift), and _inputs unavailable_ — pinned blobs deleted by a tenant cascade, or a recipe
version outside the support window. `contextIntegrity: reconstructible` is a statement about
write time; deletion can falsify it later, and tooling must report that as "can't try," never
as tampering.

**Reconstruction is promised for a support window, not forever.** `[open]` Every historical
system prompt, reducer, resolver, assembly policy, and renderer version must remain
_runnable_ for reconstruction to work, which is a real maintenance cost. Proposed: guarantee
reconstruction within a declared window; beyond it, the sampled-capture escape hatch is the
fallback. Window length is a host policy call.

The budget estimator is not on that list. Evictions are recorded in `deviations[]`, so
reconstruction replays the decision rather than re-deciding it. Nobody has to keep an old
tokenizer library runnable to reconstruct a payload. `budgetEstimatorVersion` answers "why
did it drop that message", which is a debugging question rather than a correctness one.

**Escape hatch.** Full capture stays available for regulated actions and error cases: sampled
rather than universal, stored as a `ref` (never inline), and deduped at message level rather
than payload level, since content-addressing does nothing when each snapshot is a strictly
longer string than the last.

### `ContentPart` `[proposed]`

One type wherever content appears — message body, tool arguments, tool result:

```
ContentPart =
  | { kind: "inline", data, mediaType, bytes, hash, tags[] }
  | { kind: "ref",    uri,  mediaType, bytes, hash, tags[], preview? }
```

Three properties matter more than the exact shape:

1. **Metadata is identical across variants and never optional.** `bytes`, `hash`, `mediaType`,
   `tags` let audit record proof, diagnostics record shape, and the client projection decide
   whether to resolve — all without touching the blob store.
2. **Inline is a materialized reference, not a different thing.** The size threshold is host
   policy, not schema; it can move in a point release. Modeling inline and ref as different
   fields or types bakes the threshold into the public contract permanently.
3. **Consumers branch once, in a resolver**, not everywhere content is touched.

**Write ordering: blob first, event second.** Blob-then-crash leaves an orphan — invisible,
GC-able, harmless. Event-then-crash leaves an event referencing content that doesn't exist, and
nothing records what it was supposed to be. Same asymmetry as write-ahead intent (§2), one
level down.

**Blobs are immutable and content-addressed.** A mutable reference means an event's meaning
changes after the fact. Content addressing also hands audit its tamper-evidence for free — the
hash in the event _is_ the proof.

**Blob addresses are tenant-scoped; encryption is optional.** `[proposed]` Dedup happens
within a tenant, never across. A shared address space leaks existence — a tenant can learn
that content exists elsewhere from dedup behavior alone, encryption or no encryption — so
the addressing scope is a schema decision, per the tenancy rule. Encryption of blob content
is host policy: when enabled per tenant, address by plaintext hash and encrypt at rest, so
the hash in the event still proves content and within-tenant dedup still works.

**Two kinds of hashes: plain for machinery, keyed for what outlives deletion.** `[decided]`
Hashes used for content addressing, dedup, and reconstruction verification (`renderedHash`,
blob addresses) are plain content hashes, because that is how the machinery works. Plain
hashes are not a privacy control. Guessing what one pointed at after a deletion is
impractical only if the content had length and variety, which nothing enforces.

Hashes retained in the _audit projection_ past content deletion are keyed (HMAC, host-held
key). A plain hash of short, guessable content — an email address — can be reversed by
hashing candidate guesses, and can itself constitute personal data. A keyed hash of deleted
content proves integrity to the key-holder and resists guessing by anyone without the key.
So audit's tamper-evidence survives erasure without becoming a guessing tool.

Two limits on the keyed hash. It is still a stable correlator, so equal hashes mean equal
content to anyone holding two records. And it protects nothing once the key leaks, so key
rotation and destruction are host policy these documents do not settle.

**Untagged means restricted.** `[decided]` The extended tag vocabulary is deferred, but
events persisted before it ships are permanent — so the meaning of _absent_ tags must be
fixed now. Default-deny: content without tags is treated as sensitive by every projection
until a tag says otherwise. The asymmetry decides it — treating untagged as unrestricted
retroactively leaks every pre-tag event to the least trusted consumers, and permanence makes
that unfixable; treating it as restricted merely over-redacts old data.

**A minimal launch vocabulary ships with the framework.** `[decided]` Default-deny with no
tags at all cannot render a conversation — the user's own screen would refuse the user's
own message — and the predictable workaround is hard-coded per-type exceptions that erode
the rule into folklore. So five tags exist from the first persisted event:

| Tag            | Meaning                                                 |
| -------------- | ------------------------------------------------------- |
| `user-content` | The user's own words and uploads                        |
| `model-output` | Text the model produced for the user                    |
| `internal`     | Reasoning, system prompts, scaffolding                  |
| `tool-io`      | Tool arguments and results                              |
| `secret`       | Credential-shaped content — **drop-at-emit**, see below |

Three properties matter more than the names. **The framework applies baseline tags
mechanically at emit** — a user message _is_ `user-content`, a reasoning block _is_
`internal`; tagging cannot depend on hosts remembering, or it is the honor system the
reducer decision refused. Hosts may refine toward _more_ restrictive, never less. **Tags
state what content is, never who may see it** — `internal`, not `hide-from-client`. The
visibility decision is per-sink resolution policy, changeable next quarter; the tag is
stamped into a permanent event and must not freeze today's audience list into it.
**`secret` means drop-at-emit:** a secret-tagged part persists metadata and keyed hash only
— the data is discarded before the event is written. The event honestly records _that_ a
credential-shaped thing was there (audit keeps sizes and proof); the value never enters the
log, so backups, retention windows, and deletion cascades have nothing to leak. Applied by
declaration (a tool marks its result — e.g. a provisioning tool whose job is minting a
credential) or by host-supplied detection for pasted credentials — best-effort, and
honestly so: the architecture rule that secrets never transit the model (design doc §5)
prevents the systematic flow, drop-at-emit contains the declared cases, heuristics catch
some accidents, and nothing pretends to catch them all. The extended vocabulary — PII
subtypes, compliance categories, per-field tagging — remains `[open]`; under must-ignore,
growing it later is non-breaking.

**Assembly renders a framework-canonical tombstone where a secret was.** `[decided]` The
transcript node is permanent, the value is gone, and the model will see _something_ at that
position. That something states kind, media type, and byte count.
`[secret removed: text/plain, 41 bytes]` is the spirit of it.

Fixed rather than host-variable, for one reason. The tombstone is deterministic, so
`renderedHash` covers it like everything else in the payload. Let a host choose the wording
and reconstruction of any conversation containing a secret becomes host-specific.

This is the one exception to the tombstone rule in design doc §5, where a marker left in
place of removed slot content is host policy.

**`preview`** is first-N-characters, explicitly debug-only, never legal to build state from. It
keeps a log file readable during development without reintroducing the coupling.

**Resolution is a projection decision, not a storage one.** Each sink declares what it may
resolve and how much it inlines — the same mechanism as redaction, which collapses design-doc
question 5 into this type. Per sink: conversation resolves lazily at assembly; audit wants hash
and reference and explicitly _not_ content; client inlines text and references binary;
diagnostics wants neither.

Consequence to state out loud: audit gets proof of content, not content. If a user deletes a
conversation the blobs go and audit's references stop resolving. Intended — but anyone
expecting to read message text out of an audit record in three years needs to know now.

---

## 5. The type list `[proposed]`

| Entity        | Events                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run           | `run.started`, `run.completed`, `run.failed`, `run.cancelled`, `run.paused`, `run.resumed`                                                             |
| Step          | `step.started`, `step.completed`, `step.failed`                                                                                                        |
| Context       | `context.assembled`, `context.compacted`                                                                                                               |
| Context state | `context.state.appended`, `context.state.denied`                                                                                                       |
| Model         | `model.request.started`, `model.response.completed`, `model.response.failed`                                                                           |
| Message       | `message.appended`                                                                                                                                     |
| Tree          | `branch.created`, `path.moved`                                                                                                                         |
| Tool          | `tool.call.requested`, `tool.call.authorized`, `tool.call.denied`, `tool.call.started`, `tool.call.completed`, `tool.call.failed`, `tool.call.expired` |
| Guardrail     | `guardrail.evaluated`                                                                                                                                  |
| Config        | `config.changed`                                                                                                                                       |
| Approval      | `approval.requested`, `approval.granted`, `approval.denied`, `approval.expired`                                                                        |
| _Transient_   | `model.output.delta`, `model.reasoning.delta`, `tool.arguments.delta` — each carries `anchorId` + `deltaIndex` (§3) and no `seq`                       |

Notes on the list:

**Scope eligibility is part of the spec, not the emitter's mood.** `[decided]` Config,
Approval, Context state, Tree, and Message types may appear on the conversation scope
(§1a); Run, Step, Context, Model, Tool, and Guardrail types are run-scoped only — with the
single exception of `tool.call.expired` for suspensions whose run is gone. A fact that
outlives the run — a setting change, say — is a conversation fact even if a run happened to
be executing when it occurred.

**Assistant `message.appended` may carry provider-bound parts.** `[decided]` Where the
provider's continuation requires signed reasoning blocks, the block is stored verbatim on
the message node as an opaque, blob-ref'd, `internal`-tagged `ContentPart` (design doc §3).

**`context.assembled` is where §2's explainability inputs land** — one event per step, so
audit's reconstruction is a single record rather than a join across five.

**`context.compacted` carries ranged substitutions, not a single node.** `[decided]` The
payload is `substitutions[]`, an ordered list of non-overlapping
`{fromNodeId, toNodeId, summaryNodeId}` ranges. It also names the `runId` of the sub-run that
produced the summaries.

One node id can represent exactly one summary standing in for one prefix, which is the shape
of a demo. An eight-hour coding session is compacted repeatedly, partially, and
hierarchically. The list is bounded by compaction activity rather than run length, so §4's
rule still holds.

The `runId` is there because summarization is a model call and runs as one. It is
nondeterministic, token-costed, and failable, so its spend is metered and its failures are
evented like any other run's. Design doc §3 argues both halves.

**The tree's structure is evented.** `[proposed]` Edits, regenerations, retries, and forks
are `branch.created`; moving the current-path pointer is `path.moved`. Both carry `initiator`.
`message.appended` carries a `parentNodeId` so it places the message in the tree rather than
implying a flat list. Without these, the current path is state that changes with no record —
resume can't find it in the log, resume validation has nothing to check against, and audit
can't answer "the user edited this message and regenerated."

**`message.appended` moves the head.** `[decided]` A send at the current head writes one
event. It is not a `message.appended` chased by a `path.moved` that says the obvious.
`path.moved` is for a move that appends nothing. That means a rewind, or a switch between two
branches that both already have messages. A fold written in another language has to know this
rule, which is why it is written here and not left to the reference implementation.

Its payload is `{fromNodeId?, toNodeId}`. The `fromNodeId` is derivable by folding, and it is
carried anyway under §4's one-record rule. Audit reads "moved from X to Y" off the single
record rather than joining. It is absent when the conversation had no head yet.

**`branch.created` carries a `reason`.** `[decided]` One of `edit`, `regenerate`, `retry`, or
`fork`. The four moves are the same write, so the reason is the only thing that tells them
apart afterwards. It is what audit reads to answer the question above. The vocabulary may
grow, so a reader that meets a reason it does not know keeps the fork point rather than
dropping it.

**`guardrail.evaluated` records allow _and_ deny.** `[proposed]` Outcome (`allowed` \|
`blocked`) lives in the payload, subsuming the earlier `guardrail.triggered` — a block is one
outcome of an evaluation, not a separate entity. This is what makes §2's "authorization
decisions, allow _and_ deny" recordable: a security review asks for proof the check ran, and
an event that only fires on block cannot provide it.

**`config.changed` carries mid-flight configuration changes.** `[proposed]` §2's audit
candidate list includes configuration changes; without a type they were unrepresentable. A
run behaving differently because a setting flipped is exactly what audit exists to catch.

**`approval.*` and `tool.call.authorized` are sequential, not synonyms.** `[proposed]`
Approval events record the human or policy decision process; `tool.call.authorized` records
the framework acting on its outcome, linked via `causedBy`. Audit reads the approval events
for _who decided_ and the authorization event for _what the framework then did_.

**Sub-agents get no types of their own.** A sub-agent is `run.started` with `parentRunId` set.
A parallel vocabulary would need maintaining in lockstep forever. `[decided]` Each
sub-agent run has its own `seq` space and its own durable log stream (§6); children are
discovered by index on `parentRunId`, never by scanning payloads. The delegating event in
the parent's stream (the `tool.call.*` or step event that spawned the child) is the causal
anchor, and the child's `run.started` points back via `causedBy` + `parentRunId`. Replay
tooling interleaves child streams between spawn and completion — which is also the honest
display for genuinely concurrent children.

**There is no generic `error` event.** Errors are a payload shape on `*.failed`, keeping the
failure attached to the thing that failed. A standalone error type becomes the dumping ground
for everything nobody modeled.

**`tool.call.started` is the write-ahead intent record.** Naming it narrows design-doc question
3 from a policy debate to an implementable condition: halt when a durable write of
`tool.call.started` fails for a tool declared effectful.

**Every `tool.call.started` carries an `idempotencyKey`.** `[proposed]` Generated by the
framework before execution, written into the intent record, passed to the tool. Always present —
no per-tool conditionality at emit time; the tool implementer decides whether to use it. Tools
declare `honorsIdempotencyKey` alongside effectfulness, and that flag is what resume branches
on: an honored key means retrying with the same key is safe (the external system dedupes), so
a crash between intent and outcome reconciles to exactly-once. An unhonored key means resume
must not blindly retry — the outcome is recorded as unknown and surfaced to a status-check
hook or a human. **Documented limitation:** effectful tools that do not honor the key get
at-least-once with unknown-outcome detection, never exactly-once. The framework cannot
manufacture idempotency the external system doesn't offer; it can only detect and surface the
gap.

**`tool.call.requested` carries the candidate set** where the model constructed one, so a
client-fulfilled result can be validated against what was actually offered (§5).

**`context.state.denied`** records rejected operations — permission failures, stale removals,
members outside the offered candidate set. A stale client is a bug worth surfacing, not a
silent no-op.

---

## 6. Suspension and resume `[proposed]`

A client-side tool suspends the run: `tool.call.requested` → `tool.call.started` →
`run.paused`, and the process may exit. Resumption needs only the current path pointer and the
pending call ID — both readable from the log (the pointer is the most recent `path.moved`);
there is no in-memory continuation, because the loop's position is reconstructible from the
log. Suspension and crash-resume are one mechanism, not two.

**The durability contract this buys, stated so it can't be optimized away.** `[proposed]`
"Position reconstructible from the log" is only true if the log keeps pace with the loop.
Not every write is synchronous — durability is required at barriers, in three tiers.

First, what a step is, because tier 2 below is stated in terms of it. `[decided]` **A step
begins when the loop starts assembling context. It ends when the loop begins the next
assembly, or the run completes, fails, cancels, or suspends.** One assembly, one model
exchange, and all the tool activity that response demanded, inclusive.

The definition is normative because the whole tier-2 contract hangs on it. "A crash loses at
most the current step" means nothing until "step" is pinned down, and implementers who pin
it differently ship different crash semantics.

The tiers:

1. **Sync, no exceptions.** `[decided]` Six things:
   - `tool.call.started` for an effectful tool, before the tool executes. A lost intent
     record means an effect happened with no evidence it was attempted, and idempotency
     reconciliation never triggers.
   - Any _suspending_ `tool.call.started`, whatever its effectfulness declaration. Handing
     work to a client is an effect on the world. A tab now holds work the durable log must
     know exists, or resume cannot reconcile the result that comes back.
   - A completed model response's `message.appended`, flushed at response completion. The
     response is a paid-for fact the user already streamed and read. A crash that loses the
     buffered record makes resume silently regenerate a _different_ answer to replace one
     the user saw.
   - Everything through `run.paused`, before the process may exit. "Resume reads its
     position from the log" is only true if the position is in the log.
   - The signed reasoning block, where the provider's continuation requires one (§3),
     before `run.paused`. A suspended turn without its block is unresumable.
   - Every conversation-scoped event (§1a). Human-speed and effect-like, so one fsync per
     user action costs nothing.
2. **Batched at step boundaries:** remaining durable events may buffer within a step and
   flush together at its boundary (group commit — one fsync per step). A crash loses at most
   the current step's tail, and resume redoes only work with no external consequences. The
   tier-1 list above is what makes that true rather than approximately true.
3. **Never sync:** transient events — they never enter the durable log at all (§3).

Two of those cost an fsync the earlier draft did not charge for: one per model response, one
per suspension. Both are dwarfed by the latency of what they record.

Invariant: _the durable log may lag reality by at most the current step, except at effect
boundaries, where it may not lag at all._ Losing a step of pure work is a nuisance; losing an
effect record is corruption. Corollary: `seq` assignment must be recoverable from the durable
log tail — a resumed process continues the sequence by reading it, never from process
memory. Transient events never consume sequence numbers (§3), so the durable tail contains
every number ever issued — recovery has no gaps to reason about.

**A barrier flushes everything before it, in order.** `[proposed]` Reaching a sync barrier
does not write one event — it flushes the buffer through that event and waits. Durable-log
invariant: the log on disk is always a gapless prefix of the event sequence; no event is
durable while an earlier one is not. Otherwise a crash yields an intent record whose causal
history is missing. This is the write-ahead-log discipline every database uses: one ordered
buffer, one primitive ("flush through seq N and wait"), and the whole durability policy is
just where that primitive is called — awaited at effect boundaries, batched at step
boundaries. There is no second mechanism.

**The driver contract: a stream is opened under an epoch.** `[decided]` The gapless-prefix
property holds per _writer_, and this system will eventually run two. A run pauses, the
process stalls, a new process resumes, and the old one wakes up still holding its handle.
Both would read the same durable tail and continue from `seq N+1`.

So opening a stream for append mints a monotonic epoch, recorded durably in the stream. Every
append and flush carries it, and the driver rejects any write under a stale epoch. Resume
acquires a fresh epoch before its first append, so the zombie's next write fails and it
halts.

Fencing bounds duplicate appends and sequence corruption. It does not bound duplicate
_effects_: a zombie that already passed its intent barrier before stalling is the idempotency
key's problem. The two compose, and neither substitutes for the other. The conformance kit
carries the scenario — two live handles, interleaved writes, asserting stale-epoch rejection
and a gapless prefix under the surviving epoch.

**Log streams are per-run, and that is a performance decision.** `[decided]` Each run —
including each sub-agent run — has its own sequence space and its own durable log stream,
so barriers and flush discipline are per-run and no run's durability ever waits on a
sibling. The alternative (one shared counter and log across concurrent sub-agents) would
serialize every effect-boundary fsync across all of them — parallel agents running
single-file at exactly the moments that matter. This paragraph exists so nobody
"simplifies" the per-run streams away later. It also closes open question 11: a flat
merged sequence would additionally record a fiction — a total order over genuinely
concurrent events — where per-run order plus spawn/completion events plus `causedBy`
records exactly what is true.

Three details:

1. **Resume is a submission, not a check-then-act.** `[decided]` Resume proposes
   "continue from node X" through the same expected-head mechanism as every other
   head-touching command (§6a). If the user forked while suspended, the pointer has moved,
   the submission is rejected with the actual head, and the arriving result is surfaced as
   belonging to an abandoned branch rather than grafted onto the new one. There is no
   window between validation and action, because they are one atomic step at the
   conversation writer.
2. **Suspensions expire** (`tool.call.expired`), or runs accumulate forever waiting on clients
   that closed the tab. `[open]` — timeout policy, and whether it is per-tool.
3. **Resume reconciles rather than re-executes.** A dangling intent is resolved via the
   `idempotencyKey` (§5): retry-with-same-key where the tool honors it, unknown-outcome
   surfacing where it doesn't. This is what closes cross-cutting tension 2 — "re-executes
   nothing" is not achievable from an intent record alone.

---

## 6a. Concurrency on the head `[decided]`

Two tabs, a human takeover, a suspended run resuming while the user rewinds — the design
doc lists the collisions itself. All of them are races on the current-path pointer, and
without a rule, who wins is whatever the code accidentally does — with the two tabs left
believing different things about the conversation.

The rule is optimistic concurrency, nothing fancier: **every inbound command that moves the
pointer or appends at it carries `expectedHeadNodeId`.** The conversation writer (§1a)
compares atomically — match, apply; mismatch, reject with the actual head. The losing
client learns it was stale immediately and refreshes, instead of silently landing a message
on a branch the user just abandoned. No locks (a dead tab can freeze nothing), no merging,
one extra field and one comparison. Because the conversation scope already has a single
writer per conversation, compare-and-move is atomic for free.

Sends carry the field too — "append a message" in a forked-away tab _is_ a pointer question
("append where?"). In practice the field is almost always right and nobody notices it
exists; it only speaks when it would have prevented a mess.

`[proposed]` Stale-head rejections are evented — the same "a recorded no" family as
`context.state.denied` — so audit can see that a client tried and was refused.

This field is client-visible API, which is why it is decided now: the design doc's own §1
names the client surface as the hardest thing to change, and adding a required field to a
shipped command set breaks every client.

---

## 7. Versioning `[proposed]`

This section argues the consumer contract. The contract itself is published in
[`packages/events/README.md`](../packages/events/README.md), which is where a consumer
reads it. Change one and change the other.

**Must-ignore, written into the public contract on day one.** Consumers must ignore unknown
event types and unknown fields. With it, adding a type or an optional field is non-breaking
forever. Without it, every addition is a major version and additions stop happening. This is
the single cheapest decision in the document.

**Consumers dedupe on `id`.** `[decided]` Delivery is at-least-once, and eager echoes (§3)
deliver a durable event's copy ahead of its durable write, so duplicates are legal and
expected; the event `id` is the dedup key, and treating it as such is part of the consumer
contract. Transient-channel copies are provisional — only the durable copy is a fact. A sink
that double-counts on a retry or an echo is a consumer bug, not a delivery bug.

**Consumers tolerate a dangling `causedBy`.** `[decided]` The third promise, alongside
must-ignore and dedupe-on-`id`. Cause and effect cross streams, but the no-gaps guarantee
holds only inside one stream, so a pointer to an event that never became durable is legal. A
consumer must not crash on one. It is worth surfacing, because it usually means a tail was
lost.

**Version per type, not per stream.** A stream-wide schema version means changing one tool
payload forces every consumer to re-certify.

**Two version axes, and they do different jobs.** `[decided]` `v` says what shape _this
payload_ is; `ev` (§1b) says what rules read _this record_. A new payload field bumps `v` on
one type and nothing else. A change to how the envelope is interpreted bumps `ev` for
everything. Neither is a stream version, and nothing has one.

**Breaking changes get a `v` bump with a dual-emission window**, at least for the client, since
that is the public surface. In-place bumps are acceptable for internal sinks.

**Persisted events are permanent.** An audit record written this year must be readable by code
that knows only the current version. Never reuse a type name with different semantics.

---

## Open questions

| #   | Question                                                                                                                                                            | Status                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11  | Sub-agent sequence space                                                                                                                                            | **Closed — nested.** Each run has its own `seq` space and durable log stream (§6); replay tooling interleaves via spawn/completion events and `causedBy` |
| 12  | Suspension timeout policy — global, per-tool, or host-configured?                                                                                                   | Open — blocks tool contract                                                                                                                              |
| 13  | Reconstruction support window — how long must historical recipe versions (system prompts, reducers, renderers, resolvers, **and assembly policies**) stay runnable? | Open — blocks reconstruction tooling, release process                                                                                                    |
| 14  | Interrupted partial output: tree node marked _interrupted_, or event payload only?                                                                                  | **Closed — tree node.** Marked `interrupted`, excluded from provider rendering by default (§3); the event-payload copy is retained                       |

Continues the numbering in the design doc. With 11 and 14 closed, nothing in the event model
is blocking. 12 and 13 shape tooling and policy, not the schema.
