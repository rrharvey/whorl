# Agent framework — observability and state design

Status: **draft — third revision (2026-08), production-hardening pass.** Items marked
`[decided]` are settled; `[proposed]` is a recommendation not yet accepted; `[open]` needs a
call. The second revision ratified the log-first topology, eager echoes, head concurrency,
pseudonymous identity, reasoning-as-state, the secrets rule, the launch tag set, and the
resolver contract. **This revision ratifies:** assembly-policy ownership and the zero-code
floor, the proposal phase, the resolver verification schedule, declared slot ordering,
ranged compaction and summarization-as-run, placement policy as a recipe field, the
expanded barrier set and the definition of a step, writer fencing, dangling-causality
tolerance, two-phase deletion against projection checkpoints, audit scope as a projection
filter, estimator-keyed budget counts, the renderer-side tool-call pairing rule, the recipe
field renames, and (via the companion) the interrupted-output node. Companion-document deltas these imply are
listed in Appendix A pending fold-in.

Scope: the four cross-cutting subsystems — client events, auditing, conversation storage,
diagnostics — plus (§5) conversation state and context assembly. Not covered here: the agent loop
itself, tool invocation, model adapters, packaging. The event taxonomy is a companion document.

---

## Core premise

All four subsystems are **consumers of the same thing**: an ordered record of what happened
during a run. The framework builds one event log and four projections over it, rather than four
independent mechanisms that each reach into the agent loop separately.

The failure mode this avoids: conversation history, the UI stream, and the trace all
disagreeing about what happened, because each was written by different code at a different
point in the loop.

```
                     Agent run
                    /         \
     durable events           transient events
           |                  (deltas, echoes)
    Durable event log                |
    (single writer per epoch,        |
     source of truth)                |
           |                         |
   +-------+-------+---------+       |
   |       |       |         |       |
 Audit  Conversation  Diagnostics  Client stream
 append-only  canonical  sampled   lossy, live
                                   (reads log + transient channel)
```

`[decided]` **Log-first, two kinds of event; there is no bus separate from these.** Durable events
are written to the durable event log by a single writer; every sink is a reader of the log,
directly or by tailing it. Transient events bypass the log entirely on a separate
non-durable channel to the client projection (and optionally diagnostics) — legal by the
redundancy invariant (taxonomy §3), since every transient event is a duplicate by
construction. This pins down what "the bus," "the event log," and "the audit trail" are to
each other: the log is the source, fan-out is reading the log, and audit is one downstream
projection like any other. Consequences: `seq` assignment and ordering live in exactly one
place; write-ahead durability is a property of the log itself, not of a favored
subscriber; and the only failure that can halt a run is a log barrier failure — no _sink_
being down ever does (§2, tension 4). Cost, stated honestly: a durable event reaches the
client after its durable write, not before — which is what eager echoes exist for.
"Single writer" is now enforced, not assumed: the writer holds an epoch, and the driver
rejects writes from any stale epoch (§4a).

`[decided]` **Eager echo.** A durable event may additionally be sent down the transient
channel at creation time, before its durable write — same `id`, same payload, deduped by
consumers under the existing contract (taxonomy §7). Clients get instant "step started"
feedback. Echoes are provisional: a crash after echo, before flush, orphans one, and only
the durable copy is ever a fact — clients render on echoes and reconcile on reconnect,
exactly as they already must for dropped deltas. Full semantics in taxonomy §3.

`[decided]` **Log retention and the authority handoff.** The conversation store is a
projection _while the log is retained_, and becomes independently authoritative when the
log ages out or deletion cascades punch holes in it. Rule: log retention ≥ max(resume
window, reconstruction support window); beyond that, projections stand on their own. This
sentence exists because it silently determines backup policy and what "rebuild from the
log" can ever promise — and, since audit scope is now a projection filter (§2), it also
bounds how far back a _widened_ filter can reach.

`[proposed]` **Log access is a security boundary.** Because redaction happens at the
projections, the raw log carries fully raw content — system prompts, PII, cross-tenant
data. A reader attached directly to the log bypasses every redaction rule, since those
rules all live one layer downstream. Rule: new consumers go through an existing projection
or get a security review; ad-hoc debug or analytics taps on the raw log are prohibited.

## The four sinks compared

Every design question in this document resolves to one of four axes.

|                   | Fidelity             | Retention            | Redaction                         | Delivery guarantee      |
| ----------------- | -------------------- | -------------------- | --------------------------------- | ----------------------- |
| **Client stream** | Partial, coalescible | Ephemeral            | Heaviest — least trusted consumer | At-most-once acceptable |
| **Audit trail**   | Structured subset    | Longest / regulatory | Minimal, but content by reference | At-least-once, durable  |
| **Conversation**  | Canonical, complete  | User-controlled      | Tenant-scoped                     | Idempotent, crash-safe  |
| **Diagnostics**   | Sampled              | Short                | Payload-tagged                    | Best effort             |

The topology must support all four guarantees independently. Forcing the strictest
guarantee on every sink makes diagnostics expensive; forcing the loosest makes audit unusable —
which is what the log-first split delivers: durability lives at the log, and each reader
takes exactly the guarantee it needs.

---

## 1. Events to the client

This is the hardest surface to change later — it's the public API.

### Two kinds of event `[proposed]`

Two streams braided together:

- **Durable events** — step began, tool called, run finished. Stable, low volume, cheap.
- **Transient events** — token deltas, partial tool arguments. High volume, optional.

Consumers subscribe to one without the other. A CLI wants both; a dashboard wants only the
first. Emitting them as one undifferentiated stream forces every consumer to pay for the
most expensive case.

### Resumability `[open]` — but the event model no longer blocks it

Can a client that drops mid-run reconnect and catch up? The taxonomy now supplies the
prerequisites either way: per-scope monotonic `seq`, a durable log to replay from,
and echoes/deltas that are legal to lose. What remains open is the product and transport
call — replay-window length and transport choice. Note the design already leans yes (the
durability split and replay-window discussion assume it), so deciding "no" should be done
on purpose, not by drift.

### Redaction boundary `[proposed]`

The client is the least trusted consumer: system prompts, raw tool arguments, internal
reasoning, and cross-tenant data must not reach it by default. Redaction happens **at the
projection**, never at the source — redacting at the source poisons every other sink.
Concretely, with the launch tag vocabulary (taxonomy §4): the client projection resolves
`user-content` and `model-output` by default; `internal`, `tool-io`, and untagged content
require explicit host policy; `secret` resolves nowhere, for anyone.

### Backpressure `[open]`

When the client is slower than the model: buffer, coalesce, or drop? Whatever is chosen must
apply _only_ to the client projection, never to audit or conversation. Largely answered by
the redundancy invariant — coalescing and dropping transient events (echoes included) is legal
by construction; what remains is client-projection tuning, not a design question.

### Also unresolved `[open]`

Multiple simultaneous consumers of one run (multi-tab, human takeover, supervisor view).
The _write-side_ races these create are settled by expected-head concurrency (§5, taxonomy
§6a) and, one layer down, by writer fencing (§4a); what remains open is the read-side
fan-out — multiple live subscribers to one run's streams.

---

## 2. Auditing

Audit answers _"what did it do and on whose authority."_ Diagnostics answers _"why is it broken."_
Different schema, retention, and failure behavior. Collapsing them is the common mistake.

### Attribution chains `[proposed]`

A tool call is never attributable to a single actor. The chain is
`user → agent → (sub-agent) → tool → external system`. Audit records carry the whole chain,
not a user ID. "Acting on behalf of" is what gets the framework through a security review.
The chain is carried by the envelope's `initiator` + `principal` fields plus `parentRunId`
(taxonomy §1) — the principal names the specific actor, not just the kind. `[decided]`
Principals are pseudonymous — host-issued codes, never raw identities — with the
code-to-person mapping held outside the event system and deletable (taxonomy §1). Events are
never edited; erasure begins with deleting the mapping. That unlinks the envelope from a
person. It does not on its own make the person unidentifiable, because retained payload
content can identify them (taxonomy §1, question 24). Pseudonymization covers the envelope;
PII inside payloads is governed by content tags. Neither substitutes for the other.

### Write-ahead on effects `[proposed]`

For anything with an external consequence — mutating a record, spending money, touching PII —
record the **intent** before performing it, then record the outcome. Without this, a crash
mid-tool-call leaves the system unable to say whether the effect happened.

Corollary, restated under the log-first topology: it is the **durable log's** barrier
failure that halts the run — never the audit sink's, which is just a reader that catches
up. `[decided]` A failed durable write at a tier-1 barrier halts. The tier-1 set is
amended this revision (§4a): effectful _or suspending_ `tool.call.started`, a completed
model response's `message.appended`, everything through `run.paused` at suspension
(including a signed reasoning block), and every conversation-scoped event. No sink outage
halts anything (tension 4). This closes open question 3. (Should audit ever need to prove
the _log's_ integrity to a review — not just blob integrity — per-record hash chaining is
the standard answer; it can live entirely inside the audit projection, so it is genuinely
deferrable and needs no envelope support.)

### Explainability inputs `[proposed]`

Model decisions aren't reproducible, so capture what _determined_ them: model + version,
prompt template version, tool schema versions, guardrail policy in effect, retrieved context
IDs, sampling parameters. The goal is reconstructing the conditions, not the output.

### What warrants a record `[decided]` — closed as a projection filter

Under the log-first topology this question mostly dissolves, and the earlier framing —
choosing what to _emit_ — was answering it at the wrong layer. The durable log already
records everything; audit is a reader. So audit scope is a **versioned projection filter**,
not an emission decision: record broadly at the source, filter at the projection, and stamp
the filter version (`auditFilterVersion`) on the projection's records so "why is this
missing from audit" is always answerable.

The old candidate list — mutating tool calls, authorization decisions (allow _and_ deny,
`guardrail.evaluated`), human approvals, `config.changed` — becomes the _default filter_,
shipped with the framework. Changing scope is a configuration change, effective
immediately, and — the property an emission decision can never have — **retroactive**: a
widened filter can be re-projected over the retained log. The asymmetry to state out loud:
widening reaches back only as far as log retention (core premise); beyond that, only what a
past filter already projected survives. An event never emitted is gone forever; an event
emitted and filtered can be recovered next quarter. That asymmetry is the whole argument
for closing the question this way.

### Deletion sequencing

The deletion cascade's interaction with audit's at-least-once reading is now specified —
see tension 1 (two-phase deletion, checkpoint-gated).

---

## 3. Conversation storage

**Central insight:** the history the _model_ sees, the history the _user_ sees, and the record
of _what happened_ are three different things. One table trying to serve all three is the
classic failure.

### Provider-neutral canonical form `[proposed]`

Persist an internal message shape; render to provider wire format at request time. Persisting
one vendor's format locks the conversation to that vendor and blocks switching models
mid-thread.

`[decided]` **One dent, carved deliberately: provider-bound reasoning.** Some providers
(Claude's extended thinking) require an assistant turn's signed reasoning blocks to be sent
back verbatim — signatures intact — when the conversation continues, most critically across
tool use. That makes reasoning _conversation state_, not telemetry: the canonical form
gains one opaque, provider-keyed slot on assistant message nodes, stored verbatim as a
blob-ref'd, `internal`-tagged `ContentPart`. The block cannot be rebuilt from accumulated
deltas — the signature would be missing, and `redacted_thinking` content is encrypted and
never visible — so the stored artifact is the provider's own, taken as-is. Renderers for a
different provider simply omit the slot: model-switching mid-thread still works; what you
cannot do is resume a _suspended_ Claude turn on a different model, which was always true.
Durability: the block is tier-1, on disk before `run.paused` (taxonomy §6) — a suspended
turn without it is unresumable. A host may drop only the _human-readable observability
copy_ after turn completion, and doing so downgrades `contextIntegrity` for those steps.
General lesson, recorded so it survives: whether reasoning is state or telemetry is
provider-specific, so the framework stores it as state and lets lighter providers leave the
slot empty.

### Append-only tree, not a mutable array `[proposed]`

Edits, regenerations, retries, and forking into a sub-agent are all the same operation: a new
branch plus a moved "current path" pointer.

One choice, four features. It also preserves the audit story, since nothing is destroyed.

### Interrupted output is a tree node `[decided]` — closes taxonomy question 14

A run cancelled or failed mid-stream produces partial output the user has already read. The
taxonomy's repair (§3) puts that text on the terminating event; the open question was
whether it _also_ becomes a tree node. Decision: yes — a node marked `interrupted`. Two
forcing arguments. First, the partial output frequently must be _in context_ on the next
turn — "continue where you stopped" is a normal user move, and content that lives only on
an event cannot be assembled. Second, the design's own corollary says the conversation
store builds state from `message.appended` and nothing else; an event-only home would force
the store to read `run.cancelled`, contradicting the rule it depends on. Semantics: the
node is excluded from provider rendering by default and includable by declared assembly
policy; the event-payload copy remains, so audit's record of what the user saw is
independent of tree retention. Matches user expectation too — the half-answer they watched
stream is visible in history, honestly marked.

### Compaction produces a derived artifact — now ranged, and metered `[decided]`

Summarization and truncation are **context-assembly** concerns, not storage concerns. A
summary is a new node referencing what it replaced; the originals remain. Storage should
never be lossy on the model's behalf. That much stands. Two amendments, both forced by long
sessions:

**The compaction record is a list of ranged substitutions, not a single node.** A singular
`compactionNodeId` can represent exactly one summary standing in for one prefix — the shape
of a demo, not of an eight-hour coding session, which is compacted repeatedly, partially
(summarize the middle, keep head and tail verbatim), and hierarchically (summaries of
summaries). `context.compacted` and the recipe therefore carry
`substitutions[]: {fromNodeId, toNodeId, summaryNodeId}` — ordered, non-overlapping ranges.
Bounded by compaction activity, not run length, so the no-unbounded-collections rule holds.

**Summarization is a model call and runs as one.** It is nondeterministic, token-costed,
and failable — three properties the framework has machinery for and the previous draft
silently exempted. A summary is produced by a (sub-)run: `run.started` with `parentRunId`,
normal `model.*` events, usage metered like any other spend, failures evented rather than
swallowed. The summary node pins the producing run's ID; `causedBy` links it to whatever
triggered compaction. Nothing about compaction is unaudited spend, and the explainability
machinery (§2) sees summary provenance for free instead of being blind to it.

The third long-session pressure — what substitution does to provider prefix caching — is
resolved as a declared placement policy in the recipe (§5, Rendering), closing question 9.

### Payload handling `[proposed]`

Large results — files, images, big tool outputs — stored by reference. Message records stay
small enough to query.

### Tenancy `[proposed]`

Partition key belongs in the schema from day one, not added later — including tenant-scoped
blob addressing (taxonomy §4). Encryption of content is optional, host policy; the schema
decision is the scoping, not the cipher.

---

## 4. Diagnostics

### Posture: the framework does not own the logger `[proposed]`

Accept an injected logger, default to a no-op, let the host control level and destination.
Libraries that install their own logging are the ones people fight with. This is a library-
author constraint, not a preference.

### The event log is not diagnostics `[proposed]`

The hands-off posture above applies to diagnostics, whose loss is harmless. It does **not**
apply to the event log, which resume, write-ahead intent, and idempotency reconciliation
all read — correctness-critical storage cannot be "whatever the host wired up." Ownership
splits as follows:

**The framework owns the event log's logic** — buffering, ordering, `seq` assignment, barrier
placement, flush discipline, epoch management (§4a). Hosts never reimplement any of it; a
subtle bug here silently breaks resume.

**The host supplies only a storage driver** behind a deliberately tiny interface. Two
primitives move data: open a stream for append, and read a stream forward from a given
`seq`. Opening returns a fenced epoch and the current tail together.

The rest answer questions a fold cannot. Three of them find things: the streams under a
conversation, a tenant's conversations, and the tenants themselves. Three more hold a
reader's place in a stream, so a projection can resume and a deletion can wait for it.

The smaller the surface, the less there is to get wrong. The interface is per-stream: one
stream per run plus one per conversation (taxonomy §1a, §6), so a barrier in one stream never
waits on another. The epoch is the one addition this revision makes to the interface.

**Append is durable, so nothing flushes separately.** `[decided]` An earlier sketch of this
paragraph listed four primitives, splitting "make durable through a point" from the append.
Two calls means two buffers. A driver that accepts records without making them durable is
holding unflushed records itself. The gapless-prefix property would then depend on the
framework's buffer and the driver's buffer both being right. The framework owns buffering
because buffering is easy to get wrong, so the driver gets none of it.

The SQLite reference driver gains from this directly. "Accepted but not durable" is an open
transaction. Under two calls that transaction stays open for a whole step and blocks every
other writer on the file. Under one call it is `BEGIN`, insert the batch, `COMMIT`, open for
microseconds. The eager-write argument for splitting them does not survive the numbers
either. One call costs N inserts plus one fsync, and N inserts is microseconds against a
millisecond fsync.

**A reference driver ships with the framework** (`node:sqlite`, built into Node 24),
known-correct, so most hosts never write one. It keeps the framework's zero-dependency
posture, and it gets real transactions and an atomic compare-and-set for the fencing epoch.

**A conformance test kit qualifies third-party drivers**, including crash-injection tests
that kill the process mid-write and verify the gapless-prefix property on recovery, and —
added this revision — a zombie-writer scenario (§4a).

**Documented limit:** no test can prove a driver's _honesty_ about durability — a driver
that claims a flush completed while buffering, or hardware that lies about fsync, passes
every test and fails in a real power loss. The same caveat now extends to epoch
enforcement: a driver that accepts stale epochs passes any test that doesn't catch it in
the act. The framework's guarantee is conditional on a truthful driver, the same caveat
every database ships with.

### The driver interface, in full `[decided]`

```ts
export type StreamId =
  | { scope: 'conversation'; tenantId: TenantId; conversationId: ConversationId }
  | { scope: 'run'; tenantId: TenantId; conversationId: ConversationId; runId: RunId }

export interface LogRecord {
  seq: number
  bytes: Uint8Array
}

export interface AppendHandle {
  epoch: number
  append(records: readonly LogRecord[]): Promise<void> // returns when durable
  close(): Promise<void>
}

export interface Checkpoint {
  reader: string
  stream: StreamId
  seq: number
}

export interface StorageDriver {
  open(stream: StreamId): Promise<{ handle: AppendHandle; tailSeq: number }>
  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]>
  listStreams(scope: ConversationScope): Promise<readonly StreamId[]>
  listConversations(query: ConversationQuery): Promise<readonly ConversationId[]>
  listTenants(): Promise<readonly TenantId[]>
  loadCheckpoint(reader: string, stream: StreamId): Promise<number>
  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void>
  listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]>
  close(): Promise<void>
}
```

**The stream key carries `tenantId`.** A driver can then route a tenant to its own database
or disk without decoding records first. The envelope already makes `tenantId` required on
every event, so tenancy was day-one. Adding it to the key later would break every driver
written before then.

**A record is a `seq` and opaque bytes.** The framework encodes, so exactly one encoder
exists in the system. A SQL driver could index `type` or `ts` if it received structured
fields, but nothing in this design queries the log that way. Projections read forward from a
checkpoint and fold, which is the core premise.

**The handle carries the epoch**, so `append` takes no epoch argument. No call site can pass
the wrong one.

**The epoch is a monotonic integer**, and the driver enforces staleness rather than the
framework. The check is atomic with the append. In SQLite the epoch comparison and the
inserts sit in one transaction, and a mismatch rolls the whole thing back. Rejection throws
a distinguishable error carrying the current epoch, so the zombie halts and diagnostics can
say what happened. An opaque token would accommodate a driver backed by etcd or S3, which
could return a native lease ID. It was rejected because only that driver would then know
what stale means, and the conformance kit could never test the ordering that makes fencing
work.

The kit asserts `epoch === current`, not `epoch >= current`. Restore-from-backup then fails
loudly instead of silently accepting a writer from before the restore.

**The epoch never enters an event.** It is stream metadata, recorded durably alongside the
records. The envelope is frozen and events are permanent, so a storage-layer concern must
not land in one.

**Reads are unfenced**, taking no epoch and no handle. A projection reading the log does not
own the stream, and fencing exists to stop two writers. Reads are batched under a limit, and
the caller loops until a short batch comes back.

**`open()` returns the tail with the epoch.** Resume needs both, and it needs them
consistent with each other. Bumping the epoch and reading the tail in one transaction
removes a race that would otherwise sit between them.

**The driver lists a conversation's streams.** `[decided]` `listStreams` returns the
conversation's own stream plus one per run that has ever opened. It is the only way to find
a conversation's runs, and it belongs here rather than above.

The reason is a circle. Everything else in this design is learned by folding the log, but
"which streams exist" cannot be. A projection would have to read the streams to discover
them. Something outside the fold has to break the circle, and the driver is the only thing
that already knows.

Taxonomy §5 settles the other half. Children are discovered by index on `parentRunId`, read
from each run's own `run.started`. So the split is clean. The driver answers "what streams do
you hold". The log answers "what happened, and how do these runs relate". The driver never
becomes a second source of truth about a run, because it never decodes a record.

Adding a required method later would break every driver written by then, which is why this
is settled now while one driver exists.

Two consequences worth stating. `listStreams` reports a stream that was opened and never
written, which is the run that crashed before its first append — no event announces those, so
nothing else could find them. And a conversation-scoped `run.started` was considered and
rejected: taxonomy §1a makes `run.*` run-scoped only, and a parallel event type for the same
fact is the vocabulary duplication §5 already refuses.

**The driver also finds a person's conversations.** `[decided]` `listConversations` takes a
tenant and an optional principal, and returns conversations most recently active first.
Opening a stream may name the principal doing it, which the driver records on the stream.

This one is a departure, and it is worth naming as such. Everywhere else the driver stores
bytes and knows nothing about them. Here it holds a fact with meaning — who opened this. The
alternative was a projection folding the log, which is where a fact about people belongs, and
it was rejected because conversation history is a primary read path. Making it wait on a fold
over every conversation, on every cold start, is a real cost against a routine screen.

Three things bound the departure:

A conversation matches a principal when **any** of its streams was opened by them, not only
the first. A conversation handed from one person to another is findable by both. Without
this rule, one column per stream would have quietly meant one owner per conversation.

The principal is kept from the first open of a stream and never overwritten, so resuming a
conversation does not rewrite who started it.

The log stays the truth. Every event already carries `principal` (§2), so who did what is
answerable by folding, and this index can be rebuilt or replaced without touching a stored
event. Its limit, stated so nobody is surprised: a participant who never opened a stream is
invisible here. Someone who only read a conversation, or who acted under a stream another
person opened, will not match. When that matters the answer is a projection over the log, and
this stays the fast path.

**Ordering comes from a counter, not a clock.** Each stream records a `created` tick and an
`updated` tick from a monotonic counter in the store. Runs list in the order they started, and
conversations list by most recent activity across all their streams. A wall clock was rejected
for the reason `seq` exists: clocks skew and go backwards across a restore, and time orders
nothing in this design. A display that wants a real date reads it from the log.

**The driver lists its tenants.** `[decided]` `listTenants` returns every tenant the driver
holds a stream for. It is the entry point for a cold start. Every other query here takes a
tenant as an argument, so a process that did not create the data has no way in without it.
A projection rebuilding from scratch starts here, then walks conversations, then streams.

It takes no limit, unlike `listConversations`. Skipping a tenant during a rebuild does not
give a smaller answer. It gives a wrong one.

**The driver stores projection checkpoints.** `[decided]` A checkpoint records that one
reader has folded one stream through some `seq`. `loadCheckpoint` returns where a reader
left off, and 0 when it has never saved one. That is the same "nothing yet" sentinel
`tailSeq` uses, so a new reader and an empty stream both start reading at 1.

Two things need this. A restarted projection has to resume rather than re-fold from the
beginning, which is the difference between a second and an hour. And two-phase deletion
destroys a record only once every projection has folded past it, so the gate has to read
those positions. `listCheckpoints` returns every reader's position on one stream, and the
gate takes the lowest.

A reader absent from that list has never checkpointed the stream. It is absent rather than
present at 0. So the gate compares against the readers it expects and counts an absent one
as behind. Which readers ought to exist is the framework's business. The driver reports
positions and never who should have one.

**A checkpoint holds a position and nothing else.** `[decided]` The row is a reader name, a
stream, and a `seq`. There is no payload column. Each reader owns its own output and its own
durability. The checkpoint only says how far that reader has got.

That gives the ordering rule. **Make the fold's own output durable, then move the
checkpoint.** Never the other way round. A checkpoint that runs ahead of the work it claims
is the one dangerous mistake here. Deletion destroys a record once every reader has passed
it, so an optimistic checkpoint destroys data nobody ever read.

Nothing enforces the order. The driver cannot, because it has no idea what a reader writes
or where. It stores the number it is handed, which is why the rule is written down here.

**The two writes are not atomic, so a reader has to be idempotent.** A crash can land
between them. The output is durable, the checkpoint still names an earlier `seq`, and the
restart folds those events a second time.

That is the trade, made on purpose. Duplicates are a reader's problem, and a reader can be
built for them. A hole in an audit trail is nobody's problem to fix, because nothing knows
it is there. So every projection has to survive folding the same event twice. Adding a cost
to a running total does not. An upsert keyed by event id does.

**The reference driver can close that gap, and leaning on it costs portability.** Every
stream lives in one SQLite database, so a reader whose own output lives there too can write
its rows and its checkpoint in one transaction. Then there is no gap to survive.

It cannot call `saveCheckpoint` to do that. That method opens its own transaction, and
SQLite refuses one inside another, so the reader writes the `checkpoints` row itself through
the exposed connection. This is a property of one driver rather than of the interface. A
driver backed by S3 could never offer it, so a projection that depends on the atomicity
depends on SQLite.

Moving a checkpoint backwards is allowed, because rebuilding a projection means folding it
again from the start. The driver has no way to tell a rebuild from a mistake, so it stores
what it is given. Allowed is not advised: rewinding a projection that something is reading
from breaks monotonic reads and stalls deletion, which is question 19 below.

Checkpoints are unfenced, like reads. A reader does not own the stream, and a new writer
epoch does not invalidate a reader's position. Two processes sharing one reader name will
overwrite each other, so the name has to identify one reader and survive its restarts.

### Reading the log is at-least-once, and that has a standard toolbox `[open]`

None of this is novel, and using the settled names for it saves explaining. A checkpoint is
a **consumer offset**, the same object Kafka, Kinesis, and logical replication all keep. The
recipe that makes one usable is **at-least-once plus an idempotent consumer**, which
taxonomy §7 already commits to from the other end: delivery is at-least-once and consumers
dedupe on `id`. Writing output and offset in one transaction, which the reference driver can
offer, is a **transactional sink**.

That toolbox comes with four more ideas. One is settled here, three are open, and stage 6
resolves them by accident if nobody resolves them on purpose.

**Do not reach for the conflict-resolution half of the toolbox.** `[decided]` CRDTs, vector
clocks, last-write-wins, and read repair all exist for concurrent conflicting writers. Every
stream here has one fenced writer and a total order, so none of them apply. "Eventually
consistent" invites that machinery, and the honest description is stronger and simpler: a
totally ordered log per stream, with asynchronous views derived from it. Ordering _across_
streams is tension 3, and `causedBy` already settles it.

**Consumer lag, and a gate no livelier than its slowest reader.** `[open]` Taking the lowest
checkpoint across readers is a **low watermark**, the same construct as a GC frontier. Its
known failure is that one stalled reader pins it. A projection that crashes for good, or is
decommissioned without being removed, holds the floor wherever it stopped. Every deletion
behind that point then waits forever, silently, because the system is doing exactly what it
was told.

The mitigations are operational rather than structural, and all three are cheap. Publish lag
as a first-class metric, which is `tailSeq` minus the checkpoint and needs nothing new.
Provide a way to remove a reader, because a `checkpoints` row is currently immortal. Decide
what happens when a reader falls further behind than some deadline. Stage 6 owns this, and it
is the piece most likely to be discovered in an incident.

**Read-your-writes.** `[open]` The **session guarantees** are the right frame for what a
client needs, and read-your-writes is the one that bites. A user sends a message, the write
returns, and the next read has to show it. Every part exists already, because the writer
knows the `seq` it wrote and a reader's position is queryable. What is missing is the join:
there is no "wait until this projection has folded through `seq` N".

Worth naming that the design already leans on this without saying so. The eager echo a client
renders before durability (taxonomy §3) is a read-your-writes workaround. Making the
guarantee explicit would let it be a contract instead.

**Monotonic reads, and how to rebuild a projection.** `[open]` A client that has seen an
event must never stop seeing it. That is what makes rewinding a checkpoint in place the wrong
way to rebuild, and it is a stronger objection than the delay to deletion. A projection
rewound to 0 serves less and less data for the length of the rebuild, so a user watching a
conversation sees it empty and slowly refill. The watermark drops with it, stalling every
pending deletion.

The established shape is a **blue/green rebuild**. Build the new version under a second reader
name, let it catch up, then move reads across in one step. Never rewind something being read
from. One wrinkle to settle with it: the shadow reader starts at 0 and pins the watermark the
same way, so the deletion gate needs to know which readers are still catching up and exclude
them.

### The reference driver uses one database `[decided]`

`data/whorl.db` holds every stream, keyed by `(stream_key, seq)`. WAL mode, with
`synchronous=FULL` so a commit is a real fsync. The path is a constructor option, so tests
open `:memory:`.

The alternative was one database file per conversation. Cross-conversation reads decided it.
Stage 6 metrics and stage 7 mode-0 scorers both read across conversations, and under
file-per-conversation each needs an `ATTACH` fan-out or a separate aggregate store. One
database makes them plain SQL.

**This does not reverse the per-run streams of taxonomy §6.** That section carries a
paragraph asking nobody to simplify them away, so the distinction matters. Sequence spaces,
epochs, and barrier placement all stay per-run. Only the physical fsync is now shared.

SQLite allows one writer at a time per file, so sharing that fsync is a real cost. It is a
small one. Ten concurrent sub-agents committing at once means roughly ten milliseconds,
inside steps that already waited seconds for a model. `node:sqlite` is also synchronous,
exposing `DatabaseSync` and no async equivalent. A single JS thread therefore blocks on an
fsync whichever file it targets, so splitting files never bought the independence it
appeared to.

Two costs are accepted rather than solved. One corrupt file loses every conversation. And
deleting a conversation becomes a `DELETE` sweep under stage 6's checkpoint gates rather
than an `unlink`. Both are scoped to a reference driver aimed at single-user development and
test. A host that needs a different blast radius writes a different driver, which is what
the interface above is for.

### 4a. Durability, amended: the step, the barriers, the fence `[decided]`

Three changes to taxonomy §6, gathered here because they are all run-log logic — the part
the framework owns.

**What a step is.** The entire tier-2 contract — "batched at step boundaries," "a crash
loses at most the current step" — hung on a word neither document defined, and implementers
who define it differently ship different crash semantics. Normative definition: **a step
begins when the loop starts assembling context and ends when the loop begins the next
assembly, or the run completes, fails, cancels, or suspends** — one assembly, one model
exchange, and all tool activity that response demanded, inclusive.

**The barrier tiers, amended.** Additions in bold:

1. **Sync, no exceptions:** `tool.call.started` for an effectful tool, before the tool
   executes. **Also any _suspending_ `tool.call.started`, regardless of effectfulness
   declaration — handing work to a client is an effect on the world: a tab now holds work
   the durable log must know exists, or resume cannot reconcile the result that comes
   back.** **Also a completed model response's `message.appended`, flushed at response
   completion — the response is a paid-for fact the user already streamed and read, and a
   crash that loses its buffered record makes resume silently regenerate a _different_
   answer to replace one the user saw. One fsync per model response is noise against model
   latency.** **Also suspension as flush-through: everything through `run.paused` is
   durable before the process may exit — "resume reads its position from the log" is only
   true if the position is in the log,** including the signed reasoning block where the
   provider requires one (§3). And every conversation-scoped event (taxonomy §1a): one fsync
   per user action.
2. **Batched at step boundaries:** remaining durable events buffer within a step and flush
   together at its end (group commit). A crash loses at most the current step's tail, and
   resume redoes only work with no external consequences — which the tier-1 additions
   above make true rather than approximately true.
3. **Never sync:** transient events — they never enter the durable log at all.

Cost accounting for the additions: one fsync per model response and one per suspension.
Both are dwarfed by the latency of the thing they record.

**A barrier flushes everything before it, in order** — unchanged: the log on disk is always
a gapless prefix of the event sequence; one ordered buffer, one primitive ("flush through
seq N and wait").

**Writer fencing.** The gapless-prefix property is per _writer_, and suspension/resume plus
crash recovery guarantees the system will eventually run two writers: a run pauses, the
process stalls (GC pause, partition, an orchestrator's false-positive), a new process
resumes — and the old one wakes up still holding its handle. Both read the same durable
tail, both continue from `seq N+1`, and the stream is corrupt with each writer's own prefix
intact; worse, both may fire effectful tools. `expectedHeadNodeId` does not help — it gates
head-moving _conversation commands_, not run-scoped appends. The standard fix, adopted:
**epochs.** Opening a stream for append mints a monotonic epoch, recorded durably in the
stream; every append and flush carries it; the driver rejects any write under a stale
epoch. Resume acquires a fresh epoch before its first append; the zombie's next write fails
and it halts. Conversation writer failover uses the identical mechanism on the
conversation stream. Composition, stated precisely: fencing bounds duplicate _appends_ and
sequence corruption; a duplicate _effect_ from a zombie that had already passed its intent
barrier before stalling is the idempotency key's territory (tension 2). Fencing and keys
compose; neither substitutes for the other. The conformance kit gains the scenario: two
live handles, interleaved write attempts, assert stale-epoch rejection and a gapless prefix
under the surviving epoch.

**Decide-then-consume.** `deviations[]` (taxonomy §4) means live assembly _decides_ and
reconstruction _replays the decisions_ — two code paths required to produce identical
bytes, which is a classic silent-divergence generator. Structural rule: live assembly is
decide-then-consume — a decision phase records deviations, then a render phase produces the
payload by consuming the recorded deviations, and reconstruction runs _that same render
phase_ over the same records. One render path, shared, so drift between "what we did" and
"what we say we did" is structurally impossible rather than carefully avoided.

**Blob GC and grace.** Blob-first/event-second write ordering (taxonomy §4) makes orphans
harmless — but only if GC doesn't collect a blob whose referencing event is seconds from
durable. Rule: GC collects only blobs unreferenced by any durable event **and** older than
a grace window ≥ the maximum blob-write-to-event-durable lag. Cascade-driven blob deletion
additionally waits on projection checkpoints — tension 1.

### Correlation ids `[proposed]`

Trace ID → run ID → step ID → tool call ID, threaded through every signal **including client
events**. When a user reports "it did something weird," the event they saw must resolve to a
trace. This single thread is worth more than any amount of log detail.

### Metrics are a separate signal `[proposed]`

Token counts, retries, cache hits, per-step latency, and cost are metrics — different
cardinality, aggregation, and retention from logs. Don't emit them as log lines.

### Redaction primitive — launch set settled, extended vocabulary `[open]`

Prompts and tool arguments contain PII. Payloads need to be taggable so the same event can
be safely projected to logs at varying levels. `[decided]` A five-tag launch vocabulary
(`user-content`, `model-output`, `internal`, `tool-io`, `secret`) ships with the framework
and is applied mechanically at emit (taxonomy §4), so default-deny governs genuine
omissions rather than all content — without it, the rule dies within weeks by hard-coded
per-type exception. The extended vocabulary (PII subtypes, compliance categories, per-field
tagging) remains open; must-ignore makes growing it non-breaking. The fallback stands:
untagged content is default-deny from day one, so deferring the extension cannot
retroactively leak pre-tag events.

### Sampling `[open]`

Proposed default: full fidelity on error, sampled on success.

---

## 5. Conversation state and context assembly

§3 covered storage and stopped at the message tree. This covers everything between the tree
and the provider payload: how state that is _not_ the transcript gets recorded, folded, and
rendered. Depends on the event taxonomy (companion doc).

### The invariant `[proposed]`

> Anything that can change the bytes sent to the model is either recorded as an operation in
> the log, or is a pure function of recorded operations plus a versioned policy identifier.

Everything below derives from this. It is what makes forking correct, makes replace correct,
and makes audit reconstruction possible. Nondeterminism isn't banned — it's relocated to the
act of _proposing_ an operation, where it gets captured (and this revision gives proposal a
home: the proposal phase, below). Once an operation is recorded, everything downstream of it
is pure. `[decided]` Purity includes entropy: assembly reads no randomness. A declared
policy that samples — few-shot selection is common enough that someone will do it — takes
its seed from `rngSeed`, recorded in the recipe; any other source of randomness breaks
`renderedHash` reconstruction invisibly, which is the worst kind of break.

### Two kinds of content `[decided]`

Both end up in the model's context; they behave differently and must not share a mechanism.

|             | Message tree                                                     | Slots                                                                       |
| ----------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------- |
| What it is  | The transcript — user turns, model turns, tool calls and results | Things currently in effect — a selected item, open files, an active persona |
| Lifecycle   | Append-only, never edited                                        | Added and removed freely                                                    |
| Ordering    | Positional, meaningful                                           | Declared per slot (see Ordering, below)                                     |
| Governed by | §3                                                               | This section                                                                |

Compaction stays a message-tree concern: ranged summary substitutions (§3), originals
retained. It is **not** unified with slot operations. Unifying them would let slot-style
removal reach into the transcript, which is what the append-only tree exists to prevent.

### State is a fold, not a table `[proposed]`

```
state(node) = reduce(operations along path(root → node))
```

The framework owns the operations, the ordering, the path, and the fold.

This is the whole fork story. An operation recorded at `n4` is not on the ancestor path of a
branch taken at `n3`, so it never enters the fold. Nothing is undone, because nothing was ever
applied on that branch. A side table keyed by conversation ID can't do this — it survives the
fork and leaks state onto a path the user never took.

Removal is an operation, never a deletion. Deleting the record of an addition would break the
branch where the item was legitimately present.

**The fold takes a viewpoint, not just a node.** `[proposed]` Honestly stated, the signature
is `state(node, viewpoint)`: the path is filtered by which scopes are alive from where the
caller stands. A run-scoped operation physically remains on the path after its run ends;
applied naively, expired run state leaks into the next run. Same path, same operations,
different live-scope filter — this is implied by §Scoping, but two implementers will do it
differently unless it is said.

**Snapshots are a cache, not a requirement.** Fold cost is O(operations on the path), not
O(messages), and most nodes carry no operations at all. Four properties must hold from day one
so the cache is addable without a contract change: reducers pure, nodes immutable, state
serializable, `reducerVersion` recorded. Because nodes are immutable, a snapshot at a node is
valid forever and is shared by every branch descending from it.

### The fifth component: assembly policy `[decided]`

Take inventory of the seam between host and framework as previously drawn: reducers —
framework-owned, purity by construction. Resolvers — host-supplied, purity by contract.
Slot declarations — host-supplied, but declarative, so nothing to get wrong. Storage
drivers — host-supplied, conformance-tested. Four components, four ownership answers. And
then the component that actually turns `(tree path, folded slot state)` into the provider
payload — which messages to include, how transcript and slots interleave, ordering,
token budgeting, templating — had version fields in the recipe (`assemblyPolicyVersion`,
`systemPromptVersion`) and **no stated owner**. That component _is_ context-management
strategy, which makes this the most consequential gap in the previous draft, because "full
developer control over context" was the requirement.

Both obvious answers fail. Framework-owned-with-knobs means developers don't have control,
and every serious host — coding agents first — lives in the raw transform hook, making
`snapshot-only` the _normal_ integrity state and the reconstruction machinery dead weight
for exactly the users it was built for. Host-owned-as-arbitrary-code makes purity an honor
system, the precise failure the reducer decision refused.

Decision: **assembly policy is host-authored, under the resolver discipline.** A policy is
a pure function of the tree path, the folded slot state at the viewpoint, and its own
versioned, declared configuration. Its inputs are pinned; its clock is `assembledAt` and
nothing else; its entropy is `rngSeed` and nothing else; no network, no environment, no
config reads outside the declared, versioned set. It is verified the same way resolvers
are: `renderedHash` at reconstruction, and the verification schedule below. A policy that
genuinely cannot promise this declares itself non-reconstructible and downgrades
`contextIntegrity` to `snapshot-only` — on exactly the transform-hook terms, explicit and
filterable. This is what makes "full control without losing reconstructibility" a real
offering instead of an accident of who reads this section charitably. Consequence for the
framework's own shape: the assembly pipeline is a _harness that runs host policy_ — fold,
hand over inputs, verify output — not a policy with configuration points.

**The zero-code floor.** The framework ships a default assembly policy — chronological
transcript, a slot block at a fixed position, budget truncation under a declared estimator
with every drop recorded in `deviations[]` — so the simple end of the spectrum writes
_nothing_: default policy + no slots + reference driver is a complete, reconstructible
host. The sophistication gradient is a stated requirement, not an accident: nothing → slot
declarations → resolvers → custom assembly policy → raw hook, each rung paying only its own
complexity. `[open]`
The default policy's exact composition — question 15.

### The proposal phase `[decided]`

The invariant relocates nondeterminism to the act of proposing operations, and the previous
draft never said where proposing _happens_ for assembly-adjacent dynamism. The motivating
case is retrieval: a RAG host queries a changing index per turn, based on the latest user
message — inherently impure, and under the previous text its options were an undocumented
pattern or the integrity-destroying transform hook. Every retrieval-using host would have
invented the answer differently, or given up on integrity.

Decision: a **pre-assembly hook**, first-class and explicitly impure. It runs before
assembly each turn; it may read the network, the clock, live indexes, whatever it needs;
and it may influence context **only by emitting recorded operations onto the path before
assembly reads it** — slot operations with pins and hashes, message appends, nothing else.
It receives no handle on the payload. Retrieval becomes: query in the hook, pin what was
retrieved (snapshot-to-blob where the source lacks stable versions, per the existing
pinning rule), emit `state.add`s. The messy part is captured as operations; assembly stays
pure; RAG reconstructs. Hook emissions go through the single existing operation path — the
"no separate proposer extension point" rule survives intact, because the hook is a _caller_
of that path, not a second mechanism. Failure semantics: a hook error fails the step
visibly by default; a hook may declare itself best-effort, in which case a skipped
execution is recorded in `deviations[]` — a silent skip would be unexplainable context
divergence, which is the thing this whole section exists to prevent.

**Live inputs and the re-pin rule.** The coding-agent version of the same problem: an
open-files slot whose members the agent's _own tools_ mutate continuously. The rule was
implied by the resolver contract and is now stated, because half of implementers would
otherwise get it wrong: **a mutation is invisible to assembly until re-pinned.** Tool-driven
edits use the augmenting-tool pattern — result plus a slot operation carrying the new pin.
Watcher-driven external changes emit `system`-initiated slot operations. And resolvers read
the pinned blob, never live disk — a resolver reading the filesystem is precisely the
impurity the verifier exists to catch. Under this rule, staleness is a visible, recorded
state rather than silent drift, which is the best that can be promised about a world that
changes under you.

### The operation set `[proposed]`

Closed and domain-neutral. Hosts extend the _value_ space, never the _type_ space — otherwise
the union stops being closed, must-ignore becomes meaningless, and no generic consumer (audit
viewer, replay debugger, devtools) can work against an unfamiliar stream.

| Shape    | Operations                        | Semantics                                          |
| -------- | --------------------------------- | -------------------------------------------------- |
| register | `state.set`, `state.clear`        | last write on the path wins                        |
| set      | `state.add`, `state.remove`       | membership, idempotent                             |
| sequence | `state.insert`, `state.remove_at` | ordered, positional — `[open]`, defer until needed |

Ship register and set first; adding the sequence shape later is non-breaking under must-ignore
— and declared slot ordering (below) now covers the common need that was generating pressure
for it. Domain gestures map onto this — selecting an item is `state.add` on a set slot, a
user preference is `state.set` on a register. The framework never learns what the item is.

### Slot declarations `[proposed]`

All domain specificity lives in host-supplied _declarations_, not host-supplied code:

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

**Ordering is declared, not smuggled.** `[decided]` Position in a prompt matters —
recency-first file lists, relevance-ranked retrieval — and the previous draft gave that
policy nowhere to live that the recipe records. Resolvers can't carry it (each sees one
member); so the first coding-agent host would have smuggled ordering into resolver output
or the transform hook, invisible to reconstruction. The `order` field closes this: a
declared, versioned ordering policy applied by the framework, its version landing in the
recipe like every other assembly input, hash-covered. This also relieves most of the
pressure on the deferred sequence shape.

**Reducers belong to the framework, not the host.** If hosts supply reducer functions, purity
is an honor system and the reconstruction guarantee dies silently the first time someone reads
a clock inside one. With a closed shape set, the framework owns the reducers and purity is
true by construction — no host code in the fold. Custom reducers remain available as an escape
hatch on the same terms as the raw transform hook: declared, versioned, and downgrading
`contextIntegrity`.

**The resolver contract.** `[decided]` Resolvers are one of two host-supplied components
_inside assembly_ (the other being assembly policy, above) — they cannot be taken away as
reducers were, because turning a `ref<ticket>` into ticket text is domain knowledge, which
is the whole point of the seam. So they carry by contract the discipline reducers get by
ownership. A resolver reads only its pinned, hashed input — no clock, no network, no
config, no live filesystem, no "just a quick lookup"; a source without stable versions is
already handled by the pinning rule (snapshot to the blob store at write time and pin
that). Its output is deterministic per version; output changes require a version bump, and
reconstruction runs the recorded version — folding resolvers into the support window
(question 13). A resolver that genuinely cannot promise this — one that must call a live
service — declares itself non-reconstructible and downgrades `contextIntegrity` to
`snapshot-only`, on exactly the same terms as the raw transform hook and custom reducers.

**The verification schedule.** `[decided]` The previous draft verified at every assembly:
run the resolver, hash, compare against the pinned hash — a same-day tripwire for impurity.
Stated honestly, that rule defeats itself: a contract-honoring resolver's output is fully
determined by `(resolverId, version, inputHash)`, so it is memoizable, any
performance-minded implementer _will_ memoize — a 50-member open-files slot cannot afford
O(members) resolver executions in front of every model call — and a memoized resolver is
never re-verified, so the tripwire silently dies. The choice has to be made on purpose
rather than by whoever writes the cache. Schedule: verify at **pin time** (the write is
where a bad pin is born), at every **resolver version change**, on every **error-path
assembly**, and on a **sampled fraction** of routine assemblies. Between verifications, a
rendered-output cache keyed by the triple is legal and expected — with one integrity
clause: cache entries are written only by _verifying_ executions, so the cache can never
launder an output that was never checked. The tripwire becomes statistical rather than
universal; stated plainly so nobody believes otherwise. Sampling rate is host-tunable —
question 16.

### Pinning and verification `[proposed]`

Slot members referencing external content carry an immutable version ID plus a hash of the
rendered form. Referencing a logical entity is not sufficient — if the upstream item changes,
reconstruction silently produces different text and drift is indistinguishable from a bug. If
the source system can't offer stable versions, snapshot into the blob store at write time and
pin that; an addition is a durable commitment, so the write is justified.

### Scoping `[proposed]`

Every operation declares a scope at write time: `conversation`, `run`, or `local`. A sub-agent
folds its parent's conversation-scoped state at the fork point, writes freely to `local`, and
affects the parent only by emitting an operation onto the parent's path — an explicit,
recorded promotion.

Without scoping, sub-agents either see nothing (delegation broken) or share a mutable
namespace with the parent (isolation and forking broken). Backfilling a scope onto existing
operations later is guesswork.

### Who may initiate `[proposed]`

Two independent axes: who initiated, and where it executes.

|                    | Initiator | Execution  | Run lifecycle            |
| ------------------ | --------- | ---------- | ------------------------ |
| Server-side tool   | model     | in-process | continues                |
| Client-side tool   | model     | remote     | suspends, resumes        |
| Direct user action | user      | remote     | idle, or arrives mid-run |

There is no separate "proposer" extension point. Every one of these — the proposal phase
included — emits recorded operations through one path; a plain tool emits one (append the
result), an augmenting tool emits two (result + slot operation), a pre-assembly hook emits
zero or more. One code path, one audit story, one place where pinning and hashing happen.

**Untrusted inbound results.** A client-fulfilled result carries identifiers only, never
content; the framework dereferences, pins, and hashes server-side. Returning content would
hand the client write access to the prompt and break determinism. Where the candidate set was
constructed by the model, record the candidate IDs on `tool.call.requested` and reject any
result outside that set.

### Secrets never transit the model `[decided]`

Credentials and secrets are injected by tool implementations from host configuration at
execution time. They are never placed in model context, never produced by the model, never
carried in tool arguments — and therefore never enter the event stream by design. A tool
requiring a secret declares the requirement; the host satisfies it out-of-band. This is a
load-bearing security property, not a preference: everything the model sees lands in
permanent events, provider logs, and context reconstructions, so a framework that routes
credentials through prompts has already lost. The doors this rule cannot close — a user
pastes a key into chat, a tool's _job_ is minting a credential, retrieved content contains
someone's `.env` — are contained by the `secret` drop-at-emit tag (taxonomy §4): metadata
and keyed hash persist, the value is discarded before the event is written. Tools may
declare a tag override on their results for exactly this case.

**What assembly shows where a secret was.** `[decided]` Previously unspecified, which meant
implementation whim at a security-sensitive spot. The transcript node exists; the value
does not; the model will see _something_ there. That something is a framework-canonical
tombstone — a fixed rendering of kind, media type, and byte count (`[secret removed:
text/plain, 41 bytes]` in spirit) — deterministic, and therefore covered by `renderedHash`
like everything else in the payload. Not host-variable, or reconstruction of any
conversation containing a secret becomes host-specific. Corollary stated for completeness:
for a tool whose job is minting a credential, delivery of the material to its human is
out-of-band and outside the framework by design — the event stream records _that_ minting
happened (sizes, keyed hash, proof), never the material.

### Timing `[proposed]`

- **Run idle** — the operation appends at head and takes effect immediately.
- **Run in flight** — the context for the current turn has already been sent and can't be
  recalled. The operation is recorded with its true arrival timestamp and applied at the next
  turn boundary.

Recorded-when and applied-where are separate fields. This keeps the audit trail honest about
arrival time while keeping the fold deterministic, and lets the UI reflect the change
immediately without lying.

**Pending operations do not survive a fork.** `[proposed]` A mid-flight operation awaits a
turn boundary that is a node not yet created. If the user forks from an earlier node before
that boundary arrives, the pending operation belongs to the branch it was aimed at: it stays
recorded, but never enters the new branch's fold. The alternative — carrying it over — would
detach operations from paths and reintroduce the side-table leak the fold exists to prevent.
The UI should surface that the change did not carry over, since the user likely assumes it
did.

### Concurrency on the head `[decided]`

Multi-tab, human takeover, a suspended run resuming while the user rewinds — all races on
the current-path pointer. Every inbound command that moves the pointer or appends at it
carries `expectedHeadNodeId`; the conversation writer compares atomically — match,
apply; mismatch, reject with the actual head, and the stale client refreshes. No locks, no
merging. Resume submits "continue from node X" through the same mechanism, which closes the
check-then-act window in resume validation (taxonomy §6a). The field is client-visible
API — the hardest surface to change (§1) — which is why it is decided now rather than
retrofitted onto shipped clients. One layer down, writer fencing (§4a) covers the _process_
races underneath this: `expectedHeadNodeId` gates commands, epochs gate appends — different
layers, both needed, neither substituting for the other.

### Budget accounting `[decided]`

**Per-block budget counts are cached at write time, keyed by the estimator that produced
them.** Budgeting and eviction otherwise re-measure the whole path on every step. That cost
is paid once per step and grows with the conversation. So a block is measured once, where
its bytes are first written, off the assembly path.

**The thing doing the measuring is an estimator, and a tokenizer is only one way to build
one.** Nothing here tokenizes in order to send. The provider does that. Measuring exists to
decide what to cut before the call, since `usage` comes back after the decision was already
needed.

A host has three ways to answer "how big is this." Two of them count tokens: a local
tokenizer library, or a heuristic like characters ÷ 4. The third does not count tokens at
all, and budgets by message count or slot member count instead.

All three are estimators. So the recipe field recording which one ran is
`budgetEstimatorVersion` rather than `tokenizerVersion` (Appendix A item 9). Naming it
after a tokenizer implies a library most hosts will not have. It also makes the field read
as a mistake to whoever sees it next.

The key is the load-bearing half of the cache. A count is valid only under the estimator
that produced it, and this design supports switching models mid-thread (§3). An unkeyed
cache hands the new model's budget the old model's numbers on the first assembly after a
switch. The budget then misjudges the payload, and nothing about the failure looks like a
bug.

So the cache key is `(content hash, budgetEstimatorVersion)`, one entry per pair. A thread
alternating between two models keeps both counts. Where the estimator wraps a tokenizer,
its version names the tokenizer rather than the model, so adapters for models sharing a
tokenizer report the same string. Otherwise identical counts get recomputed per model for
no reason.

Cheap estimators may skip the cache. Character count and message count are pure functions
of bytes the store already has, so their version never changes and re-measuring costs
nothing. The cache exists for the case that motivated it, which is a local tokenizer paying
real CPU per block on every step.

Keying on content rather than node ID is what keeps entries from going stale. Nodes are
immutable, blobs are content-addressed, and slot members are pinned, so a block's bytes
never change under its key. Identical content is then measured once across the whole store.
The one way this breaks is an estimator changing behavior without changing its version,
which is the resolver rule again: change the output, bump the version.

Write time means wherever the bytes are already in hand and already being hashed. For
transcript content that is `message.appended`. For slot members it is the rendered-output
cache from the verification schedule above, whose entries are keyed by
`(resolverId, version, inputHash)` and now carry a count per estimator. Measuring eagerly
under every installed estimator is waste, so a block is measured at write under the
conversation's current one and under any other lazily. A model switch pays one pass over
the path, then runs warm.

The resolver cache's integrity clause applies here too. An entry is written only by a real
execution of the named estimator version. A provider's reported usage never becomes an
entry, because it counts the whole request including provider-side scaffolding, so
splitting it per block is a guess.

**Summed counts are approximate twice over.** A heuristic estimator is approximate by
construction. A tokenizer is too at this granularity, because it merges across block
boundaries, so summed per-block counts are not the count of the concatenation. Use the sum
for the eviction search, which is the part costing O(blocks) per step. Then measure the
assembled payload once against the hard limit, which is one full measurement per assembly
instead of one per block per step.

**The estimator version is an explainability input, not a reconstruction input.** Evictions
are recorded in `deviations[]`, so reconstruction replays the decision rather than
re-deciding it (taxonomy §4). Reconstruction therefore never runs the estimator again. It
reads what was dropped and drops the same things.

So nobody has to keep an old tokenizer library runnable to reconstruct a payload. Worth
stating, because the field sits next to `renderedHash` in the recipe table and looks like it
carries the same weight. It answers "why did it drop that message," which is a debugging
question rather than a correctness one.

**The cache is not state.** It is derived, droppable, and rebuildable from content the store
already holds. Losing it costs a re-measure and never correctness, so it stays out of the
fold and out of the tree. It needs no day-one field, so it can be built, dropped, or rekeyed
at any point without anything permanent depending on it.

### Rendering `[proposed]`

Slot content is materialized by resolvers at assembly time and never written into a transcript
node. So content can be evicted, re-rendered at different verbosity, or dropped when no longer
relevant, and changing how an item renders is a resolver change rather than a data migration.
Re-rendering "at different verbosity" is a resolver _version or declared mode recorded in
the recipe_, never ad-hoc variation — otherwise the verification schedule above would be
unpassable.

**Tombstones.** A transcript node recording a selection is permanent; the slot content is not.
After a removal the model would otherwise see history referencing an item absent from its
context, and will either hallucinate it or ask a confused question. Render a brief marker at
the position. Whether and how loudly is host policy — which is why placement is a seam. (The
`secret` tombstone above is the one exception: canonical, not host policy.)

**Unpaired tool calls are the renderer's problem, not the store's.** `[decided]` The store
must be able to hold a tool call with no result. A suspended client-side tool, a
`tool.call.expired`, and a run interrupted mid-stream all produce exactly that shape. A
pairing constraint at the storage layer would make the honest record illegal. That is the
append-only tree's argument again, and storage is never lossy on the model's behalf.

Providers reject a dangling `tool_use`, so the invariant belongs at the renderer. Assembly
never hands the provider a path containing an unmatched tool call. Three responses are
legal, each declared by the assembly policy and versioned with it. Synthesize a paired
error result, drop the call along with anything referencing it, or refuse to render and
fail the step.

A drop or a synthesis is recorded in `deviations[]` like every other assembler decision, so
reconstruction replays it rather than re-deriving it (§4a). This needs no new recipe field.
The choice is declared configuration of the assembly policy, already covered by
`assemblyPolicyId` and its version. What the default policy picks is part of question 15.

Which response is right depends on what the model should believe. An expired or failed call
wants `synthesize`, because the model asked and the world answered badly. A call whose
arguments never finished streaming wants `drop`, since there is nothing honest to report
about a request that was never fully made. `refuse` is for hosts that would rather fail
loudly than send an altered path.

**Placement policy — closed as a recipe field.** `[decided]` Removing content from the
middle of the rendered array invalidates the provider's cached prefix from that point on;
leaving it in place marked superseded keeps the cache warm, keeps token cost high, and
relies on the model respecting the marker. The previous draft left this open as "a
placement-policy knob," which undersold it twice: for long coding sessions, prefix-cache
economics are most of the cost model, and either choice changes the rendered bytes — so an
ad-hoc knob would make `renderedHash` reconstruction undefined. Decision:
`placementPolicy: substitute | supersede`, declared per host (overridable per
conversation), recorded in the recipe, hash-covered. Default `substitute` — honest context
and lower tokens; `supersede` available where cache economics dominate. This closes
question 9 at the level that matters — the _mechanism_ is decided and recorded — while the
per-host choice remains exactly that.

### Integrity degradation `[proposed]`

`contextIntegrity` on `context.assembled` is either `reconstructible` or `snapshot-only`. The
flag is a statement about write time — a later deletion cascade can remove pinned inputs, so
reconstruction tooling distinguishes "mismatch" from "inputs unavailable" (taxonomy §4). A
raw transform hook, a custom reducer, a non-reconstructible resolver, or a
non-reconstructible assembly policy sets the latter, and the fully rendered payload is
captured as a blob reference rather than reconstructed on demand.

Ship the escape hatch — refusing means hosts fork or wrap the framework — but make its cost
explicit and filterable rather than silently poisoning reconstruction for every run. Note
what this revision changes about the hatch's _traffic_: with assembly policy authorable
under contract, retrieval housed in the proposal phase, and slot ordering declared, the
three biggest legitimate reasons to reach for the raw hook are gone. The hatch remains for
the genuinely irreducible cases; it should no longer be the default road for sophisticated
hosts, and if telemetry shows otherwise, that is a framework bug to investigate, not host
misbehavior.

---

## Cross-cutting tensions

These need conscious resolution — they will otherwise be resolved by accident.

1. **Deletion vs. retention.** `[decided]` A user deleting a conversation cascades to
   content, blobs, and (eventually) log segments; the audit projection retains pseudonymous
   principals and _keyed_ hashes (taxonomy §4) — proof of what happened and that records
   weren't altered, holding no raw identity. Erasure requests start with deleting the host's
   pseudonym mapping; audit records are never edited. What survives is still a per-person
   trail under a pseudonym, so re-identification from it stays possible (question 24).
   Legal basis for what survives: regulated retention. **Amended this revision — deletion
   is two-phase, gated on projection checkpoints.** Audit reads the log at-least-once,
   which means a prompt physical deletion can outrun a lagging reader and destroy evidence
   the projection was legally required to capture — discovered in an incident, if not
   here. So: phase one, _mark_ — content becomes inaccessible to users and assembly
   immediately, satisfying the human-facing promise; phase two, _destroy_ — physical
   removal of content, blobs, and log segments proceeds only after every registered
   durable projection (audit foremost) confirms its checkpoint has passed the affected
   sequences. Blob GC honors the same gate plus its grace window (§4a).

2. **Crash resume vs. idempotency.** Replaying a run must not blind-fire tools that already
   ran. Resolved by the always-present `idempotencyKey` on `tool.call.started` plus the
   `honorsIdempotencyKey` tool declaration (taxonomy §5): exactly-once where honored,
   unknown-outcome surfacing where not. Writer fencing (§4a) completes the picture from the
   other side: keys reconcile a _single_ writer's dangling intents; epochs prevent _two_
   writers from creating them concurrently. `[proposed]`

3. **Ordering and causality.** `[decided]` Per-scope monotonic sequences (per-run, plus
   per-conversation for the conversation scope), `parentRunId` for sub-agents, `causedBy`
   for causality. No total order is promised across runs or scopes — a flat sequence can't
   express a sub-agent's nested run, and would additionally serialize sibling
   effect-boundary fsyncs (taxonomy §6). **Amended this revision — `causedBy` may dangle,
   and consumers must tolerate it.** Gapless-prefix is a per-stream property; `causedBy`
   crosses streams. Concrete case: a run crashes losing its tier-2 tail; the client,
   having rendered an eager echo, still shows an approval request; the approver grants it
   an hour later; the conversation scope durably records an `approval.granted` whose
   `causedBy` references an event that never became durable. Rule: a dangling `causedBy`
   is legal — tolerating it is the at-least-once sibling of must-ignore, part of the
   consumer contract (taxonomy §7). A writer may validate references at write time where
   the referenced stream is locally readable, as a courtesy; a dangle is never an
   integrity failure — it is evidence of a lost tail, which is itself information.

4. **Sink failure policy.** `[decided]` Under the log-first topology this collapses: the
   durable log failing at a tier-1 barrier halts the run (per the amended barrier set,
   §4a); no _sink_ being down halts anything — audit, conversation, diagnostics, and
   client are all readers that catch up or drop per their declared guarantees.
   "Conversation store down" no longer halts for correctness: the store is a projection,
   its data safe in the log and rebuildable within the retention window.

5. **A checkpoint gate is no livelier than its slowest reader.** `[open]` Tension 1 makes
   destruction wait for every registered projection, and tension 4 makes a sink outage
   harmless. Together they hide a stall. A reader that dies for good, or is retired without
   being removed, pins the deletion watermark where it stopped, and every deletion behind
   that point waits forever without anyone being told. The same thing happens for a benign
   reason during a rebuild, since a projection folding from the start sits at 0. Nothing
   here is structural. It needs consumer lag published as a metric, a way to remove a
   reader, a rule for a reader that falls too far behind, and a gate that can tell a
   catching-up reader from a live one. §4 states the shape; stage 6 owes the answers.

---

## Open questions, consolidated

| #   | Question                                                                     | Status                                                                                                                                                                                                                  |
| --- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Is the client stream resumable?                                              | Open, but no longer blocks the event model — per-scope `seq` and the durable log supply the prerequisites; the remaining call is replay window + transport                                                              |
| 2   | Which actions warrant an audit record?                                       | **Closed** — emission is total on the durable log; audit scope is a versioned projection filter, retroactively widenable within log retention (§2)                                                                      |
| 3   | Which failures halt a run?                                                   | **Closed** — a tier-1 log barrier failure halts, per the amended barrier set (§4a); no sink outage halts                                                                                                                |
| 4   | Backpressure strategy for slow clients                                       | Largely closed by the redundancy invariant; residual knobs are client-projection tuning                                                                                                                                 |
| 5   | Redaction primitive shape                                                    | Launch tag set **closed** (taxonomy §4); extended vocabulary open                                                                                                                                                       |
| 6   | Deletion cascade vs. audit retention                                         | **Closed** — keyed hashes + pseudonymous principals survive; **destruction is two-phase, checkpoint-gated** (tension 1). Erasure begins with mapping deletion; what that leaves identifiable is question 24             |
| 7   | Sequence shape now, or deferred?                                             | Open — deferral stands, and declared slot ordering (§5) removes most of the pressure                                                                                                                                    |
| 8   | Inbound command surface — now more than cancellation                         | Open, partially specced: every head-touching command carries `expectedHeadNodeId` (§5, taxonomy §6a)                                                                                                                    |
| 9   | Cache invalidation vs. superseded marker as default                          | **Closed** — `placementPolicy` is a declared, hash-covered recipe field with default `substitute` (§5); the per-host choice remains per-host                                                                            |
| 10  | Reducer/policy version change on replay: warn, error, or snapshot?           | Open — audit reconstruction. Write-time verification (pin-time + sampled) narrows this to _historical_ replay behavior                                                                                                  |
| 15  | Default assembly policy composition — what does the zero-code floor include? | Open — blocks nothing structural; shapes first-run experience. Now also owes a default budget estimator and a default unpaired-tool-call response (§5)                                                                  |
| 16  | Verification sampling rate for resolvers and policies                        | Open — pure tuning; ship a conservative default                                                                                                                                                                         |
| 17  | Reader liveness and the deletion watermark                                   | Open — a dead or retired reader pins the gate forever, silently. Owes lag as a metric, reader removal, and a too-far-behind rule (§4, tension 5)                                                                        |
| 18  | Read-your-writes for the client                                              | Open — the parts exist (`seq` on write, checkpoint on read); the missing piece is "wait until this projection has folded through N" (§4)                                                                                |
| 19  | How a projection is rebuilt                                                  | Open — rewinding in place breaks monotonic reads and stalls deletion. Blue/green under a second reader name is the shape; the gate must exclude it (§4)                                                                 |
| 24  | Residual re-identification after a mapping delete                            | Open — legal input needed. Pseudonymous principals plus retained payload content, timestamps, and conversation structure can identify a person; what erasure then requires is per-jurisdiction (tension 1, taxonomy §1) |

(Questions 11–14 live in the taxonomy: 11 closed previously; 12 and 13 remain open — 13
now explicitly covers assembly policies and best-effort hooks alongside prompt sources,
reducers, renderers, and resolvers; 14 **closed** this revision — interrupted output
becomes a tree node, §3.)

---

## Appendix A — taxonomy amendments implied by this revision

To fold into the companion document; listed so the two artifacts cannot silently diverge.

**All eleven are folded. Nothing here is owed.** Items 5, 6, and 7 went first, because stage
1 code was waiting on them. Item 5 is the driver contract stage 1 builds against. Item 6 is
the consumer contract, now published in `packages/events/README.md`. Item 7 closed taxonomy
question 14, which the two documents had been contradicting each other about.

The remaining eight followed once stage 1 was built. They describe payloads for stages 3 and
5, so no code was waiting. But four of them rename fields on `context.assembled`, and those
renames are free until stage 3 writes the first one and permanent afterwards. That is why
they went in before stage 2 rather than after.

The list stays here as the record of what changed and why. The taxonomy is where the
resulting rules live.

1. **Recipe fields on `context.assembled`:** add `assemblyPolicyId` (paired with the
   `assemblyPolicyVersion` rename in item 11), `rngSeed?`, `placementPolicy`, per-slot
   ordering-policy versions, and optionally `proposalHookVersions[]` for proposal-phase
   hooks (their _outputs_ are already captured as operations; the versions serve
   explainability).
2. **`slots[]` amortization.** Restating full slot membership on every `context.assembled`
   is O(steps × slot size) across a long session — the fat-`turn.start` mistake in
   cumulative disguise, and the no-unbounded-collections rule as written bounds per-event
   size only. Amendment: full `slots[]` statement on membership change and every N steps;
   otherwise `slotsHash` plus a reference to the last full statement. Reconstruction
   accepts a one-hop join; the trade against "one record, no joins" is taken knowingly and
   bounded to one hop.
3. **`context.compacted`:** payload becomes the ranged `substitutions[]` list (§3) and
   carries the producing sub-run's ID.
4. **§6 barrier tiers:** adopt the amended tier-1 set and the normative step definition
   (§4a).
5. **Driver contract:** epoch fencing on open/append/flush; conformance kit gains the
   zombie-writer scenario (§4a).
6. **Consumer contract (§7):** dangling `causedBy` tolerance joins must-ignore and
   dedupe-on-`id` (tension 3).
7. **Question 14:** closed — interrupted partial output becomes a tree node marked
   `interrupted`, excluded from provider rendering by default, includable by declared
   policy; the event-payload copy is retained (§3).
8. **Canonical `secret` tombstone rendering** (§5) — fixed, deterministic, hash-covered.
9. **Rename `tokenizerVersion` to `budgetEstimatorVersion`** on `context.assembled` (§5,
   Budget accounting). The field records whatever produced the sizes the eviction decision
   used, which may be a tokenizer, a heuristic, or a non-token unit like message count. It
   stays optional and stays required whenever budgeting is size-based. The taxonomy should
   also carry what §5 now says. The field is an explainability input, and reconstruction
   never re-runs the estimator.
10. **`deviations[]` kinds:** add the unpaired-tool-call resolutions, meaning a synthesized
    error result and a dropped call, alongside drops, truncations, injected retrieval, and
    slot budget evictions (§5, Rendering).
11. **Recipe fields renamed to their roles.** Four fields on `context.assembled` are named
    after one way of filling a role rather than the role. A host that fills the role
    differently reads the field as inapplicable, and the recipe loses the record. That is
    the `tokenizerVersion` failure in item 9, and it repeats:

    - `promptTemplateVersion` → `systemPromptVersion`. A host that builds its system
      prompt in code has no template, but something still produced the prompt.
    - `serializerVersion` → `rendererVersion`. This names the code that turns canonical
      form into provider wire format, which every other part of both documents calls
      rendering. It should share a stem with `renderedHash`.
    - `policyVersion` → `assemblyPolicyVersion`. The recipe now holds four policies:
      placement, guardrail, per-slot ordering, and assembly. The unqualified name no
      longer identifies one.
    - `hookVersions[]` → `proposalHookVersions[]`. There are two kinds of hook, and this
      field only covers the proposal phase.

    The prose listing recipe inputs needs the same pass. Taxonomy §4's support-window
    paragraph and question 13 both say "templates" and "serializers". All four renames are
    free until stage 3 writes the first `context.assembled`, and permanent afterwards.

---

## Next artifact

The Appendix A fold is done, so the companion has caught up to this document.

Next: the inbound command surface (question 8), which grew from cancellation into a real API
over the course of the §5 discussion and touches the §1 transport decision. Two pieces of its
shape are already fixed and must not be redesigned there. Every head-touching command carries
`expectedHeadNodeId` and is applied atomically at the conversation writer (§5, taxonomy §6a).
And the writer applying it holds a fenced epoch (§4a).

Stage 2 needs only the head-touching part of that surface, and the implementation plan
records the decision to design only that much. The rest arrives with the stages that need it.
