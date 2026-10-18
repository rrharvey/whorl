# The event log

Everything whorl records goes into one place: a single, ordered, durable event log.
Conversation history, the audit trail, metrics, diagnostics, and the live client stream
are all views derived from that log, the way a checked-out working tree in git is a
convenient copy you can delete and rebuild from the commit history. When a view and the
log disagree, the log wins and the view gets rebuilt. The docs call these views
**projections**. When you see that word, think "a view computed from the log."

We built it this way because separate recorders drift. Five systems each keeping their
own record of what happened will eventually disagree, and you end up debugging why the
trace says one thing and the UI says another. One log and five readers can't disagree.

What falls out:

- **Only a failed log write can stop a run.** Everything else is a reader that catches
  up later.
- **Token-by-token streaming never enters the log.** Deltas ride a separate, best-effort
  channel, and every fact that matters reappears in a logged event.
- **Projections strip sensitive content on the way out. The log keeps everything.** So
  reading the raw log directly is treated as a security problem.
- **Audit scope is a filter on the audit view.** Widen it later and re-apply it to
  history you already have.
- **Deletion takes two steps.** The mark hides the conversation instantly. The destroy
  step erases it once every view has caught up, so audit keeps its evidence.

## One log, and no separate bus

The shape of an event lives in [`events-reference.md`](./events-reference.md), and the
storage interface a host implements lives in [`storage.md`](./storage.md).
This document covers everything between the two. Here is the mental model:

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

One writer appends durable events to the log. Every other component reads the log, either
from the start or by following its end as new events land. There is no message bus in the
middle. Most systems put a
broker there to handle **fan-out**, the job of getting one event to many consumers: the
producer publishes once, and the broker delivers a copy to every subscriber. Whorl skips
that component. Getting an event to five consumers just means five readers each read the
same log, and audit is one more downstream reader with no special standing.

The framework calls a destination for events a **sink**. The five across the bottom of
that diagram are the five sinks this document keeps coming back to. The client stream is
**lossy**, meaning its messages may be dropped or merged in transit, and that is fine for
reasons the next section covers.

Two more words before the details. The log is divided into **streams**: one for the
conversation itself, plus one for every run. Each stream numbers its own events with
`seq`, its own sequence counter. When a doc says **scope**, that is all it means: which
stream, a conversation's or a run's.

Transient events skip the log entirely. Token deltas and partial tool arguments go to the
client on a separate channel with no durability, and optionally to diagnostics. That is
safe because every transient event repeats something a later durable event carries.

Three good things follow:

1. The `LogWriter` assigns every `seq` number, so ordering has exactly one authority.
2. Durability lives at the log, so no subscriber gets favored treatment.
3. Only a failed durable write at a barrier can halt a run. (A barrier is a point where
   the run waits for the log to confirm its writes reached disk before proceeding.) A
   sink being down never halts anything.

The design costs one hop of latency: a durable event reaches the client after its durable
write completes. Eager echoes pay that back.

The single-writer rule is enforced, never assumed. The writer holds an **epoch**, a
number the driver mints each time a stream opens for writing, and the driver rejects any
write made under an older one. Two processes that both think they own a stream find out
fast.

### Eager echoes

The user should see "step started" the moment it happens, and the durable write takes
time. So the run may push a durable event down the transient channel the moment it
creates the event, before the disk write. The echo carries the same `id` and the same
payload, and clients dedupe on `id`, so nothing renders twice.

An echo is provisional. A crash after the echo and before the flush leaves an echo that
described something that never became a fact. Only the durable copy counts. Clients
render optimistically on echoes and reconcile on reconnect, which they already do for
dropped deltas.

### Who is authoritative, the log or the projections?

While the log is retained, the conversation store is a projection: you could delete it
and rebuild it from the log. Once old stretches of the log age out, or deletion punches
holes in it, each projection stands on its own and becomes authoritative.

The rule we settled on: keep the log at least as long as your resume window and your
reconstruction window, whichever is longer. That one rule quietly decides your backup
policy, and it bounds how far back a widened audit filter can ever reach.

## The five sinks

Every design question in this document resolves to one question: which of these five
consumers are you serving?

|                   | Fidelity                | Retention                | Redaction                         | Delivery guarantee              |
| ----------------- | ----------------------- | ------------------------ | --------------------------------- | ------------------------------- |
| **Client stream** | Partial, mergeable      | Ephemeral                | Heaviest — least trusted consumer | At-most-once acceptable         |
| **Audit trail**   | Structured subset       | Longest / regulatory     | Minimal, but content by reference | At-least-once, durable          |
| **Conversation**  | Authoritative, complete | User-controlled          | Tenant-scoped                     | Safe to apply twice, crash-safe |
| **Diagnostics**   | Sampled                 | Short                    | Metadata only, never content      | Best effort                     |
| **Metrics**       | Aggregated              | Long; thinned as it ages | Counts only, no content           | At-least-once, additive         |

(On the delivery column: "at-least-once" means a record may arrive twice and never zero
times, so consumers dedupe on `id`. "At-most-once" means a record may be dropped.)

Look at how different those rows are. Audit's guarantees would make diagnostics absurdly
expensive. The client stream's guarantees would make audit useless. The log-first split
lets each reader take exactly the guarantee it needs, because the log already handled
durability for everyone.

## What the client sees

The client stream is the public API, so it is the hardest surface to change later. Three
rules protect it.

**There are two kinds of event, and consumers subscribe to them separately.** Durable
events are the milestones: step began, tool called, run finished. Stable, low-volume,
cheap. Transient events are the firehose: token deltas and partial tool arguments. A CLI
wants both. A dashboard wants only the milestones. One combined stream would force every
consumer to pay for the most expensive case.

**Projections redact. The source never does.** The client is the least trusted consumer,
so system prompts, raw tool arguments, internal reasoning, and other tenants' data (a
tenant is one customer's isolated space) must not reach it by default. Redacting at write time would poison every other sink, because audit
needs content the client must never see. So the framework writes everything, and each
projection strips on the way out.

**Only the client stream is allowed to fall behind.** When a consumer cannot keep up
with arriving events (the usual name for this is backpressure), something has to give,
and here it is always the client stream: dropping and merging transient events, echoes
included, is already legal. Audit and conversation never shed anything, and a slow client
is a tuning problem the rest of the system never notices.

## Auditing

Audit answers one question: what did the system do, and on whose authority? Diagnostics
answers a different one: why is it broken? The two have different schemas, retention, and
failure behavior. Teams collapse them into one system all the time, and it is always a
mistake.

**An audit record carries the whole actor chain.** A tool call is never the act of one
actor. The real chain runs `user → agent → (sub-agent) → tool → external system`, and the
record carries all of it, never a bare user ID. "Acting on behalf of" is the property a
security review looks for. The envelope already carries the chain, through `initiator`,
`principal`, and `parentRunId`. A `principal` is a stand-in ID the host issues. The
record never stores a name or an email. The host keeps the mapping from stand-in ID to
person outside the event system, where the host can delete it.

**The run records intent before an effect, then records the outcome.** Anything with an
external consequence gets a "we are about to do this" event first: mutating a record,
spending money, touching personal data. Without the intent record, a crash mid-tool-call
leaves nobody able to say whether the effect happened. Note the failure direction, too:
the log's barrier failure halts a run, and the audit sink's failure never does. Audit is
a reader, and readers catch up.

**Audit captures the conditions of a model decision, because the decision itself is not
reproducible.** Model and version, system prompt version, tool schema versions, the
guardrail policy in effect, retrieved context IDs, and sampling parameters. You cannot
re-run a model and get the same output, so the goal is that you can reconstruct the
conditions that produced it.

### Audit scope is a filter, and that makes it retroactive

The log records everything, and audit reads it. So we made "what is in scope for audit" a
versioned filter on the projection instead of a decision about what to emit. The
framework records broadly, the projection filters, and every projected record carries
`auditFilterVersion`. "Why is this missing from audit?" always has an answer.

The payoff: a filter change is retroactive. Widen the filter, and the projection re-reads
the retained log and rebuilds. An event that was never emitted is gone forever. An event
that was emitted and then filtered out can be recovered next quarter. The limit: widening
reaches back only as far as log retention.

The default filter covers mutating tool calls, authorization decisions (allowed and
denied), human approvals, and `config.changed`. `packages/audit` actually keeps every
tool call, read-only ones included: filtering the read-only ones out would mean carrying
per-call state across restarts, and a restart that lost that state would leave a hole in
the trail. The extra cost is a few rows about read-only calls.

## Two facts about durability

[`surviving-a-crash.md`](./surviving-a-crash.md) owns the core rules: what a step is, the three
barrier tiers, and the gapless-prefix property (every event up to some `seq` is on disk,
with no holes before it). Two things belong here because they concern the log itself.

**Cleaning up blobs is part of deleting a conversation, and nothing else.** A blob is a
stored chunk of content, such as a large message body, kept outside the event that
references it. Every blob address starts with the conversation it belongs to, so no event
outside that conversation can reference its blobs, and destroying the conversation
removes them all in the same stroke. No reference scan, no reference counting, no grace
window. A crash between the blob write and the event write leaves an orphan blob:
unreferenced, invisible, rare, and it lingers until the conversation dies. That costs a
few bytes and saves an entire subsystem.

Partial redaction, when it lands, will reopen this: destroying one message's content
while the conversation lives asks "does anything else still reference this blob?" The
answer we settled on is a per-conversation reference index, a projection built from the
conversation's own streams.

**The conversation writer applies commands atomically.** Each conversation has one
writer, and every command that moves the head (the node the conversation currently ends
on) carries `expectedHeadNodeId`.

## Deleting a conversation

Deletion earned its own page:
[`deleting-a-conversation.md`](./deleting-a-conversation.md). The short version: deletion
happens in two steps. The mark hides the conversation instantly and freezes it. The
destroy step physically erases it later, and it waits until every registered projection
has read past everything being deleted, so a lagging audit reader never loses records the
audit policy expected to capture. What survives is audit's copy of the mark, under
stand-in IDs with no names or emails in it, plus the tombstone that keeps the destroyed
streams from coming back.

## Diagnostics

**The framework does not own the logger.** It accepts an injected logger, defaults to a
no-op, and lets the host pick level and destination. Libraries that install their own
logging are the ones everybody fights.

That hands-off posture stops at the event log. A lost diagnostic line is harmless. The
event log is different: resume reads it, intent records live in it, and a restarted run
consults it to tell whether a tool already ran. The framework owns the log's logic, and
the host supplies only a storage driver.

**Correlation IDs thread through every signal, client events included.** Trace ID, then
run ID, then step ID, then tool call ID. When a user reports "it did something weird,"
the event they saw has to resolve to a trace. That single thread is worth more than any
amount of log detail.

**Metrics are their own signal.** Token counts, retries, latency, and cost get stored,
grouped, and aged out differently from text logs, so the framework never emits them as
log lines.
[`metrics.md`](./metrics.md) covers them.

## Reading the raw log is a security boundary

Remember where redaction happens: on the way out of a projection. So the raw log carries
everything the projections strip. System prompts, tool arguments, message text, and every
tenant's data sit side by side in it, and a reader attached straight to the driver gets
none of the redaction.

The rule: a new consumer goes through an existing projection, or it gets a security
review before it ships. Ad-hoc debug taps and analytics scripts on the raw log are
prohibited, including the one-off script somebody swears they will run once.

There is no exemption for a reader that touches no content. Consider the metrics and
scoring folds. (A **fold** is the function a projection runs over the log: it reads
events in order and accumulates a view, like `reduce` over an array.) Both read specific
payload fields by name and never copy a whole payload into a record, so neither has ever
leaked content. But that is a property of the code as written, and no promise about the
code after the next edit. A rule that trusted it would have no way to notice when it
stopped being true.

The review is small, though: which fields does the fold read by name, does it ever copy
a whole payload into a record, and does the destination store redact to the projection's
standard. A fold that passes all three is the cheap case.

## Reconnecting mid-run

A client that drops mid-run reconnects and catches up. Everything this needs has existed
since stage 1: per-scope `seq`, a durable log to replay from, and echoes and deltas that
are safe to lose.

- **The resume contract is one saved position per stream.** `packages/browser` sends
  `sinceConversationSeq` and `sinceRunSeq`, tracked from each event's own `seq` field. We
  rejected the built-in resume header of the browser's streaming standard
  (`Last-Event-ID`, in Server-Sent Events), because it does not say which stream it
  belongs to, so a client would have to inspect payloads to learn which position to move
  anyway.
- **Deltas never replay.** A delta carries no `seq`, so there is nothing to resume from,
  and a token delivered twice renders twice. A reconnecting client gets the durable
  events it missed and rejoins the live stream partway through whatever is in flight.
- **The replay window is the log itself.** Only deletion shortens it. A client gone
  longer than the conversation's retention comes back to a conversation that is gone,
  which is the honest answer.
- **Dedupe on event `id` absorbs the seam around a reconnect.** The dedupe set stays
  small, because the saved positions already stop the server from replaying old events.
  It only has to cover the overlap.
- **`StreamHub` settles fan-out to several live subscribers.** Multi-tab, human
  takeover, and supervisor views all watch one stream. `StreamHub` in `packages/log`
  holds one shared tail per stream and fans records out to every subscriber. Writer
  pokes wake it, and a slow poll backstops the pokes.

## The inbound command surface

Four commands move a conversation: append a message, create a branch, move the path, and
mark deleted. Two parts of their shape are fixed and must never be redesigned: every
head-touching command carries `expectedHeadNodeId`, and the conversation writer applies
it atomically under the current epoch, so a superseded writer's commands get rejected.

All four commands have an HTTP route in `packages/http`. Cancellation and tool results
are run-scoped and have routes of their own. Neither touches the head, so neither
carries a head guard.
Every one of those routes takes its tenant and principal from the identity resolver the
host supplies, never from the request body ([`hosting.md`](./hosting.md#who-is-calling)).

## Still to decide

- **The transport for transient deltas between processes, and how much of a delta it
  carries.** `StreamHub` settles fan-out within one process. [`scaling.md`](./scaling.md)
  lays out the transport options and why a lossy one suffices.
  [`diagnostics.md`](./diagnostics.md) argues the fidelity half, where most of the value
  is in the timing and little is in the text. Neither question is live until a second
  process exists, and the single-process reference driver has none.

One more open question, about what deletion leaves behind, lives on
[`deleting-a-conversation.md`](./deleting-a-conversation.md).
