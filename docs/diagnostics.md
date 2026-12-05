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

Diagnostics is one of the five readers of the log described in
[`event-log.md`](./event-log.md). It samples, keeps records for a short time, describes
content by its shape only, and makes a best effort.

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

## Sampling, shape, and severity

Which traces are kept, how content is described, and how severity is worked out are on
[`diagnostics-sampling.md`](./diagnostics-sampling.md).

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
trace, the exact thing sampling by trace avoids
([`diagnostics-sampling.md`](./diagnostics-sampling.md)). Finding the tail costs nothing,
because the shared hub already reports the moment a subscriber has everything the log
held when it joined.

A host lets go of one conversation with `unfollowConversation`, which stops looking for
its new runs and closes its streams. Following it again starts fresh. Each run stream
starts over at seq 1, so a destination can see a past run's trace a second time, just as
it can after a restart.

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

## Open issues

- Durable events for faults ([#37](https://github.com/rrharvey/whorl/issues/37))
- Delta text in sampled traces ([#38](https://github.com/rrharvey/whorl/issues/38))
