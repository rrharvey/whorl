# Diagnostics

Where the framework reports what it saw, what it dropped, and what broke.

Not covered here: dashboards, alerting, and the wire formats a host sends to — OTLP, statsd,
a log file, a hosted tracing service. Those are destination concerns, described at the end.

## Diagnostics is the only sink that is not just a projection

The other four sinks read the durable log and nothing else. Diagnostics reads three things,
and the third is what makes it its own subsystem rather than a sixth projection:

| Input                     | What it is                                                         | Why the log alone will not do                      |
| ------------------------- | ------------------------------------------------------------------ | -------------------------------------------------- |
| **The durable log**       | Sampled traces of runs — steps, model calls, tool calls            | Nothing; this part really is a reader              |
| **The transient channel** | Token deltas and partial tool arguments                            | Transient events never enter the log, by design    |
| **Faults**                | A rejected write, a record nothing could decode, a sink that threw | These are not events and never will be — see below |

The first two are reading. The third is the reason this document exists. A framework has
failures that are not facts about a conversation, and today most of them are caught, handled,
and then vanish with nobody told.

Its row in the sinks table, with one amendment:

|                 | Fidelity                                    | Retention                           | Redaction                              | Delivery guarantee |
| --------------- | ------------------------------------------- | ----------------------------------- | -------------------------------------- | ------------------ |
| **Diagnostics** | Sampled — whole traces, never single events | Short, and owned by the destination | Metadata only; never any content bytes | Best effort        |

**The amendment is redaction.** `event-log.md` says payload-tagged, which reads as tag-driven
filtering in the shape `packages/client` already uses for `revealTags`. This document tightens
it to metadata only, and the argument is in "Shape, never content" below. Restated here rather
than changed quietly, because the sinks table is where someone will go looking.

## The three inputs

### The durable log, sampled

An ordinary reader of the log, with one difference: it does not read all of it. Sampling is
the next section.

What it produces per trace is the run's shape — which steps ran, which model calls and tool
calls they made, how long each took, what each one's outcome was. Every one of those is
already derivable from durable events, exactly as it is for metrics. Diagnostics differs from
metrics in what it does with them: metrics adds them up, diagnostics keeps them in order so
someone can read one trace end to end and see where it went wrong.

### The transient channel

Deltas are the only place some things are ever visible. When a model streams for forty seconds
and then the connection breaks, the deltas are the record of what arrived. The durable log
gets `model.response.failed` with whatever partial usage the provider surfaced, which says the
call broke and not where it got to.

**Diagnostics subscribes at the writer, not at the delta bus.** `DeltaBus` in `packages/http`
is fan-out to connected clients, keyed by conversation. Diagnostics is not a client, and it has
to work in a process with no HTTP host at all — a batch job, an eval run, a compaction. The
writer's own `sink` is the only place every transient event passes regardless of who is
listening.

**The writer keeps one sink, and a tee composes them.** `RunWriterOptions.sink` is singular
today, and a host that wants both a client and diagnostics needs both. Growing the field to a
list looks like the smaller change and is not: the writer swallows what a sink throws, so a
list would make the writer answer "one of them threw, do the rest still run" — which is
composition logic living in the wrong place. A `tee` helper answers it once, where a reader can
see the answer.

### Faults that never become events

The list of things that go wrong and have nowhere to be reported, all of them real today:

- **A write rejected for a stale epoch.** The driver's fencing check rejects a writer that has
  been replaced, and `storage-driver.md` already says the zombie halts "and diagnostics can say
  what happened." Nothing currently can. The epoch is deliberately kept out of every event, so
  this cannot become one.
- **A record nothing could decode.** `UnreadableRecordError` stops a projection where it stands.
  The projections surface it through an `onError` callback that has no standard destination, so
  each host invents one or drops it.
- **A writer poisoned by a failed flush.** After a failed append the buffer's standing against
  disk is unknown, so the writer refuses everything after it. Callers see the original error
  thrown again; that the writer is now permanently refusing is not reported anywhere.
- **A transient sink that threw.** The writer swallows it on purpose, because a sink taking the
  model call down with it would be worse. Swallowed today means swallowed into nothing.
- **A reader falling behind.** `readerLag` computes the number and nothing publishes it on a
  schedule. A projection that died for good holds every deletion behind it, and the whole point
  of that number is that somebody is told.

**None of these can become log events, and that is not an oversight.** A stale epoch is a
storage fact, and the taxonomy's rule is that storage concerns stay out of a permanent envelope.
A record nothing can decode cannot be written about in the log it failed to be read from. A
poisoned writer is a writer that cannot write. The fault channel exists because the log
structurally cannot carry these, not because carrying them would be inconvenient.

## Sampling is a decision about a trace, not about an event

**The key is `traceId`, hashed, compared against a rate.** The decision is a pure function of a
field every event already carries, so every process reaches the same answer about the same trace
with no coordination and nothing recorded.

**The hash needs a mixing step, which building it found.** A plain FNV-1a spreads random ids
evenly and clumped ids badly, and trace ids come from the host — a counter, or a timestamp with a
short suffix, both put nearly all their variation at the end of the string. Measured, a host
asking to keep a quarter of its traces got a fifth. Five more operations on the end of the hash
fix it, and the rate then means what it says whatever the host names its traces.

**Not `runId`, and the reason matters.** Conversation-scoped events have no `runId` at all — the
type says `runId?: never` — so a user editing a message while idle, a `tool.call.expired` that
outlived its run, and a deletion mark would have no key to hash. Worse, a sub-run has its own
`runId`, so hashing it flips a separate coin for every compaction and every judge: the parent
sampled and the child dropped, which is the half-kept trace this whole section exists to prevent.
`traceId` is required in both scopes and a sub-run inherits its parent's, so one flip covers a
whole tree of runs.

**An event with no run behind it gets whatever trace its caller passes**, and that is the right
answer rather than a hole in the argument. A suspension expiring, an approver answering an hour
later, a conversation being marked deleted — each arrives through a command carrying a
`CommandContext`, and the host fills it. These are conversation-scope facts, not steps in a run's
trace, so a host that mints a fresh trace for its expiry sweep gets one sampling decision for that
sweep, which is what somebody debugging a sweep wants. A host that wants an expiry tied back to
the run that suspended passes that run's `traceId`, and the seam for doing so already exists.

**A host that carries a trace in from outside gets its decision honored for free.** `traceId`
comes from `CommandContext`, which the host fills. A host that reads an inbound trace header puts
that value in, and its sampling and the framework's agree because they are hashing the same
string. A host that mints one instead gets uniform sampling over its own traffic. Both work; the
first is better and costs the host a header read.

`packages/http` does that read on the two routes that write. It takes the trace id out of a
`traceparent` header and adopts it unchanged, and mints a fresh one only when the header is missing
or malformed. Its read routes ignore the header, because they build no `CommandContext` and a trace
id nothing carries into an event is not worth threading. Two things about it are worth copying into
another host. The id goes in exactly as sent, because the point is that one
string finds the trace in both systems. And the parse is strict — lowercase hex, exact lengths, no
all-zero ids — because this is untrusted input that ends up in the envelope of every event the
request produces, and a header that cannot be trusted is better replaced than sanitized.

**Faults are always kept, whatever the rate says.** A sampler set to one in a hundred that throws
away ninety-nine faults out of a hundred is not a diagnostics system. So the rate governs the
ordinary trace, and anything on the fault channel goes regardless.

The price is worth stating plainly, because it is the thing that will confuse someone at three in
the morning: **a fault kept out of an unsampled trace arrives with nothing around it.** You get
the failure and none of the steps that led to it. The alternative is holding every trace in
memory until it finishes so a late fault can retroactively keep it, which trades a bounded
confusion for unbounded memory and a rule about when a trace is over — and nothing can say when a
run that stopped writing is over. So the confusion is chosen, and written down here.

**The default rate keeps everything.** `SAMPLE_ALL` is what a host that says nothing gets, and
sampling is a thing a host turns on rather than a thing it discovers it needed.

Every rate is wrong for somebody, and the two ways of being wrong are not the same size. Too
high costs money, quietly, on a bill somebody reads at the end of the month. Too low costs an
incident, loudly, at the moment the trace that would have explained it turns out not to exist.
The framework picked neither the destination nor the bill — the host picked both — so the
default belongs on the side where a host discovers the cost rather than discovers the gap. That
is also the same reasoning as the paragraph above: the confusing case is the one you can still
recover from.

## Best effort means it must never hold a deletion

**Diagnostics has no store.** Audit keeps records because somebody will ask what happened months
later. Metrics keeps records because a bill is a query over them. Diagnostics hands everything to
a destination and forgets it, so there is nothing to keep.

Two things follow from that, and then a third that does not follow and has to be enforced:

1. No store means **no checkpoint**. There is nothing whose durability a checkpoint would be
   claiming.
2. No checkpoint means **it is not a `Projection`**. `createProjection` is built around the rule
   that records go durable before the checkpoint moves, which is a rule about a store. Diagnostics
   is a `StreamHub` subscriber that starts at the tail.
3. Not a projection means **it must never be listed in the deletion register**.

That third one is the whole reason to be strict about the first, and it is a rule rather than a
guarantee — which is exactly why it is written here in bold instead of left to be inferred.

**The register is host configuration, and nothing can detect this mistake.** A registered reader
with no checkpoint counts as position 0 and holds everything. So listing diagnostics is not a
harmless entry that gets ignored; it is the worst entry the register can hold, freezing the
destruction of every conversation in the tenant, quietly, with each stream showing its full length
as lag. The gate cannot tell that from a real reader that has genuinely never got started, because
from the driver's side the two are the same missing row.

The failure surfaces through `readerLag` and only if somebody looks. Which is the second half of
the fault list above: the number exists, nothing publishes it on a schedule, and this is one of
the things that goes unnoticed until a user asks why their deleted conversation is still there.

**Starting at the tail rather than at zero is the same decision seen from the other side.** A
restarted diagnostics reader has a gap where it was down. That is correct for this sink and would
be wrong for either of the other two: short retention and best-effort delivery mean the gap is
already inside what was promised, and reading a week of history to fill it would cost more than
the answer is worth.

**Which is only true of a conversation stream, and building it is what made that clear.** "Start
at the tail" and "never keep half a trace" are both rules in this document, and on a run stream
they contradict each other: a run stream is short and lives once, so joining it part-way hands
over the second half of a trace and nothing else — the exact thing the sampling section spends a
page avoiding. So the rule splits by stream. A conversation stream joins at the end, because it
is long-lived and its history is not what anyone is debugging. A run stream starts at seq 1,
because a stream discovery has just found has almost nothing in it, which makes the beginning both
cheap and complete.

It costs nothing to find the tail, either. The shared hub already reports when a subscriber holds
everything the log had when it joined, and that moment is exactly where history ends — so the
conversation stream drops records until then without decoding them, and no separate walk to the
end is needed.

`MemoryMetricsStore` documents two ways a store that does not survive a restart can avoid being
paired with a checkpoint that does. This is a third way — never be a checkpointing reader at all
— and it is available here only because there is no store. A sink that starts keeping things
loses it.

## Shape, never content

**Diagnostics forwards metadata about content and never the content itself.** A `ContentPart`
reaches the destination as its `mediaType`, `bytes`, `hash`, and `tags`. Never `data`, never a
resolved `ref`, and never `preview`.

`preview` is worth naming on its own, because it is the one that gets forwarded by accident. It is
typed as an optional debugging aid — the first few characters of referenced content — which makes
it look like metadata sitting among the metadata. It is content bytes. It goes nowhere.

**The reasoning inverts what the guarantees suggest.** Diagnostics has the loosest delivery
guarantee of the five sinks, and needs the tightest hand on content, because it is the only one
whose destination the framework knows nothing about. The client projection can filter by tag
because the client's trust level is known and fixed: it is the least trusted consumer, and
`revealTags` encodes exactly that. A diagnostics destination is a host-supplied interface that
usually sends data to another machine, often one another company runs. There is no tag setting
that is right for all of those, and a config flag that reveals content would be one edit away from
sending user messages to a third party.

So a host that genuinely needs content in its diagnostics writes a destination that reads the log
itself. That is more work on purpose. It puts the decision in host code where a security review
can see it, rather than in a configuration value nobody reviews.

**The raw-log security boundary applies here as it does to metrics.** Diagnostics is a new log
consumer and gets the same review. It is cheap to pass — it resolves no content — and it is not
exempt.

## Severity is derived, never recorded

The taxonomy already settled that the envelope carries no severity and no sink hints, on the
grounds that those are projection concerns and putting them in the envelope re-couples the sinks
the log exists to keep apart. Diagnostics is the projection that most wants to read a severity
field, so it is worth saying what it does instead.

**Severity comes from the event type.** A `*.failed`, `*.denied`, or `*.expired` is a problem; a
`run.cancelled` is an outcome someone asked for; everything else is ordinary. The mapping lives in
the diagnostics package where it can change in a point release, which is exactly the property that
would be lost by writing a number into permanent events.

Faults are their own severity by construction. Nothing on that channel is ordinary.

## Two things that come from outside the log

**Client-perceived time to first token.** `metrics-and-cost.md` fixes its own TTFT as
provider-measured, at the adapter, one process and one clock — and says that the client's number
is a different measurement taken in a different place, reported through diagnostics and never
retrofitted onto the metrics field. This is where it arrives. A client measures it and reports it,
and it is labeled as client-measured at the destination.

It does not become a log event. The framework did not witness it, and an event is a record of
something the framework saw. A number a client asserts about its own render loop is a measurement,
and measurements go to the destination.

**Stalled runs are a query, not a record.** Metrics deliberately emits nothing for a run whose
stream ends at `model.request.started`, because nothing distinguishes a process that died from a
run waiting on a client-side tool that will answer in an hour. Inventing a timeout there would
invent spend. The case surfaces instead as a question asked of the log on demand — list the
streams, look at each one's last record — which needs `listStreams` and a read, and no projection,
no store, and no state at all.

That is the general shape for anything like it. Diagnostics answers some questions by keeping
things and others by going and looking, and going and looking is preferred wherever it works,
because it holds nothing and so can never be stale or hold a deletion.

## Framework logic, host destination

The same split metrics takes, one level up.

**The framework decides what is worth reporting**: which events form a trace, how severity is
derived, what a fault record contains, what sampling keeps. **The host decides where it goes.**
The destination is a small interface, and the framework ships an in-process default that prints
and nothing else.

The interface is best-effort in its type, not merely in its documentation: emitting returns
nothing, is never awaited, and a destination that throws has its error swallowed the way a
transient sink's already is. A diagnostics destination that can stall a run is a diagnostics
destination that will one day take production down, and the only reliable way to prevent that is
to give the caller nothing to wait on.

**Where diagnostics stops and a logger starts.** The framework does not own the logger, and losing
a diagnostic line is harmless — both already settled. The line between them: faults are
diagnostics' _input_, and a logger is one possible _destination_. A host that wants its framework
faults in the same file as its application logs writes a destination that forwards to its logger.
The framework still does not own the logger, and it does not have to, because it never writes to
one.

**Retention belongs entirely to the destination**, since the framework keeps nothing. This is the
posture `metrics-and-cost.md` names as its working assumption for metrics retention, so settling
it here gives that assumption something real to stand on.

**The destination that ships with it writes a file, one record per line, and rotates it.** A table
in the log's own database was the obvious choice — it is where audit and metrics put their rows —
and it is the wrong one twice over. The reference driver is `node:sqlite`, which is synchronous,
so writing there inside `emit` would put disk latency in the middle of a model call, which is the
thing a sink that cannot be awaited exists to prevent. And rows in that file next to the other two
readers' rows invite the one mistake this subsystem can make, which is being added to the deletion
register because it looks like its neighbours. A file buffers in memory, returns immediately, and
ages out by deleting itself.

The same argument says why this is not the `sqlite-stores` situation. That package exists because
it needs record shapes from the projections and table shapes from the driver at once, and nothing
below both could hold them. A destination needs a record type and a filesystem.

One consequence has to be said out loud rather than left to be discovered. **A deletion cascade
cannot reach a host's diagnostics destination.** Deleting a conversation destroys its events, its
content, and its blobs, and it has no reach into another company's tracing service. What keeps the
promise there is that diagnostics forwards no content and keeps its retention short — the first is
the framework's to enforce and does most of the work, and the second is host policy this document
can only describe.

## Nothing here needs a new permanent field

The ordering rule in `implementation-plan.md` says permanent fields go in early even when nothing
reads them, and anything that only reads can trail. Diagnostics is the reading kind, and it is
worth showing that per input rather than asserting it, because one design choice is what makes it
true rather than luck.

| Input             | Why nothing permanent is needed                                                      |
| ----------------- | ------------------------------------------------------------------------------------ |
| Durable log       | Reads events already written for other reasons, the way metrics does                 |
| Sampling          | Derived by hashing `traceId`, which is already required on every event               |
| Transient channel | Transient events never enter the log, so nothing there was ever permanent            |
| Faults            | Structurally cannot be events, as argued above                                       |
| Severity          | Derived from event type; the taxonomy already refused to record one                  |
| Client TTFT       | A measurement from outside, reported to the destination and never written to the log |

**Sampling is the row that could have gone the other way.** Recording the decision — a `sampled`
flag on `run.started`, say — is the obvious design, and it would have been a permanent field on a
permanent event added for the benefit of a short-retention best-effort sink. Deriving it from
`traceId` costs a hash and buys the whole subsystem out of the day-one list.

## Still to decide

**Whether a fault deserves a durable event after all.** Not the ones argued above, which cannot be
events. But a host operating this at scale may want "this conversation's audit reader has been
stuck for six hours" to be a fact with a retention policy rather than a line in a tracing service
that ages out in a week. That is a new event type in a new scope, additive under must-ignore, and
it wants a real operator asking for it rather than a guess.

**Whether transient deltas are worth forwarding at full fidelity.** A sampled trace that keeps
every token delta is the largest thing diagnostics produces by a wide margin, and most of the value
is in the timing rather than the text. Keeping arrival times and dropping the content would be
much smaller and is probably enough, but "probably enough" is a thing to check against a real
incident before building it in.
