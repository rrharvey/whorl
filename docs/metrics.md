# Metrics and cost

<!-- covers: packages/whorl/src/metrics/** -->

The metrics [projection](./glossary.md#projection), `whorl/metrics`, reads the [log](./glossary.md#log) and works out the numbers a [host](./glossary.md#host)
wants to watch: latency per model call and per tool call, steps per [run](./glossary.md#run), token counts,
cache hits, failure rates and time to first token. A projection is a view built from the
log, the way a checked-out working tree is a copy you can delete and rebuild from git's
history. Metrics has no measuring code of its own inside the run loop. Every number comes
from [events](./glossary.md#event) the log already holds, so a metric can never disagree with the [trace](./glossary.md#trace).

Cost follows one rule: events record tokens, never dollars. The projection multiplies
recorded token counts by a [price sheet](./glossary.md#price-sheet) the host supplies, and stamps every cost with the
sheet's version. Any figure can be worked out again, and a pricing correction is a re-run.
Without a sheet, a host gets every token count and latency, and every cost reads
`unpriced` with a named reason. The projection never guesses. A model the sheet does not
know, or a response with no usage, gets a named reason and no number, because a figure
that looks whole and is not would be believed.

The projection counts what Whorl observes: its own model calls and the timing of each
tool call. What a tool spends inside its handler, such as a paid search call, never
reaches the log, so the [host records](./glossary.md#host-record) it and adds it. Dashboards, alerts, retention, and
sending numbers to Prometheus or OTLP are also the host's job. Whorl computes rows.

## Where each number comes from

| Metric                             | Source                                                    |
| ---------------------------------- | --------------------------------------------------------- |
| Model latency                      | `model.request.started` to `model.response.completed`     |
| Tool latency                       | `tool.call.started` to `tool.call.completed`              |
| Step latency, steps per run        | `step.*` pairs                                            |
| Retries and failure rates          | `model.request.retried` and `*.failed` events             |
| Wait while a run is paused         | `durationMs` on the `tool.call.completed` that resumes it |
| Token counts and cache hits        | `usage` on `model.response.completed`                     |
| Time to first token, tokens/second | `firstTokenAt` and `lastTokenAt` on the same event        |
| Summary and sub-agent spend        | Sub-runs, found through `parentRunId`                     |

- **A retried call explains its own latency.** Its row carries `retryCount` and
  `retryWaitMs`, summed from the `model.request.retried` events. A 70-second call with
  `retryWaitMs` near 70 seconds was throttled, not slow.
- **Latency subtracts two `ts` values from one stream**, written by one process with one
  clock. Timing across streams, such as how long a parent took to start a child, is
  approximate.
- **Duplicates are dropped by event `id`.** Whorl may deliver an event twice, and the
  projection keys each row on its source event, so a redelivery never double-counts.
- **Time to first token is measured at the model adapter**, from request sent to first
  token received. What a user sees also includes the network and the client's rendering,
  which this number leaves out.
- **`usage` is per response.** `usage.normalized` holds the portable counts, and
  `usage.provider` holds the provider's own object as sent. A response that failed part
  way carries whatever usage the provider reported.
- **The three input counts never overlap.** `inputTokens` is input the cache did not
  cover, beside `cacheReadTokens` and `cacheWriteTokens`, so a price sheet gives each its
  own rate. A provider that counts cached tokens inside its input figure has them taken
  out by its adapter. `reasoningTokens` is part of `outputTokens` and has no rate of its
  own.

## Totals

The metrics stores add up the rows the projection has written. Use `totals` to ask
what a run, conversation, agent or experiment spent.

- **A run's total includes its sub-runs**, found through `parentRunId`, because a [sub-run](./glossary.md#sub-run)'s
  spend is part of its parent's bill.
- **An agent's total** uses the `agent` name on each run's `run.started`. A summary's run
  names no agent, so its rows fall outside that total
  ([`serving-several-agents.md`](./serving-several-agents.md)).
- **An [experiment](./glossary.md#experiment)'s total** includes every run that names
  its `experimentRef` and all the sub-runs beneath it. A summary carries no experiment
  tag, so Whorl follows `parentRunId` to include its cost. Each row counts once, even
  when both parent and child name the experiment.

Pass `includeSubRuns: false` to count only rows that name the run or experiment
directly. If you pass both `runId` and `experimentRef`, a row must match both filters.
Whorl follows parent links within one reader, tenant and conversation.

## Pricing

<!-- docs-check setup
import { staticPriceSheet } from '@rharvey/whorl/metrics'
-->

```ts partial
const prices = staticPriceSheet({
  version: '2026-12',
  prices: { 'acme/summary-small': { inputPerMillion: 0.25, outputPerMillion: 1.25 } },
  meters: { 'forecast-query': { perUnit: 0.002 } },
})
```

Pass the sheet as `prices` to the metrics projection. Every cost row is stamped with
`priceSheetVersion`. Leave `version` out and the stamp is the start of a hash of the
prices, so it changes when a price does. Whorl ships no prices: list prices are wrong for anyone with a
negotiated rate, and they go stale on the provider's schedule.
[Record 0039](./decisions/0039-cost-is-derived-from-tokens.md) explains why events never
hold dollars.

## What a tool spends

A tool call's row carries its name, outcome, `durationMs` and who answered it, with no
tokens and no cost. Spend inside a handler is invisible to Whorl, so a host records it in
its own host records ([`host-records.md`](./host-records.md)), joined to the log by
`runId` and `toolCallId`. [`what-whorl-records.md`](./what-whorl-records.md) describes
the split. [Record 0040](./decisions/0040-the-host-records-what-a-tool-spends.md)
explains it.

The host prices its own records with the same sheet:

- `priceUsage` prices a model call's token counts.
- `priceSpend` prices quantities, such as search queries, through the sheet's `meters`.
- `priceHostRecord(record, sheet)` prices one host record and returns one of four
  results:

| The record carries                                  | Result                                      |
| --------------------------------------------------- | ------------------------------------------- |
| `modelUsage` or `spend` the sheet can fully price   | `priced`, stamped with the sheet's version  |
| line items the sheet cannot price, and `costUsd`    | `stated`, with the sheet's reason beside it |
| line items the sheet cannot price, and no `costUsd` | `unpriced`, naming the reason               |
| only `costUsd`                                      | `stated`                                    |
| nothing to price                                    | `none`                                      |

The sheet wins over `costUsd`, because tokens and quantities are facts, and a new sheet
reprices old records. One missing rate refuses the whole record. A stated amount is
always in US dollars.

The dev tools' [run report](./glossary.md#run-report) adds the two kinds of spend for a [turn](./glossary.md#turn)
([`run-report.md`](./run-report.md)). A spend cap that adds both is the host's policy.

## Paused, cancelled and abandoned runs

- **A paused run.** When it resumes, Whorl writes a `tool.call.completed` whose
  `durationMs` is the wait, plus a `run.status.changed` marker on the [conversation](./glossary.md#conversation)
  stream. There is no `run.resumed` event.
- **A pause that runs out** ends its run with `run.failed`. The [step](./glossary.md#step) and the run carry the
  whole wait, the model call is already closed, and both rows carry the code
  `suspension-expired`.
- **A cancelled turn** shows up as `model.response.failed` and `run.failed`. Whorl never
  writes `run.cancelled`.
- **A request whose process died.** The loop writes `model.request.started` to disk before
  the request goes out, because the provider may bill it. When a host starts, it calls
  `recoverRuns` for a conversation before running a turn there. `whorl-dev` does this the
  first time it opens each conversation. Each request still open in a run that never
  ended gets `model.request.abandoned`. By default the step and the run then fail with
  the code `request-abandoned`. A host that carries the run on gets a new step instead.
  Recovery takes over the run's stream, so if another process was in fact still running
  that turn, its next write is rejected.
  [Record 0041](./decisions/0041-the-host-closes-abandoned-requests.md) explains why no
  timeout does this, and
  [`surviving-a-crash.md`](./surviving-a-crash.md#recovering-after-a-crash) covers the
  rest of recovery.
- **A run that died with no request open**, such as one stopped mid-tool, fails with the
  code `process-ended` when recovery ends it.

The projection turns an abandoned request into a model-call row with outcome `abandoned`
and no latency. A host [estimator](./glossary.md#estimator) gets `outcome: 'abandoned'` and the request's
`renderedBytes`, and what it returns is marked `estimated`. Without an estimate, the
totals count the row as `unmetered`. A failed call that had already streamed output and
reported no usage counts as `unmetered` too, because the provider charged for at least
that output. A spend cap should treat `unmetered` like `unpriced`, and the eval runner's
ceiling does.

## Following a long conversation

A conversation that compacts often gains a run stream for each summary.
`followConversation` keeps one loop per conversation, asks only for streams newer than
the last it saw, and lets go of each [stream](./glossary.md#stream) once it has read the run's ending. The cost
of following stays flat as streams pile up. A restart reads every stream once. A host that
knows a run's id can pass it to `follow` instead.

## Retention and rollups

Whorl ships no retention window and no summary tables. It writes one row per source
event, with the event's id, a timestamp and the related ids, so grouping by any window is
a query. How long rows live and what gets summarized is the host's call.
[Record 0042](./decisions/0042-the-host-owns-retention-and-rollups.md) explains why.

`METRICS_VERSION` is 2. Logs written before Whorl 0.5 can hold `spend` on a tool call's
outcome, and `purpose` on a tool's own model request. The projection reads neither.

## Open issues

- Time to first token of the last attempt ([#85](https://github.com/rrharvey/whorl/issues/85))
