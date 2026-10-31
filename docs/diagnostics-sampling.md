# Sampling, shape, and severity

Diagnostics (`whorl-diagnostics`) decides three things about every record it hands to a
host's destination. It decides whether the record's trace is kept at all. It decides how
much of any content the record may describe. And it decides how serious the record is.
This page covers all three.

Sampling keeps or drops whole traces, never single events. The key is the event's
`traceId`, hashed and compared against a rate. Every event carries a `traceId`, and a
sub-run inherits its parent's, so one decision covers a whole tree of runs and every
process reaches the same answer without talking to the others.
Faults are always kept, whatever the rate. The default rate keeps everything, because a
missing trace costs more than a large bill.

Diagnostics forwards the shape of content and never the content. A content part reaches
the destination as its media type, size, hash, and tags. Its bytes, a resolved reference,
and its preview never leave. The destination is often another company's tracing service,
so a host that truly needs content there has to write code that reads the log itself,
where a security review can see it.

Severity comes from the event type, never from a field on the event. A failed, denied,
or expired event is a problem. A retry is a warning. A cancelled run is an outcome
somebody asked for.

The inputs, the destination, and why diagnostics keeps no store are on
[`diagnostics.md`](./diagnostics.md).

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

## Open issues

- Delta text in sampled traces ([#38](https://github.com/rrharvey/whorl/issues/38))
