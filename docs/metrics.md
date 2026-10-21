# Metrics and cost

The metrics projection (`whorl-metrics`) reads the durable log and derives every number a
host wants to watch: latency per model call and per tool call, steps per run, token
counts, cache hits, failure rates, and time to first token. There is no second
measurement path threaded through the loop, because metrics code sprinkled through a loop
is the most common way frameworks end up with a latency number that disagrees with the
trace. If the log wrote it, metrics can compute it, and the two can never disagree.

Cost follows one rule: events record tokens, never dollars. The projection multiplies
recorded token counts through a price sheet the host supplies, and stamps every cost row
with the sheet's version, so any figure can be re-derived and any pricing correction is a
re-run instead of an argument. The framework ships the meter and no prices: a host that
supplies no sheet gets full token counts and latency, and every cost figure reads
`unpriced` with a named reason. The projection never guesses. A model the sheet does not
know, a usage field with no rate behind it, or a response with no usage at all each
produce a named reason and no number, because a figure that looks whole and is not would
be believed.

What this page does not cover: dashboards, alerting, and host-side transport like
Prometheus or OTLP. The framework computes rows. Where they go and how long they live is
the host's business.

## Metrics is the fifth projection

Its row in the table from [`event-log.md`](./event-log.md):

|             | Fidelity                                                  | Retention                          | Redaction                                                           | Delivery guarantee                      |
| ----------- | --------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------- | --------------------------------------- |
| **Metrics** | Structured subset — counts, timings, usage; never content | Medium; totals long, samples short | Trivial by construction — reads numbers and versions, never content | At-least-once; drops duplicates by `id` |

Most of what a metrics system wants is already derivable from durable events, so the
projection computes it instead of recording it again:

| Metric                             | Source                                                       |
| ---------------------------------- | ------------------------------------------------------------ |
| Model latency (request → response) | `model.request.started.ts → model.response.completed.ts`     |
| Tool latency                       | `tool.call.started.ts → tool.call.completed.ts`              |
| Step latency, steps per run        | `step.*` pairs; log structure                                |
| Retries, failure rates             | `model.request.retried` and `*.failed` counts over attempts  |
| Suspension wait time               | `tool.call.completed.durationMs` — see the corrections below |
| Summarization and judge spend      | Sub-runs via `parentRunId`, already metered as runs          |
| A tool's own model calls           | A sub-run the tool's meter opens, metered the same way       |
| A tool's other paid spend          | `spend` on `tool.call.completed` and `tool.call.failed`      |
| Token counts, cache hits           | The `usage` block on `model.response.completed`              |
| Time to first token, tokens/sec    | Stream timing on the same event                              |

**A retried request explains its own latency.** The model-call row carries `retryCount`
and `retryWaitMs` when the adapter retried the request, summed off the
`model.request.retried` events between the request and its response. Latency stays
response minus request, and the waits sit inside it. A call that took 1.2 minutes with
`retryWaitMs` near that number was throttled, not slow.

**Using `ts` here is legal, and the boundary is worth stating.** The envelope bans `ts`
from ordering. Latency within one stream is a subtraction between two timestamps written
by a single writer against a single clock, which claims no ordering. Timing across
streams, like parent-to-child spawn latency, inherits ordinary clock-skew caveats, and
the projection reports it as approximate.

**At-least-once plus drop-duplicates-by-`id` is what makes the meter billable.** The
consumer contract already says a redelivered event is legal and `id` is the key, which is
exactly the property a billing-grade meter usually has to build for itself. A metrics
projection that double-counts a redelivery has a consumer bug.

**Eval isolation comes free.** Production metrics are never pointed at eval streams, and
an experiment's cost query points the same aggregation at exactly the streams reachable
from its runs' `experimentRef` fields. "Cost is a query, not an estimate" is true because
this projection exists.

A `runId` total walks `parentRunId` and picks up every sub-run beneath it, because a
sub-run's spend is part of its parent's bill. Known bug: an `experimentRef` total misses
sub-run spend ([#55](https://github.com/rrharvey/whorl/issues/55)).

**The raw-log security boundary applies unchanged.** The metrics projection is a log
consumer and gets the same security review as any other. Cheap to pass, since it resolves
no content, and not exempt.

## The two facts the log could not otherwise yield

Both are payload additions to events that already exist, and neither touches the
envelope. The field definitions live in
[`events-reference.md`](./events-reference.md).

**`usage` on `model.response.completed`.** `usage.normalized` carries the portable
subset. `usage.provider` carries the provider's raw object verbatim, because providers
disagree about what they report. Usage is per-response, never cumulative: run totals are
the projection's job, not the emitter's. Interrupted spend is not invisible spend either:
`model.response.failed` and `run.cancelled` carry whatever partial usage the provider
surfaced, and where it reported nothing, the projection may estimate from the delta count
and labels the result an estimate.

**Stream timing on the same events.** `firstTokenAt` and `lastTokenAt`, measured by the
model adapter. The redundancy rule from
[`surviving-a-crash.md`](./surviving-a-crash.md) requires this: the arrival of the first
token is otherwise witnessed only by the droppable streaming channel, and a fact that
exists only there violates the rule the whole durability split rests on.

Measuring at the adapter is the definition, never an implementation detail: one process,
one clock, no skew between the request timestamp and the first-token timestamp. It also
fixes which number this is: **provider time-to-first-token**, from request sent to first
token received at the adapter. What a user perceives additionally includes the streaming
channel, the network, and the client's render loop. That is a different number measured
in a different place, reported through diagnostics if anyone wants it, and never
retrofitted onto this field. The projection derives time to first token as
`firstTokenAt − model.request.started.ts`, and output tokens per second as
`outputTokens / (lastTokenAt − firstTokenAt)`.

These fields cost no new disk waits. `model.response.completed` rides the
response-completion flush the durability rules already pay for, and the fields add a few
dozen bytes to two events.

## A tool's own spend

A tool can spend money the run never sees. A scorer calls a model, a lookup calls an
embedding API, and a search tool pays per query. The handler records that spend through
`context.meter`, and the projection meters it with rules it already had. Spend a handler
makes without the meter reaches no record, so no row and no spend cap can see it.

**A tool's model call is one step of a sub-run.** `meter.model` opens a run beneath the
run that called the tool, the way a compaction does. That run's `run.started` carries
`parentRunId`, and its envelope names the `toolCallId` of the call that opened it. Each
model call is one step on it, with the same `model.request.started` and
`model.response.completed` a loop step writes. The projection turns each one into an
ordinary model-call row. A run's total picks those rows up by walking `parentRunId`, and
a conversation's total picks them up because the sub-run lives in the same conversation.

We chose a sub-run over usage reported on the tool result. A sub-run gives each call its
own latency, time to first token, and failure record, and the projection needed no new
rules to read it. The sub-run appends nothing to the conversation tree. A compaction's
summary is conversation content. A scorer's verdict is not, and it reaches the model only
through the tool's own result.

**The sub-run records what the tool asked the model.** A loop step writes
`context.assembled`, which rebuilds the request from the conversation. A tool's call reads
nothing from the conversation, so it has no recipe to rebuild from. The tool hands
`meter.model` the request body as JSON text. The meter writes it as `request` on
`model.request.started`, before the call goes out, and takes `renderedBytes` from its
length. A tool cannot make a metered call without leaving this record, because `body` is a
required field of the request. The record is the body the tool built, not the bytes on the
wire, since a client library may reshape it on the way out. The meter tags it `internal`
and does not scan it for secrets.

**It also records what the model answered.** A loop step's answer is the message it
appends. A tool's call appends nothing, so the reply a tool hands back from `send` carries
a required `body`, the provider's response as JSON text. The meter writes it as
`response` on `model.response.completed`, tagged `internal`, beside the usage. A tool
keeps the whole response, including one it then rejects as malformed. That answer is the
one a reader most wants to see, and its tokens are still spend. A call whose `send` threw
has no response and records none.

**A request may name its purpose.** `purpose` is a short name such as `fit-score` or
`extract`, at most 64 characters. The meter records it on `model.request.started`, and
the projection copies it onto the model-call row, so spend can be summed per purpose
without reading a body. It is a name the caller chose, never content, so the row may hold
it. The meter refuses an empty or longer one with a `TypeError` before the call opens a
run.

**Any other spend rides on the tool call's outcome event.** `meter.spend('search/query',
1)` adds a quantity under a name. The loop writes the totals as `spend` on
`tool.call.completed` or `tool.call.failed`, so a tool that paid and then threw still
reports what it paid. The tool-call row carries the quantities, and the price sheet's
`priceForMeter` prices them per unit. A name the sheet has no rate for makes the row
`unpriced`, with the name in `field`. We added no event for this. The outcome event
already closes the span the spend happened in, and it holds one entry per name, so it
does not grow with how much the tool did.

A token ceiling does not see this second kind, because it is not tokens. A cost ceiling
sees it once the sheet prices the meter.

**The meter runs a tool's model calls one at a time.** The projection pairs a request
with its response by holding one open request per stream, because the loop makes one
model call per step. Two calls in flight on one sub-run would be paired wrongly, so a tool
that starts two at once gets them in turn.

**A replay spends none of it.** The eval shim answers a tool call before any handler
runs, so a replayed tool makes no model calls and reports no spend. The recorded answer
already holds what the tool's model said.
[`eval-replay.md`](./eval-replay.md#where-every-impurity-goes) has the rule.

## A model call outside any turn

A host also calls models for work that is no turn and no tool call: reading a recipe off
a web page, checking one for allergens. `recordModelCall` records one of those the way a
tool's call is recorded. It writes a run of kind `call` with one step. The request body
is on `model.request.started`, written before the call goes out, and the response body is
on `model.response.completed`. A `purpose` on the request says which kind of background
work the call was, so an import and an allergen check part ways on the row. The projection
meters it as a model-call row with no `parentRunId`, and it counts toward the
conversation it was recorded under.

**The run goes in a conversation the host names, and no writer is opened on it.** The
conversation is the unit of deletion, so a host that wants these calls erased with a
household's data records them in a conversation under that household's tenant. A
conversation writer takes over the conversation's writer slot, so calls from two
requests at once would cut each other off. Pooling a writer per household would avoid
that, and would hold one in memory for every household until a sweep closed it. A call
needs neither. It writes only to its own run stream, and a run stream's writer slot is
its own. Nothing is held between calls.

What a writer would have enforced, the call checks. Before each call it reads the
conversation's stream and refuses with `conversation-deleted` if it finds the deletion
mark. A conversation never opened has no stream and counts as live. A destroyed
conversation refuses a new stream and a new blob at the driver.

**A large body is kept as a blob.** `blobBodiesOver` sets the size past which the body
goes in the conversation's blob store and the event carries a `ref`. A call that sends
images or a whole page sets it, so one event does not hold megabytes. The blob is
written before the event. A destroyed conversation refuses the request's blob, and the
call is refused with it, because falling back to inline text would write what the destroy
meant to prevent. The response is the other way round. The call has been paid for by the
time it comes back, so a response whose blob cannot be written rides inline, and the
usage beside it still reaches the log. A conversation destroyed during the call refuses
that event too, and `recordModelCall` refuses with `conversation-deleted`. A tool's call follows the
loop's `blobStatementsOver`.

**Following the calls costs nothing per household when the host follows each run.**
`recordModelCall` takes `onRunOpened`, which hands the host the run's id before the
request goes out. The host passes it to the projection's `follow`, and the projection
lets go of the stream as soon as it has folded the run's ending. The checkpoint stays in
the store, and that is all the deletion gate reads. Nothing stays behind per household
or per call, and no discovery loop runs for the conversation.

A host that would rather follow the whole conversation calls `followConversation`.
That keeps one discovery loop and one follower on the conversation's own stream until
the host calls `unfollowConversation`. Each look for new streams asks the driver only for
streams created after the newest it has seen, and each stream that ended is released
once it is read through. The cost of following does not grow with the streams the
conversation has had. A restart still reads every stream once, to find which ended.

We gave these runs a kind of their own because a run with no parent used to mean a
turn. Scoring and listing code that keeps runs without a `parentRunId` would otherwise
treat each call as one.

## Cost is derived, never recorded

This is a deliberate non-recording, written down so nobody helpfully adds a `costUsd`
field to an event payload later.

**Events record tokens and versions. The projection applies a price sheet.** The model
and its version are already on the context record, the `usage` block supplies the
quantities, and the projection multiplies through a versioned price sheet, stamping
`priceSheetVersion` on every row it emits, so "why does this number say what it says" is
always answerable.

The argument is permanence. Prices change, providers issue retroactive corrections, hosts
negotiate private rates, and currencies move. A dollar figure baked into a permanent
event is wrong the first time any of that happens, with no legal way to fix it, because
events are never edited. Tokens are facts. Dollars are a policy applied to facts. Facts
go in events, and policy goes in projections. The payoff: recomputing an old experiment's
cost under a corrected sheet is a re-run over retained facts, exactly like widening the
audit filter, and bounded the same way.

**The framework ships the meter and none of the numbers.** A host that writes no code
gets a working per-run meter, every model call with its tokens, latency, and
time-to-first-token, rolled up by run, by conversation, and by experiment, and every cost
figure reads `unpriced` with a named reason until a sheet arrives. Supplying a sheet is
about ten lines.

**Public list prices were rejected as a default.** They are wrong for anyone with a
negotiated rate, and wrong quietly: a dashboard showing list price to a contracted
customer is a bigger error than showing nothing, because somebody will believe it. They
also go stale on the provider's schedule, which would turn the framework's release
cadence into a pricing dependency.

## Three corrections the build made

The design predated the code, and building the projection corrected it in three places.
They are recorded here because each one is the kind of thing a reader would otherwise
trust the older wording about.

**There is no `run.resumed` event.** An earlier version of the table derived suspension
wait time from `run.paused.ts → run.resumed.ts`, and no such event exists. What resume
actually writes is a `tool.call.completed` whose `durationMs` is the wait, plus a
`run.status.changed` marker on the conversation stream. The wait is recoverable, from a
different event on a different stream, and the projection reads it there.

**`run.cancelled` did not carry usage until the metrics work went in.** The field was
specified and never on the payload. Nothing had ever written a `run.cancelled`, because
cancellation surfaces as `model.response.failed` plus `run.failed`, so the fields went on
while the shape was still free to change, and the version stayed at 1 because no old
records existed to contradict it.

**A run whose process died mid-request used to be invisible spend.** Run events sat in
the buffer until the step's next flush, so a process killed mid-request left no durable
record that the request ever went out. The projection emitted nothing, and no cap could
see the spend. We rejected a staleness timeout as the fix, because it would replace a
fact with a clock and start inventing spend that may not have happened.

Two changes close it. The loop now flushes `model.request.started` to disk before the
request goes out, because a request is spend. And a host calls
`recoverAbandonedRequests` for a conversation when it starts, before it runs a turn
there. Each request still open in a run that never ended gets a
`model.request.abandoned`, then `step.failed` and `run.failed`, all with the code
`request-abandoned`. `whorl-serve` does this the first time it opens each conversation's
writer.

The projection reads that event as a model-call row with outcome `abandoned`. The row
carries no latency, because recovery's clock says when a later process noticed, which
measures nothing about the model. A host estimator receives `outcome: 'abandoned'` and
the request's `renderedBytes`, and what it returns is marked `estimated`. With no
estimate, the totals count the row in `unmetered`. A spend cap should treat `unmetered`
the way it treats `unpriced`, and the eval runner's ceiling does: any unmetered spend
makes it unenforceable.

The host is what says the process is gone, never a timer. A host that has just started
knows no turn of its own is running yet. Recovery that runs while another process still
has a turn going ends that turn: recovery takes over the run's stream, and the other
process's next write is rejected. The second writer wins.

One case left this list: a suspended run used to look identical to a dead one for hours,
since neither had a terminal event. Now a suspension that runs out ends its run with
`run.failed`, so those spans close, and an expired suspension meters as a long wait,
never as a long model call. The step and the run carry the whole wait, because that is
how long they really lasted. The model call closed on `model.response.completed` before
the tool call started, so no cost figure moves. What tells the wait apart from ordinary
slowness is the failure code both rows carry, `suspension-expired`.

## Retention and rollups belong to the host

The framework ships no retention window and no summary tables. It computes the numbers
and writes one row per source event. How long rows live and whether anything summarizes
them is the host's call.

A summary is not a neutral compression. How coarse it is and what it drops are answers to
questions about a particular deployment: what its dashboards ask, what its finance team
needs monthly, what its regulator wants kept. Those differ enough between hosts that a
shipped default would be wrong for most, and wrong in a way nobody notices until they
need the thing that was dropped. Summaries are also the hardest decision to change your
mind about: add a field to a summary next year and there is nothing to fill it from,
because the detail it would have come from is what the summary replaced.

What the framework does owe is a store a host can build on. Rows carry their source
event's id, a timestamp, and the correlation ids, so grouping by any window is a query.
Whatever a host builds reads rows and never events, because a projection emitting
summaries directly would have to hold a running total across restarts, and the fold stays
one record per source event, keyed on that event, so reprocessing overwrites instead of
double-counting.

## Open issues

- Portable usage fields ([#45](https://github.com/rrharvey/whorl/issues/45))
- Runs that died between requests ([#49](https://github.com/rrharvey/whorl/issues/49))
- Overlapping tool model calls ([#50](https://github.com/rrharvey/whorl/issues/50))
- Experiment totals miss sub-run spend ([#55](https://github.com/rrharvey/whorl/issues/55))
