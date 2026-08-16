# Metrics and cost

Where token counts and timings come from, and where dollar figures come from.

Not covered here: dashboards, alerting, and host-side metrics transport such as Prometheus,
OTLP, or statsd. The last of those is a driver concern, described at the end.

## Metrics is the fifth projection

**The metrics projection reads the durable log, like the other four.** It is not a second
instrumentation path threaded through the loop. Metrics code sprinkled through the loop is the
most common way frameworks end up with a latency number that disagrees with the trace.

Its row in the sinks table:

|             | Fidelity                                                  | Retention                              | Redaction                                                                        | Delivery guarantee            |
| ----------- | --------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------- |
| **Metrics** | Structured subset — counts, timings, usage; never content | Medium; aggregates long, samples short | Trivial by construction — reads numbers and versions, resolves no `ContentPart`s | At-least-once, dedupe on `id` |

Most of what a metrics system wants is already derivable from durable events, so the
projection computes it rather than recording it again:

| Metric                             | Source                                                   |
| ---------------------------------- | -------------------------------------------------------- |
| Model latency (request → response) | `model.request.started.ts → model.response.completed.ts` |
| Tool latency                       | `tool.call.started.ts → tool.call.completed.ts`          |
| Step latency, steps per run        | `step.*` pairs; log structure                            |
| Retries, failure rates             | `*.failed` counts over attempts                          |
| Suspension dwell time              | `run.paused.ts → run.resumed.ts`                         |
| Compaction and judge spend         | Sub-runs via `parentRunId`, already metered as runs      |
| Token counts, cache hits           | The `usage` block on `model.response.completed`          |
| TTFT, tokens/sec                   | Stream timing on the same event                          |

**Using `ts` here is legal, and the boundary is worth stating.** The envelope bans `ts` from
ordering. Latency within one stream is a subtraction between two timestamps from a single
writer against a single clock, which makes no ordering claim.

Timing across streams, such as parent-to-child spawn latency, inherits ordinary clock-skew
caveats, and the projection reports it as approximate. `ts` stays observational and never
orders anything.

**At-least-once plus dedupe-on-`id` is what makes metering billable.** The consumer contract
already says duplicates are legal and `id` is the dedup key, which is exactly the property a
billing-grade meter usually has to build for itself. A metrics projection that double-counts a
redelivered event has a consumer bug.

**Eval isolation comes free.** Production metrics sinks are never pointed at eval streams. An
experiment's cost query points a metering aggregation at exactly the eval streams reachable
from its runs' `experimentRef` payloads. "Cost is a query, not an estimate" is true because
this projection exists, and an experiment's spend ceiling is read through exactly that query.

**One thing that query does not reach, found while building the ceiling.** A `runId` total walks
`parentRunId` and picks up every sub-run beneath it, because a sub-run's spend is part of its
parent's bill. An `experimentRef` total does not: it filters on the eval block, and a compaction
inside an eval run carries none — correctly, since a compaction is genuinely a conversation run.
So the summarization model call it made is real spend an experiment's total misses. The fix is
query-side and in one file, seeding the same closure from the rows that carry the ref and then
walking down; putting an eval block on the sub-run would be the wrong fix, because it would make
a compaction record `runKind: 'eval'`. Until it lands, an experiment's total is a floor rather
than a bill.

**The raw-log security boundary applies unchanged.** The metrics projection is a new log
consumer and gets the same security review as any other. It is cheap to pass, since it
resolves no content, but it is not exempt.

## The two facts the log cannot yield

Both are payload additions to events that already exist. Neither touches the envelope. The
field definitions live in [`event-taxonomy.md`](./event-taxonomy.md).

**`usage` on `model.response.completed`.** `usage.normalized` carries the portable subset, and
`usage.provider` carries the provider's raw object verbatim, because providers disagree about
what they report.

Usage is per-response, never cumulative. Run totals are a fold over per-response facts, which
is the projection's job, not the emitter's.

**Interrupted spend is not invisible spend.** `model.response.failed` and `run.cancelled`
carry whatever partial usage the provider surfaced. Where the provider reports nothing, the
projection may estimate from the delta count and labels the result an estimate.

**Stream timing on the same events.** `firstTokenAt` and `lastTokenAt`, measured by the model
adapter.

The redundancy rule requires this rather than merely permitting it. The arrival time of the
first delta is witnessed only by the transient channel, which is non-durable, unsequenced, and
legally droppable. TTFT that exists only as a droppable delta's timestamp violates the rule
the whole durability split rests on.

**Measuring at the adapter is the definition, not an implementation detail.** One process, one
clock, so there is no skew between the request timestamp and the first-token timestamp.

It also fixes which TTFT this is: **provider TTFT**, from request sent to first token received
at the adapter. Client-perceived TTFT additionally includes the transient channel, the
network, and the client's render loop. That is a different number measured in a different
place. When someone wants it, it is a client-side measurement reported through diagnostics,
never retrofitted onto this field.

The projection then derives TTFT as `firstTokenAt − model.request.started.ts`, and output
tokens per second as `outputTokens / (lastTokenAt − firstTokenAt)`.

**This costs no new barriers.** `model.response.completed` rides the response-completion flush
that tier 1 already pays for. Terminating events were already tier 1 or flushed at run end.
The fields add a few dozen bytes to two events, and nothing new fsyncs.

## Cost is derived, never recorded

This is a deliberate non-recording, written down so nobody helpfully adds a `costUsd` field to
an event payload later.

**Events record tokens and versions. The projection applies a price sheet.** Model and version
are already in the recipe, and the `usage` block supplies the quantities. The metrics
projection multiplies through a versioned price sheet and stamps `priceSheetVersion` on every
record it emits, so "why does this number say what it says" is always answerable.

The argument is permanence. Prices change, providers issue retroactive corrections, hosts
negotiate private rates, and currencies move. A dollar figure baked into a permanent event is
wrong the first time any of that happens, with no legal way to fix it, because events are
never edited.

Tokens are facts. Dollars are a policy applied to facts. Facts go in events and policy goes in
projections.

**The payoff:** recomputing an old experiment's cost under a corrected price sheet is a
re-projection over retained facts, exactly like widening the audit filter and bounded the same
way. Facts outlive the log only as far as a projection or dataset captured them.

**Transport follows the diagnostics split, one level up.** The projection is framework logic:
which events feed which metrics, the derivation rules, and `priceSheetVersion` stamping. A
subtle bug there silently misbills.

The destination is a host-supplied driver behind a small interface, for the same reason the
framework does not own the logger. The default is an in-process aggregator over the reference
driver's logs.

**The framework ships the aggregator and the sheet interface, and none of the numbers.** That
is a narrowing of the sentence above, taken while building: what a host that writes no code
gets is a working per-run _meter_ — every model call, its tokens, its latency and its
time-to-first-token, rolled up by run, by conversation and by experiment — and every cost
figure reads `unpriced` with a named reason until a sheet arrives.

The reason is this document's own permanence argument, one level up. Prices change, providers
issue corrections, and hosts negotiate private rates, so a price table maintained inside the
framework would be wrong within a quarter and wrong in the one place where being wrong costs
money. A host owns the prices for the same reason it owns the logger. Supplying one is about ten
lines.

**Never guess is the rule underneath it.** A model the sheet has no entry for, a usage field
that was used and has no rate behind it, and a response with no usage at all each produce a
named reason and no number. Pricing cache reads at the input rate overbills by a known factor
and dropping them underbills, and either would produce a figure that looks whole and is not.

## Three corrections the build made

**There is no `run.resumed` event.** The table above derives suspension dwell time from
`run.paused.ts → run.resumed.ts`, and no such event exists. What resume actually writes is a
`tool.call.completed` whose `durationMs` _is_ the dwell, plus a `run.status.changed` marker on
the conversation stream. So dwell is recoverable, from a different event on a different stream,
and the projection reads it there. Inventing a span from `run.paused` to whatever came next
would double-count it.

**`run.cancelled` did not carry usage until the metrics work went in.** The field was specified
here and in the taxonomy and was never on the payload. Nothing had ever written a
`run.cancelled` — cancellation surfaces as `model.response.failed` plus `run.failed` — so the
three fields went on while the shape was still free to change, and the version stayed at 1
because there was no v1 population to speak for.

**A run that dies mid-request is invisible spend, and nothing here fixes it.** Run events buffer
and flush once per step, so a crashed run can legitimately have no terminal event, and a stream
that ends after `model.request.started` leaves a span that never closes. The projection emits no
record and that spend is never metered. "Interrupted spend is not invisible spend" holds for a
stream that broke and not for a process that died.

A suspended run used to be part of this and is not any more. It looked identical for hours, since
neither had a terminal event. Now a suspension that runs out ends its run with a `run.failed`, so
those spans do close, and what is left open is genuinely a process that died or a client still
inside its deadline.

**An expired suspension meters as a long wait and never as a long model call.** The step and the
run carry the whole wait, because that is how long they really lasted, and a four-hour step is a
true fact worth being able to see. The model call is untouched: it closed on
`model.response.completed` before the tool call ever started, so no cost figure moves and nothing
is billed for the waiting. What tells this apart from ordinary slowness in a latency figure is the
failure code, `suspension-expired`, which both rows carry.

The tempting fix is a staleness timeout, which replaces a fact with a clock and starts inventing
spend that may not have happened. The better answer is to leave it and make it visible: the
projection's checkpoint correctly reaches the end of that stream, so what surfaces the case is a
run stream whose last record is a `model.request.started`. That is a diagnostics query, not a
metrics one.

## Price sheets come from the host

**The framework ships no price sheet.** It computes cost from one the host supplies, and a host
that supplies none gets token counts and no money.

Public list prices are wrong for anyone with a negotiated rate, and they are wrong quietly — a
dashboard showing list price for a contracted customer is not a smaller error than showing
nothing, it is a bigger one, because somebody will believe it. They also go stale on the
provider's schedule rather than this project's, which would make a release cadence into a
pricing dependency and put the framework in the business of tracking other companies'
announcements.

`priceSheetVersion` is stamped on every cost row regardless, so whichever sheet a host used is
recoverable and a re-priced report is a re-run rather than an argument.

## Retention and aggregation belong to the host

**The framework ships no retention window and no rollups.** It computes the numbers and writes
one row per source event. How long those rows live, and whether anything summarizes them, is the
host's.

This is the diagnostics posture — framework logic, host destination — applied to the one place it
was tempting to break. A summary is not a neutral compression. How coarse it is, what it keeps,
and what it drops are answers to questions about a particular deployment: what its dashboards
ask, what its finance team needs by month, what its regulator wants kept and for how long. Those
differ enough between hosts that a shipped default would be wrong for most of them, and wrong in
a way nobody notices until they need the thing that was dropped.

**Summaries are also the hardest thing to change your mind about.** Add a field to a summary next
year and there is nothing to fill it in from, because the detail it would have come from is what
the summary replaced. Owning that shape means owning it before anyone has run a real workload
through it, which is the worst moment to fix it.

**What the framework does owe is a store a host can build on.** Rows carry their source event's
id, a timestamp, and the correlation ids, so grouping them by any window is a query. A host that
wants hourly rollups writes a query and a table; nothing in the projection is in its way, and no
framework decision has to be undone first.

**Whatever a host builds, it reads rows and not events.** A projection emitting summaries
directly would have to hold a running total across a restart, which is the thing this document
has already refused twice. The fold stays as it is: one record per source event, keyed on that
event, so a re-fold overwrites instead of double-counting.

## Still to decide

**Which usage fields normalize across providers.** Reasoning tokens, cache tiers, and batch
discounts may or may not be portable. This wants a provider survey rather than a guess, and
`packages/anthropic` is the only provider package, so a survey of one is not a survey. The
trigger is the second one. `usage.provider` carries the raw object either way, so nothing is
lost while the normalized set settles. Whether dataset cases should copy the source run's
`usage` rows explicitly folds into the same question.
