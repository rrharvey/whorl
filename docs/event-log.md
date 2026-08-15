# The event log

Everything the framework records goes into one ordered, durable log. Conversation history,
audit records, metrics, and the client stream are all built by reading it.

This document covers the log itself, the readers built over it, what the client is allowed to
see, what audit records, and how deletion works. The shape of an event is in
[`event-taxonomy.md`](./event-taxonomy.md). The interface a host implements is in
[`storage-driver.md`](./storage-driver.md).

## The premise

Client events, auditing, conversation storage, diagnostics, and metrics all consume the same
thing: an ordered record of what happened during a run. So the framework builds one event log
and five projections over it, instead of five mechanisms that each reach into the agent loop
separately.

A **projection** is a durable view built by folding the log. The driver API calls one a
`reader`.

The failure this avoids: conversation history, the UI stream, and the trace all disagreeing
about what happened, because each was written by different code at a different point in the
loop.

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

### There is one log, and no separate bus

A single writer appends durable events to the log. Every sink reads the log, directly or by
tailing it.

Transient events never enter the log. They go to the client on a separate channel that is not
durable, and optionally to diagnostics. That is safe because every transient event repeats
something a later durable event carries.

This pins down what "the bus", "the event log", and "the audit trail" are to each other. The
log is the source, fan-out is reading the log, and audit is one downstream projection like any
other.

Three things follow. `seq` is assigned in exactly one place. Durability belongs to the log,
not to a favored subscriber. And only a failed durable write at a barrier can halt a run,
because a sink being down never does.

The cost is one hop of latency. A durable event reaches the client after its durable write,
not before. Eager echoes exist to pay that back.

One writer is enforced, not assumed. The writer holds an epoch, and the driver rejects any
write under a stale one.

### Eager echo

A durable event may also be sent down the transient channel when it is created, before its
durable write. Same `id`, same payload, deduped by consumers under the existing contract.
Clients get instant "step started" feedback.

Echoes are provisional. A crash after the echo and before the flush orphans one, and only the
durable copy is ever a fact. Clients render on echoes and reconcile on reconnect, exactly as
they already must for dropped deltas.

### Log retention decides who is authoritative

The conversation store is a projection while the log is retained. It becomes independently
authoritative once the log ages out, or once deletion cascades punch holes in it.

The rule: log retention must be at least as long as the resume window and the reconstruction
support window, whichever is longer. Beyond that, projections stand on their own.

This quietly decides backup policy and what "rebuild from the log" can ever promise. Because
audit scope is a projection filter, it also bounds how far back a widened filter can reach.

## The five sinks

Every design question here resolves to one of five sets of needs.

|                   | Fidelity             | Retention            | Redaction                         | Delivery guarantee      |
| ----------------- | -------------------- | -------------------- | --------------------------------- | ----------------------- |
| **Client stream** | Partial, coalescible | Ephemeral            | Heaviest — least trusted consumer | At-most-once acceptable |
| **Audit trail**   | Structured subset    | Longest / regulatory | Minimal, but content by reference | At-least-once, durable  |
| **Conversation**  | Canonical, complete  | User-controlled      | Tenant-scoped                     | Idempotent, crash-safe  |
| **Diagnostics**   | Sampled              | Short                | Payload-tagged                    | Best effort             |
| **Metrics**       | Aggregated           | Long, downsampled    | Counts only, no content           | At-least-once, additive |

The topology has to support all five independently. Forcing the strictest guarantee on every
sink makes diagnostics expensive. Forcing the loosest makes audit unusable. The log-first
split gives each reader exactly the guarantee it needs, because durability lives at the log.

## Events to the client

This is the hardest surface to change later, because it is the public API.

**Two kinds of event.** Durable events are step began, tool called, run finished: stable, low
volume, cheap. Transient events are token deltas and partial tool arguments: high volume,
optional.

Consumers subscribe to one without the other. A CLI wants both. A dashboard wants only the
first. Emitting them as one stream forces every consumer to pay for the most expensive case.

**Redaction happens at the projection, never at the source.** The client is the least trusted
consumer, so system prompts, raw tool arguments, internal reasoning, and cross-tenant data
must not reach it by default. Redacting at the source poisons every other sink.

**Backpressure applies only to the client projection**, never to audit or conversation.
Coalescing and dropping transient events, echoes included, is already legal, so what remains
is client-projection tuning rather than a design question.

## Auditing

Audit answers "what did it do and on whose authority". Diagnostics answers "why is it broken".
They have different schemas, retention, and failure behavior. Collapsing them into one system
is a mistake people make often.

**A tool call is never attributable to one actor.** The chain runs
`user → agent → (sub-agent) → tool → external system`, and audit records carry the whole
chain, not a user ID. "Acting on behalf of" is what gets the framework through a security
review.

The envelope carries that chain already, through `initiator`, `principal`, and `parentRunId`.
Principals are pseudonymous, and the mapping from code to person lives outside the event
system where it can be deleted.

**Record the intent before performing an effect, then record the outcome.** This covers
anything with an external consequence: mutating a record, spending money, touching PII.
Without it, a crash mid-tool-call leaves the system unable to say whether the effect happened.

Under the log-first topology it is the log's barrier failure that halts a run, never the audit
sink's. Audit is a reader that catches up. No sink outage halts anything.

**Capture what determined a model decision, not the decision.** Model and version, system
prompt version, tool schema versions, the guardrail policy in effect, retrieved context IDs,
and sampling parameters. Model output is not reproducible, so the goal is reconstructing the
conditions.

### Audit scope is a projection filter

The log already records everything, and audit is a reader. So audit scope is a versioned
filter over the projection, not a decision about what to emit.

Record broadly at the source, filter at the projection, and stamp `auditFilterVersion` on the
projection's records. Then "why is this missing from audit" is always answerable.

The default filter ships with the framework: mutating tool calls, authorization decisions both
allowed and denied, human approvals, and `config.changed`. Changing scope is a configuration
change, effective immediately.

What `packages/audit` actually ships is one notch wider than that first line: every tool call,
not only the mutating ones. Whether a call was mutating is recorded on `tool.call.started` and
nowhere else, so narrowing the rest to match would mean carrying per-call state across a
restart, and a restart that lost it would leave a hole. The record still says which calls were
effectful, so nothing is lost but some rows about read-only calls.

A filter change is also retroactive, which is the property an emission decision can never
have. A widened filter can be re-projected over the retained log. An event never emitted is
gone forever. An event emitted and filtered can be recovered next quarter.

The limit: widening reaches back only as far as log retention. Beyond that, only what a past
filter already projected survives.

## Durability

The rules live in [`event-taxonomy.md`](./event-taxonomy.md): what a step is, the three
barrier tiers, and the gapless-prefix property. Two things belong here instead, because they
are about the log rather than about events.

**Blob GC is the deletion cascade.** Blob addresses are scoped to a conversation, so no
event outside one can reference its blobs. Collection is the namespace drop when the
conversation is destroyed, and nothing runs before that. A crash between blob write and
event write leaves an orphan — unreferenced, invisible, and rare, because it takes a crash
in that narrow window to make one. Orphans linger until the conversation dies. That costs
bytes and removes a subsystem: no reference scan, no refcount, and no grace window, because
a grace window only existed to keep a scan from racing an in-flight write.

When partial redaction lands — destroying one message's content while the conversation
lives — the question "does anything else here still reference this blob" returns, because
dedup inside a conversation means two nodes can share one. The answer then is a
per-conversation reference index: a projection folded from the conversation's own streams,
under the conversation's one writer, holding no cross-conversation state. Not reference
events. The carrying event already records the reference, and a second record of the same
fact is the derived-facts mistake from `event-taxonomy.md` with a new face.

**A conversation-scoped command is applied atomically at the conversation writer.** Each
conversation has one writer, and every head-touching command carries `expectedHeadNodeId`.

## Deleting a conversation

Deleting a conversation cascades to content, blobs, and eventually log segments. The audit
projection keeps pseudonymous principals and keyed hashes: proof of what happened and that
records were not altered, holding no raw identity.

Erasure requests start by deleting the host's pseudonym mapping. Audit records are never
edited. What survives is still a per-person trail under a pseudonym, so re-identification from
it stays possible. The legal basis for what survives is regulated retention.

**Deletion happens in two phases, gated on projection checkpoints.** Audit reads the log
at-least-once, so a prompt physical deletion can outrun a lagging reader and destroy evidence
the projection was legally required to capture.

1. **Mark.** One event, `conversation.deletion.marked`, on the conversation's own stream.
   Content becomes inaccessible to users and to assembly immediately, which satisfies the
   human-facing promise. The mark also freezes the conversation: every later write is refused
   and no run may start or resume. Without that, the stream keeps growing and phase 2 never
   arrives.
2. **Destroy.** Physical removal of content, blobs, and log segments proceeds only after every
   registered durable projection confirms its checkpoint has passed the affected sequences.
   Every stream under the conversation has to be folded to its end, not only the one carrying
   the mark, because a run's own stream holds most of what audit came for.

The gate takes the lowest checkpoint across the readers the host registered, and a registered
reader that has never checkpointed a stream counts as behind. `storage-driver.md` carries the
register, how a reader leaves it, and why a rebuild in progress is excluded from it.

**A caller may say how long phase 2 should wait, and saying so changes nothing but the name of
the answer.** Past that point the outcome reports overdue rather than behind, carrying the
readers still holding the gate. It never destroys past one of them: the hole that leaves in a
reader cannot be refilled, because the records it would be rebuilt from are the ones being
destroyed. Letting the deletion through is removal from the register, and stays a decision a
person makes. The wait is measured from the mark, since that is when the obligation started and
how far behind a reader is says nothing about how long it has been that way.

**Phase 2 is asked for, never scheduled — but the marks can be found.** A host destroys a
conversation it names, so for a while a deletion the host forgot was unreachable: still marked,
still stored, and known only to whoever remembered to ask again. Walking a tenant now reports
every mark still standing and how long each has waited, which turns "did any deletion get
stuck" into a question with an answer. When to ask is still the host's, the same as every other
schedule in the framework.

**Destruction writes no event.** It takes every stream in the conversation, including the one
that would have to hold the record. What survives is audit's own copy of the mark, in a store
built to outlive the conversation, and the tombstone the driver keeps so the streams cannot
come back. So the trail says a deletion was asked for and on whose authority; that the bytes
went is the gate's mechanical consequence rather than a second record.

Audit is the projection that matters most here. Dataset stores do not gate destruction —
they copy at capture. A case takes its own copy of the content it needs when it is captured,
so a regression suite survives the conversation it came from, destruction never waits on a
dataset store, and no lagging registration can hold a deleted user's bytes in place. Blob
removal is the destroy step itself: the addresses are conversation-scoped, so the namespace
goes with the log segments.

## Diagnostics

**The framework does not own the logger.** It accepts an injected logger, defaults to a no-op,
and lets the host control level and destination. Libraries that install their own logging are
the ones people fight with.

**That posture does not extend to the event log.** Losing a diagnostic line is harmless. The
event log is read by resume, write-ahead intent, and idempotency reconciliation, so
correctness-critical storage cannot be whatever the host wired up. The framework owns the
log's logic and the host supplies only a storage driver.

**Correlation ids thread through every signal, including client events.** Trace ID, then run
ID, then step ID, then tool call ID. When a user reports "it did something weird", the event
they saw has to resolve to a trace. That single thread is worth more than any amount of log
detail.

**Metrics are their own signal.** Token counts, retries, cache hits, per-step latency, and
cost have different cardinality, aggregation, and retention from logs, so they are not emitted
as log lines. [`metrics-and-cost.md`](./metrics-and-cost.md) covers them.

## Direct log access is a security boundary

**The raw log carries what the projections take out.** System prompts, tool arguments, message
text, and every tenant's data side by side. Redaction happens on the way out of a projection,
so a reader attached straight to the driver has none of it applied.

**So a new consumer goes through an existing projection, or it gets a security review before
it ships.** Ad-hoc debug and analytics taps on the raw log are prohibited — including the
one-off script that somebody means to run once.

**There is no exemption for a reader that reads no content.** The metrics and scoring folds
read every payload field by name and never spread one, so neither has ever put content in a
record. That is a property of the code as written, not a promise about the code after the next
edit, and a rule that trusts it has no way to notice when it stops being true. A review reads
the fold; the discipline does not enforce itself.

**What a review is looking for is small and mechanical.** Which fields the fold reads by name.
That no payload is spread into a record. That the store the records land in redacts to the same
standard the projection would have. A fold that passes all three is the cheap case, and saying
so takes one reading.

## Resumability

**A client that drops mid-run reconnects and catches up.** The event model never blocked this:
per-scope `seq`, a durable log to replay from, and echoes and deltas that are safe to lose have
all existed since stage 1. The durability split and the replay-window argument both assumed the
answer was yes, and it is.

**The resume contract is a cursor per scope, not `Last-Event-ID`.** `packages/browser` sends
`sinceConversationSeq` and `sinceRunSeq`, tracked from each event's own `seq` field. The SSE
`id:` line carries no scope tag, so a client reading it would have to inspect the payload to
learn which cursor to move anyway.

**Deltas are never replayed.** They carry no `seq`, so there is nothing to resume from, and a
token delivered twice would render twice. A reconnecting client gets the durable events it
missed and rejoins the live stream partway through whatever is in flight.

**The replay window is the log itself.** Deletion is the only thing that shortens it. A client
gone longer than a conversation's retention comes back to a conversation that is gone, which is
the right answer rather than a gap to paper over.

**The overlap around a reconnect is absorbed by deduplicating on event id**, bounded rather than
remembered forever — the cursors already stop the server replaying old events, so the dedupe set
only has to cover the seam.

**Fan-out to several live subscribers is settled in code.** Multi-tab, human takeover, and
supervisor views all watch one stream at once. `StreamHub` in `packages/log` holds one shared
tail per stream and fans records out to every subscriber, woken by writer pokes with a slow
poll as backstop.

## The inbound command surface

**Four commands move a conversation**: append a message, create a branch, move the path, mark
deleted. Two pieces of their shape are fixed and must not be redesigned. Every head-touching
one carries `expectedHeadNodeId` and is applied atomically at the conversation writer. And the
writer applying it holds a fenced epoch.

**All four get a route.** `packages/http` exposes only the first today; the other three are a
build rather than a design question. Growing the surface now, while nothing depends on it, is
cheaper than growing it under clients later.

**Cancellation and tool results are run-scoped and already have routes.** Neither touches the
head, so neither carries a head guard.

## Still to decide

**The transport for transient deltas between processes, and how much of a delta it carries.**
Fan-out within one process is settled above. [`scaling.md`](./scaling.md) lays out the transport
options and why a lossy one suffices; [`diagnostics.md`](./diagnostics.md) argues the fidelity
half, where most of the value is in the timing rather than the text. Neither is live until
there is a second process, which the single-process reference driver does not have.

**Whether pseudonymous audit records satisfy a given erasure request.** What survives deletion
is still a per-person trail under a pseudonym. This needs legal review, not an engineering
decision.
