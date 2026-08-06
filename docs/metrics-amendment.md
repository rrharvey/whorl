# Agent framework — metrics and metering (amendment)

Status: **draft — first version (2026-08).** Amendment to
`observability-and-state-design.md` §4 ("Metrics are a separate signal") and to the event
taxonomy, same tagging: `[decided]` is settled, `[proposed]` is a recommendation not yet
accepted, `[open]` needs a call. Nothing here is ratified. Items marked `[decided]` are
_inherited_ — restatements of decisions the companions already made, cited so this
document cannot quietly contradict them.

Why this document exists: the design doc's §4 says metrics are a separate signal —
different cardinality, aggregation, and retention from logs — and then says nothing about
where the facts come from or where they land. The eval harness already leans on the gap:
"spend lands in the existing metering" and "an experiment's cost is a query, not an
estimate" (eval doc §6) both reference a metering subsystem no document specifies. This
amendment closes the dangling reference. It adds **one projection and two payload
amendments** — no envelope changes, no new barriers, no new delivery machinery.

Scope: the metrics projection, the usage and stream-timing facts, cost derivation, and
the taxonomy deltas these imply. Not covered: dashboards (a projection over the
projection, deferred on the same terms as eval reporting), alerting, and host-side
metrics transport (Prometheus, OTLP, statsd — a driver concern, §3).

---

## 1. Metrics are the fifth projection `[proposed]`

Replaces the design doc's §4 paragraph "Metrics are a separate signal," which stated the
separation and stopped.

**The metrics projection is a reader of the durable log, like the other four.** Not a
second instrumentation path threaded through the loop — the failure mode the core premise
exists to prevent applies here with particular force, because metrics code sprinkled
through the loop is the most common way frameworks end up with a latency number that
disagrees with the trace. One event log, fifth reader.

The sinks table gains a row:

|             | Fidelity                                                  | Retention                              | Redaction                                                                        | Delivery guarantee            |
| ----------- | --------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------- |
| **Metrics** | Structured subset — counts, timings, usage; never content | Medium; aggregates long, samples short | Trivial by construction — reads numbers and versions, resolves no `ContentPart`s | At-least-once, dedupe on `id` |

Most of what a metrics system wants is **already derivable** from durable events, and the
projection computes rather than re-records it:

| Metric                             | Source                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| Model latency (request → response) | `model.request.started.ts → model.response.completed.ts`, same stream             |
| Tool latency                       | `tool.call.started.ts → tool.call.completed.ts`                                   |
| Step latency, steps per run        | `step.*` pairs; log structure                                                     |
| Retries, failure rates             | `*.failed` counts over attempts                                                   |
| Suspension dwell time              | `run.paused.ts → run.resumed.ts`                                                  |
| Compaction and judge spend         | Sub-runs via `parentRunId` — already metered as runs (design doc §3, eval doc §7) |
| Token counts, cache hits           | The `usage` block, §2 — the one fact the log does not yet carry                   |
| TTFT, tokens/sec                   | Stream timing, §2 — the other one                                                 |

**`ts` is legal here, and the boundary is worth stating so nobody relitigates it.** The
envelope bans `ts` from _ordering_. Latency within one stream is a subtraction between
two timestamps issued by a single writer against a single clock — no cross-stream
comparison, no ordering claim. Cross-_stream_ timing (parent-to-child spawn latency)
inherits ordinary clock-skew caveats and the projection reports it as approximate.
`[decided]` (inherited): `ts` remains observational and never orders anything.

**At-least-once plus dedupe-on-`id` is what makes metering billable.** The consumer
contract the taxonomy already imposes (§7) — duplicates legal, `id` is the dedup key — is
exactly the property a billing-grade meter needs and usually has to build bespoke. A
metrics projection that double-counts a redelivered event is a consumer bug, not a
delivery bug; the contract already says so. Nothing new is needed.

**Eval isolation and eval cost are the same free lunch the harness already claims.**
Production metrics sinks are never pointed at eval streams (eval doc, core premise);
an experiment's cost query points a metering aggregation at exactly the eval streams
reachable from its runs' `experimentRef` payloads. "Cost is a query, not an estimate"
becomes true because this projection exists; it was a promissory note until now.

**The raw-log security boundary applies unchanged.** `[decided]` (inherited): the metrics
projection is a new log consumer and gets the security review the core premise requires —
cheap to pass, since it resolves no content, but not exempt.

---

## 2. The two facts the log cannot yield `[proposed]`

Both are payload amendments to existing events. Neither touches the envelope — the
envelope is forever, and these are one consumer's concerns plus one invariant repair.

### 2a. `usage` on `model.response.completed`

| Field              | Notes                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `usage.normalized` | `inputTokens`, `outputTokens`, `cacheReadTokens?`, `cacheWriteTokens?` — the portable subset. Exact field list `[open]`, question 21             |
| `usage.provider`   | The provider's raw usage object, verbatim, opaque. Providers disagree about what they report; keep the comparable numbers _and_ the ground truth |

**Per-response only, never cumulative.** `[decided]` (inherited): the
no-unbounded-collections rule names "accumulated usage restated per event" as one of the
fat-payload mistake's disguises (taxonomy §4). Run totals are the projection's job — a
fold over per-response facts — not the emitter's.

**Interrupted spend is not invisible spend.** `model.response.failed` and `run.cancelled`
carry whatever partial usage the provider surfaced, alongside the partial output and
delta count the interruption repair already puts there (taxonomy §3). Where the provider
reports nothing, the field is absent and the projection may estimate from the delta
count — an estimate the projection labels as one, never a fact the event fakes.

### 2b. Stream timing on the same events — where TTFT lives

`firstTokenAt` and `lastTokenAt`, measured by the model adapter, stamped on
`model.response.completed` (and `.failed`, when at least one delta arrived).

**The redundancy invariant requires this; it is not a nice-to-have.** The arrival time of
the first delta is a fact witnessed only by the transient channel — which is non-durable,
unsequenced, and legally droppable by construction. "Every transient event is redundant:
anything a transient event conveys must appear in a later durable event" (taxonomy §3)
covers timing exactly as it covers content. TTFT that exists only as a droppable delta's
timestamp is a violation of the invariant the whole durability split rests on; stamping it on
the completion event is the repair, identical in shape to the partial-output repair for
interruption.

**Measured at the adapter, and that placement is the definition.** One process, one
clock — no skew between request timestamp and first-token timestamp. It also fixes _which_
TTFT this is: **provider TTFT** — request sent to first token received at the adapter.
Client-perceived TTFT additionally includes the transient channel, the network, and the
client's render loop; it is a different number, measured at a different place, and when
someone wants it, it is a client-side measurement reported through diagnostics — never
retrofitted onto this field. Derived at the projection for free: TTFT
(`firstTokenAt − model.request.started.ts`), output tokens/sec
(`outputTokens / (lastTokenAt − firstTokenAt)`).

**Durability cost: zero new barriers.** `model.response.completed` rides the response-
completion flush that the amended tier-1 set already pays for (design doc §4a — the
completed response's `message.appended` is tier-1, flushed at the same boundary);
terminating events were already tier-1 or flushed at run end. The fields fatten two
events by a few dozen bytes; nothing new fsyncs.

---

## 3. Cost is derived, never recorded `[proposed]`

The one deliberate non-recording, stated so nobody "helpfully" adds a `costUsd` field to
an event payload later.

**Events record tokens and versions; the projection applies a price sheet.** Model and
version are already in the recipe (`context.assembled`); the `usage` block supplies the
quantities. The metrics projection multiplies through a **versioned price sheet** and
stamps `priceSheetVersion` on every record it emits — the same move as
`auditFilterVersion`, for the same reason: "why does this number say what it says" must
always be answerable.

The argument is the permanence asymmetry. Prices change; providers issue retroactive
corrections; hosts negotiate private rates; currencies move. A dollar figure baked into a
permanent event is wrong the first time any of those happens, with no legal way to fix
it — events are never edited. Tokens are facts; dollars are a policy applied to facts.
Keep facts in events and policy in projections, which is the design's oldest rule wearing
one more disguise.

**Corollary, and the payoff:** recomputing an old experiment's cost under a corrected
price sheet is a re-projection over retained facts — exactly like widening the audit
filter, bounded the same way (facts outlive the log only insofar as a projection or
dataset captured them; eval doc §5 already copies usage-bearing events into cases via
their fixtures and reference outputs — `[open]` whether cases should copy the source
run's `usage` rows explicitly, folded into question 21).

**Transport posture: the diagnostics split, one level up.** The _projection_ — which
events feed which metrics, the derivation rules, `priceSheetVersion` stamping — is
framework logic, for the same reason the event log's logic is: a subtle bug here silently
misbills. The _destination_ — Prometheus, OTLP, a table, nothing — is a host-supplied
driver behind a small interface, per "the framework does not own the logger." Default: an
in-process aggregator over the reference driver's logs, so the zero-code floor includes
working per-run cost with nothing wired up.

---

## 4. Taxonomy deltas implied

To fold into the companion, listed so the artifacts cannot silently diverge:

1. **`model.response.completed` payload** gains `usage { normalized, provider }` and
   `firstTokenAt` / `lastTokenAt` (§2). Per-response, never cumulative.
2. **`model.response.failed` and `run.cancelled`** gain optional partial `usage` and
   stream timing where deltas arrived — extending the interruption repair's existing
   payload (partial output, delta count) with the spend those deltas represent.
3. **§3 (durability) gains one sentence:** the redundancy invariant covers _timing_ facts —
   any timing observable only on the transient channel must be restated on a durable event,
   with stream timing (§2b here) as the instance.
4. **§4 payload rules, the "disguises" list:** add "a running cost total" alongside
   "accumulated usage restated per event" — same mistake, currency-denominated.
5. **Design doc sinks table** gains the Metrics row (§1 here); design doc §4's "Metrics
   are a separate signal" paragraph is replaced by a pointer to this amendment.

No envelope changes. No new event types — `score.evaluated`'s precedent of joining the
type list is _not_ followed here, deliberately: metrics records live in the metrics
store, not on any run's log, exactly as scores live in the eval store (eval doc §7).
A completed run's stream is never reopened to append a measurement about it.

---

## Open questions

Numbering continues across all four documents.

| #   | Question                                                                                                                                                                                          | Status                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 21  | Normalized usage schema — which fields are portable across providers vs. passthrough-only (reasoning tokens? cache tiers? batch discounts?), and whether dataset cases copy usage rows explicitly | Open — wants a provider survey, not a guess; `usage.provider` passthrough makes deferral safe, since nothing is lost while the normalized set stabilizes under must-ignore |
| 22  | Metrics projection retention and aggregation granularity — framework-shipped defaults vs. host-owned policy, and the aggregate/sample retention split                                             | Open — shapes the driver interface's size; the diagnostics posture (framework logic, host destination) is the working assumption                                           |
| 23  | Price sheet sourcing — framework-maintained public sheets, host-supplied, or both with host overriding                                                                                            | Open — pure policy; `priceSheetVersion` stamping makes any answer auditable                                                                                                |
