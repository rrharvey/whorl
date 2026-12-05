# Metrics and cost

The metrics projection (`whorl-metrics`) reads the durable log and derives every number a
host wants to watch: latency per model call and per tool call, steps per run, token
counts, cache hits, failure rates, and time to first token. There is no second
measurement path threaded through the loop, because metrics code sprinkled through a loop
is how frameworks end up with a latency number that disagrees with the trace. If the log
wrote it, metrics can compute it, and the two can never disagree.

Cost follows one rule: events record tokens, never dollars. The projection multiplies
recorded token counts through a price sheet the host supplies, and stamps every cost row
with the sheet's version, so any figure can be re-derived and any pricing correction is a
re-run instead of an argument. A host that supplies no sheet gets full token counts and
latency, and every cost figure reads `unpriced` with a named reason. The projection never
guesses. A model the sheet does not know, or a response with no usage at all, produces a
named reason and no number, because a figure that looks whole and is not would be
believed.

The projection counts what whorl observes, which is its own model calls and the timing of
each tool call. What a tool spends inside its handler never reaches the log, so a host
records it and adds it. Dashboards, alerting, and transport like Prometheus or OTLP are
the host's business too. The framework computes rows.

## Metrics is the fifth projection

Metrics is one of the five readers of the log described in
[`event-log.md`](./event-log.md). This is what it keeps, and how:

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
| Compaction and sub-agent spend     | Sub-runs via `parentRunId`, already metered as runs          |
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

Every row of a run carries `agent` off its `run.started` when the host named one, so an
`agent` total adds up one agent's spend. A compaction's own run names no agent, so its
rows fall outside that total
([`serving-several-agents.md`](./serving-several-agents.md)).

A `runId` total walks `parentRunId` and picks up every sub-run beneath it, because a
sub-run's spend is part of its parent's bill. Known bug: an `experimentRef` total misses
sub-run spend ([#55](https://github.com/rrharvey/whorl/issues/55)).

**The raw-log security boundary applies unchanged.** The metrics projection is a log
consumer and gets the same security review as any other. Cheap to pass, since it resolves
no content, and not exempt.

## The two facts the log could not otherwise yield

Both are payload additions to events that already exist, and neither touches the
envelope. The field definitions live in
[`event-types.md`](./event-types.md).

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

## What a tool spends is the host's to count

A tool call gets a row with its name, outcome, `durationMs` and who answered it. The row
carries no tokens and no cost. A handler that calls a paid search API or a model of its
own does that inside the handler, where whorl cannot see it. So the run's total holds the
run's own model calls and its sub-runs, and nothing the handler paid for.

We removed the meter that once let a handler hand that spend to whorl. It asked the
harness to store facts it never observed, and a host already has a better place for them.
[`what-whorl-records.md`](./what-whorl-records.md) describes the
split and how a host joins its own records to the log by `runId` and `toolCallId`.

**A host prices its own calls with the same sheet.** `priceUsage` prices a model call's
token counts, and `priceSpend` prices quantities such as search queries through the
sheet's `meters`. Both are exported from `whorl-metrics`. A host that records its tools'
outside calls prices them with these, then adds the figures to the totals this projection
reports. A spend cap that adds both is the host's own policy.
The dev tools' run report adds the two for a turn, as
[`run-report.md`](./run-report.md) describes.

**`priceHostRecord` prices one host record.** A `HostRecord` can carry `modelUsage`, the
token counts of a model call the host made, and `spend`, a list of meter quantities. It
can also carry `costUsd`, an amount the host already knows. `priceHostRecord(record,
sheet)` answers with one of four results:

| The record carries                                      | Result                                      |
| ------------------------------------------------------- | ------------------------------------------- |
| `modelUsage` or `spend`, and the sheet prices all of it | `priced`, stamped with the sheet's version  |
| line items the sheet cannot price, and a `costUsd`      | `stated`, with the sheet's reason beside it |
| line items the sheet cannot price, and no `costUsd`     | `unpriced`, naming the reason and the field |
| only `costUsd`                                          | `stated`                                    |
| none of these                                           | `none`                                      |

The sheet wins over `costUsd`. We chose that because tokens and quantities are facts. A
new sheet then reprices old records the same way it reprices whorl's own model calls. One
missing rate refuses the whole record, tokens and meters together, for the same reason
`priceUsage` refuses a whole response. A stated amount is always in US dollars.
`priceHostRecord` never converts it.

**Older logs carry fields the fold now skips.** Logs from whorl 0.1 to 0.4 can hold
`spend` on a tool call's outcome event, and logs from 0.4 can hold `purpose` on a tool's
own model request. The
fold reads neither, so a tool-call row has no cost and a model-call row has no purpose.
`METRICS_VERSION` moved to 2 for this, because the same events now come out as different
numbers.

**Following a conversation stays cheap as its streams pile up.** A long conversation that
compacts again and again gains a run stream for each compaction. `followConversation`
keeps one discovery loop and one follower on the conversation's own stream until the host
calls `unfollowConversation`. Each look for new streams asks the driver only for streams
created after the newest it has seen, and each stream that ended is released once it is
read through. The cost of following does not grow with the streams the conversation has
had. A restart still reads every stream once, to find which ended. A host that knows a
run's id can pass it to `follow` instead, and the projection lets go of that stream once
it has folded the run's ending.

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
`request-abandoned`. `whorl-dev` does this the first time it opens each conversation's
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
- Experiment totals miss sub-run spend ([#55](https://github.com/rrharvey/whorl/issues/55))
- Time to first token of the last attempt ([#164](https://github.com/rrharvey/whorl/issues/164))
