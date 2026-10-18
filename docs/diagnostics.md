# Diagnostics

Diagnostics (`whorl-diagnostics`) is where the framework reports what it saw, what it
dropped, and what broke. It reads three things. It reads the durable log, sampled by
trace, to produce readable end-to-end traces of runs. It reads the streaming channel,
because token deltas are the only record of how far a broken stream got. And it carries
faults: failures that are not facts about any conversation, like a write rejected because
the writer was replaced, or a record nothing could decode. The fault channel is the
reason diagnostics is its own subsystem, because those failures structurally cannot be
log events, and today most frameworks catch them, handle them, and tell nobody.

Three postures keep it safe. Diagnostics keeps nothing: it hands every record to a
host-supplied destination and forgets it, so it has no store, no checkpoint, and must
never be listed in the register that gates deletion. It forwards the shape of content and
never the content: media type, size, hash, and tags, never the bytes, because its
destination is often another company's tracing service. And it can never stall a run:
emitting returns nothing, is never awaited, and a destination that throws has its error
swallowed.

The framework decides what is worth reporting. The host decides where it goes. What this
page does not cover: dashboards, alerting, and wire formats like OTLP, which belong to
the destination.

## The three inputs

| Input                     | What it is                                                 | Why the log alone will not do                      |
| ------------------------- | ---------------------------------------------------------- | -------------------------------------------------- |
| **The durable log**       | Sampled traces of runs — steps, model calls, tool calls    | Nothing; this part really is a reader              |
| **The streaming channel** | Token deltas and partial tool arguments                    | Transient events never enter the log, by design    |
| **Faults**                | A rejected write, an undecodable record, a sink that threw | These are not events and never will be — see below |

Its row in the table in [`event-log.md`](./event-log.md): sampled, short retention,
metadata only, best effort.

### The durable log, sampled

An ordinary reader of the log, with one difference: it does not read all of it. What it
produces per trace is the run's shape: which steps ran, which model and tool calls they
made, how long each took, and each one's outcome. Every one of those is derivable from
durable events, exactly as for metrics. The difference is what happens next: metrics adds
them up, diagnostics keeps them in order so someone can read one trace end to end and see
where it went wrong.

### The streaming channel

Deltas are the only place some things are ever visible. When a model streams for forty
seconds and the connection breaks, the deltas are the record of what arrived. The durable
log gets `model.response.failed` with whatever partial usage the provider surfaced, which
says the call broke and never where it got to.

**Diagnostics subscribes at the writer, never at the client broadcaster.** `DeltaBus` in
`packages/http` delivers deltas to connected clients, keyed by conversation. Diagnostics
is not a client, and it has to work in a process with no HTTP host at all: a batch job,
an eval run, a summarization. The writer's own `sink` is the only place every transient
event passes regardless of who is listening.

**The writer keeps one sink, and a `tee` helper combines two.** `RunWriterOptions.sink`
is singular, and a host that wants both a client and diagnostics wires both through the
helper. Growing the field to a list looks like the smaller change and is not: the writer
swallows what a sink throws, so a list would make the writer answer "one of them threw,
do the rest still run," which is combination logic living in the wrong place. The helper
answers it once, where a reader can see the answer.

### Faults that never become events

The list of things that go wrong with nowhere else to be reported, all real today:

- **A write rejected because the writer was replaced.** The driver rejects a stalled old
  writer's append, and [`storage.md`](./storage.md) says the old writer halts "and
  diagnostics can say what happened." This channel is what makes that sentence true. The
  epoch is deliberately kept out of every event, so this cannot become one.
- **A record nothing could decode.** `UnreadableRecordError` stops a projection where it
  stands. The projections surface it through an `onError` callback, and without a
  standard destination each host invents one or drops it.
- **A writer poisoned by a failed flush.** After a failed append, the buffer's standing
  against the disk is unknown, so the writer refuses everything after it. Callers see the
  original error thrown again. That the writer is now permanently refusing needs
  somewhere to be said.
- **A transient sink that threw.** The writer swallows it on purpose, because a sink
  taking the model call down with it would be worse. Swallowed must not mean swallowed
  into nothing.
- **A reader falling behind.** `readerLag` computes the number, and this is where
  `watchReaderLag` publishes it. A projection that died for good holds every deletion
  behind it, and the whole point of the number is that somebody is told.

None of these can become log events, and that is not an oversight. A stale-writer
rejection is a storage fact, and storage concerns stay out of the permanent envelope. A
record nothing can decode cannot be written about in the log it failed to be read from. A
poisoned writer is a writer that cannot write. The fault channel exists because the log
structurally cannot carry these.

## Sampling is a decision about a trace, never about an event

**The key is `traceId`, hashed and compared against a rate.** The decision is a pure
function of a field every event already carries, so every process reaches the same answer
about the same trace with no coordination and nothing recorded.

**The hash needed a mixing step, which building it found.** A plain FNV-1a (a common,
cheap string hash) spreads random ids evenly and clumped ids badly, and trace ids come
from the host: a counter, or a timestamp with a short suffix, both of which put nearly
all their variation at the end of the string. Measured, a host asking to keep a quarter
of its traces got a fifth. Five more operations on the end of the hash fix it, and the
rate then means what it says whatever the host names its traces.

**The key is `traceId` and never `runId`, and the reason matters.** Conversation-scoped
events have no `runId` at all, so a user editing a message while idle, a
`tool.call.expired` that outlived its run, and a deletion mark would have no key to hash.
Worse, a sub-run has its own `runId`, so hashing it would flip a separate coin for every
summarization and every judge: parent sampled, child dropped, which is the half-kept
trace this section exists to prevent. `traceId` is required in both scopes, and a sub-run
inherits its parent's, so one flip covers a whole tree of runs.

**An event with no run behind it gets whatever trace its caller passes**, and that is the
right answer. A suspension expiring, an approver answering an hour later, a deletion
mark: each arrives through a command carrying a `CommandContext`, which the host fills. A
host that mints a fresh trace for its expiry sweep gets one sampling decision for the
sweep, which is what somebody debugging a sweep wants. A host that wants the expiry tied
to the run that suspended passes that run's `traceId`.

**A trace carried in from outside gets its decision honored for free**, because the host
puts the inbound trace id into `CommandContext` and both systems hash the same string.
`packages/http` does this on the two routes that write: it takes the id out of a
`traceparent` header, adopts it unchanged, and mints a fresh one only when the header is
missing or malformed. The parse is strict, lowercase hex, exact lengths, no all-zero ids,
because this is untrusted input that lands in the envelope of every event the request
produces, and a header that cannot be trusted is better replaced than cleaned up.

**Faults are always kept, whatever the rate says.** A sampler that throws away
ninety-nine faults in a hundred is not a diagnostics system. The price is worth stating
plainly, because it will confuse someone at three in the morning: a fault kept out of an
unsampled trace arrives with nothing around it, the failure and none of the steps that
led to it. The alternative, holding every trace in memory until it finishes so a late
fault could retroactively keep it, trades a bounded confusion for unbounded memory plus a
rule about when a trace is over, and nothing can say when a run that stopped writing is
over. The confusion is chosen, and written down.

**The default rate keeps everything.** Every rate is wrong for somebody, and the two ways
of being wrong are different sizes. Too high costs money quietly, on a bill somebody
reads at month end. Too low costs an incident loudly, at the moment the trace that would
have explained it turns out not to exist. The default belongs on the side where a host
discovers a cost instead of a gap, so sampling is a thing a host turns on.

## No store, no checkpoint, never in the deletion register

Audit keeps records because somebody will ask months later. Metrics keeps records because
a bill is a query over them. Diagnostics hands everything to a destination and forgets
it. Three things follow, and the third is a rule, never a guarantee:

1. No store means no checkpoint, because there is nothing whose durability a checkpoint
   would be claiming.
2. No checkpoint means it is not a `Projection`. `createProjection` is built around
   output-then-checkpoint, which is a rule about a store. Diagnostics is a `StreamHub`
   subscriber that starts at the tail.
3. Not a projection means **it must never be listed in the deletion register**
   ([`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md)).

The register is host configuration, and nothing can detect the mistake. A registered
reader with no checkpoint row counts as position 0 and holds everything, so listing
diagnostics is the worst entry the register can hold. It freezes the destruction of every
conversation in the tenant, quietly, and the gate cannot tell it from a real reader that
never got started. The failure surfaces through `readerLag`, and only if somebody looks.

**Starting at the tail is the same decision seen from the other side.** A restarted
diagnostics reader has a gap where it was down, which is correct for this sink and would
be wrong for the others: short retention and best-effort delivery mean the gap is already
inside what was promised. One refinement came from building it: the rule splits by
stream. A conversation stream joins at the end, because it is long-lived and its history
is not what anyone is debugging. A run stream starts at 1, because a stream discovery
just found has almost nothing in it, and joining part-way would keep the second half of a
trace, the exact thing the sampling section avoids. Finding the tail costs nothing,
because the shared hub already reports the moment a subscriber has everything the log
held when it joined.

## Shape, never content

**Diagnostics forwards metadata about content and never the content.** A `ContentPart`
reaches the destination as its `mediaType`, `bytes`, `hash`, and `tags`. Never `data`,
never a resolved `ref`, and never `preview`. `preview` is worth naming because it gets
forwarded by accident: typed as an optional debugging aid, it looks like metadata sitting
among the metadata, and it is content bytes. It goes nowhere.

The reasoning inverts what the guarantees suggest. Diagnostics has the loosest delivery
guarantee of the five views and needs the tightest hand on content, because it is the
only one whose destination the framework knows nothing about. The client can filter by
tag because the client's trust level is known and fixed. A diagnostics destination is a
host-supplied interface that usually sends data to another machine, often one another
company runs, and a config flag that revealed content would be one edit away from sending
user messages to a third party. A host that genuinely needs content in its diagnostics
writes a destination that reads the log itself. That is more work on purpose: it puts the
decision in host code where a security review can see it, instead of in a configuration
value nobody reviews.

## Severity is derived, never recorded

The envelope carries no severity and no visibility hints, because those are per-view
concerns and stamping them into permanent events would couple the views the log exists to
keep apart. Diagnostics is the view that most wants a severity field, so here is what it
does instead: severity comes from the event type. A `*.failed`, `*.denied`, or
`*.expired` is a problem. A `run.cancelled` is an outcome someone asked for. A
`*.retried` warns, because the framework recovered from a service error on its own and
the event exists to explain the wait, not to wake somebody. Everything else is ordinary. The mapping lives in the diagnostics package, where it can change in a
point release, which is exactly the property a recorded number would lose. Faults are
their own severity by construction: nothing on that channel is ordinary.

## Two things that come from outside the log

**Client-measured time to first token.** [`metrics.md`](./metrics.md) fixes its own
number as provider-measured at the adapter, and says the client's number is a different
measurement taken in a different place. This is where it arrives: a client measures it,
reports it, and it is labeled client-measured at the destination. It never becomes a log
event, because the framework did not witness it, and an event is a record of something
the framework saw.

**Stalled runs are a query, never a record.** A run whose stream ends at
`model.request.started` is either a slow model or a process that died, and nothing in
the log tells the two apart. A host that has just started knows which, and its recovery
closes the request so metrics can count it. Until then the case surfaces as a question
asked of the log on demand: list the streams, look at each one's last record. That needs `listStreams` and a read, and no store, no state at all. Going and looking
wins wherever it works, because it holds nothing and so can never be stale or hold a
deletion.

## Framework logic, host destination

The framework decides what is worth reporting: which events form a trace, how severity is
derived, what a fault record contains, what sampling keeps. The host decides where it
goes, behind a small interface, and the framework ships an in-process default.

The interface is best-effort in its type, never merely in its documentation: emitting
returns nothing, is never awaited, and a destination that throws has its error swallowed
the way a transient sink's already is. A diagnostics destination that can stall a run
will one day take production down, and the only reliable prevention is giving the caller
nothing to wait on.

**Where diagnostics stops and a logger starts.** The framework does not own the logger.
The line between them: faults are diagnostics' input, and a logger is one possible
destination. A host that wants framework faults in the same file as its application logs
writes a destination that forwards to its logger.

**The shipped destination writes a file, one record per line, and rotates it.** A table
in the log's own database was the obvious choice and the wrong one twice over. The
reference driver is `node:sqlite`, which is synchronous, so writing there inside `emit`
would put disk latency in the middle of a model call, the exact thing an unawaitable sink
exists to prevent. And rows sitting next to the audit and metrics rows invite the one
mistake this subsystem can make: being added to the deletion register because it looks
like its neighbors. A file buffers in memory, returns immediately, and ages out by
deleting itself.

One consequence said out loud: **a deletion cannot reach a host's diagnostics
destination.** Destroying a conversation removes its events, content, and blobs, and has
no reach into another company's tracing service. What keeps the promise there is that
diagnostics forwards no content and keeps retention short. The first is the framework's
to enforce and does most of the work. The second is host policy this page can only
describe.

## Nothing here needed a new permanent field

Permanent fields go in early even when nothing reads them, and anything that only reads
can trail. Diagnostics is the reading kind, input by input. The log rows are events already written
for other reasons. Sampling derives from `traceId`, which every event already carries.
Transient events were never permanent. Faults structurally cannot be events. Severity
derives from type. Client timing is a measurement, never an event.
Sampling is the row that could have gone the other way: recording the decision as a
`sampled` flag on `run.started` is the obvious design, and it would have put a permanent
field on a permanent event for the benefit of a short-retention best-effort view.
Deriving it costs a hash.

## Still to decide

**Whether a fault deserves a durable event after all.** Not the ones above, which cannot
be events. But a host operating at scale may want "this conversation's audit reader has
been stuck for six hours" to be a fact with a retention policy instead of a line in a
tracing service that ages out in a week. That is a new event type in a new scope,
additive and ignorable by old readers, and it wants a real operator asking for it.

**Whether streamed deltas are worth forwarding at full fidelity.** A sampled trace that
keeps every token delta is the largest thing diagnostics produces, and most of the value
is in the timing. Keeping arrival times and dropping the text would be much smaller and
is probably enough, and "probably enough" is a thing to check against a real incident
before building it in.
