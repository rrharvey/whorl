# One complete picture of a turn: time and cost in the dev tools

This file is temporary. It describes work that is not built yet, which is why it sits
outside `docs/`. Each stage's pull request updates its own section, and stage 7 deletes
the file.

## Context

A developer building an agent on whorl wants to open the dev tools after one turn and
read two numbers: how long the turn took and what it cost in full. Today the dev tools
show most of the parts and never the whole.

The review found that almost every number already exists. Whorl logs its own model calls
with tokens, latency, retries and time to first token. It logs each tool call with a
duration. A host can already show its own outside calls through a `hostRecords` provider.
The gap is that nothing joins these into one tree or one total. The joins that do exist
run only in the browser, so a coding agent reading `whorl runs trace` never sees them.

This plan produces one server-computed report for a turn. The report covers the run, its
steps, model calls, tool calls, the outside calls made inside a tool or a reply check,
and every run beneath it. It carries one elapsed figure with an honest split, and one
cost total that shows its parts and names what it could not price. An opt-in recorder
makes the host's side cheap to supply. A conversation rollup follows as the second
priority. The work lands in seven stages, each one pull request.

## What the review found

### How each kind of work is tracked today

| Work                                                                            | Recorded by                                                                                                             | Time                                               | Cost                                                                                    | Ids it can be joined on                         |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Whorl's own model calls                                                         | `model.request.started`, `model.request.retried`, `model.response.completed` or `failed`                                | latency, retries, retry wait, first and last token | tokens on the event, priced by the host's price sheet in `packages/metrics/src/fold.ts` | `runId`, `stepId`, `traceId`                    |
| Tool calls                                                                      | `tool.call.requested`, `started`, `completed`, `failed`, `denied`, and `tool.call.expired` on the conversation's stream | `durationMs` on the closing event                  | none                                                                                    | `runId`, `stepId`, `toolCallId`                 |
| Outside calls inside a tool, such as a paid search or the tool's own model call | not in the log, by decision (`docs/what-whorl-records.md`)                                                              | only if the host records it                        | only as `HostRecord.costUsd`                                                            | `runId` and `toolCallId`, handed to the handler |
| Reply checks (`Guardrail.check`)                                                | `guardrail.evaluated` holds the verdict                                                                                 | `durationMs` on `guardrail.evaluated`              | none                                                                                    | `runId`, `stepIndex`                            |
| Pre-assembly hooks (`ProposalHook.run`)                                         | `context.assembled.proposalHookVersions`                                                                                | none of their own                                  | none                                                                                    | `runId`, `stepIndex`                            |
| Slot resolvers (`Resolver.resolve(ref, versionId)`)                             | `context.assembled.resolverVersions`                                                                                    | none of their own                                  | none                                                                                    | none. The resolver gets no run id               |
| Compaction                                                                      | a real run beneath its parent, linked by `parentRunId`, plus `context.compacted` on the parent                          | full model events on its own stream                | priced like any model call                                                              | `parentRunId`                                   |
| Client-side tools                                                               | `tool.call.started`, `run.paused`, then `tool.call.completed` with `fulfilledBy: client`                                | `durationMs` is the wait for the client            | none                                                                                    | `toolCallId`                                    |
| Replayed tool calls                                                             | `tool.call.completed` with `fulfilledBy: system`                                                                        | how long the stand-in took                         | none. The handler never ran                                                             | `toolCallId`                                    |

Host code the turn loop calls, in order within one step (`packages/run/src/loop.ts`):
`step.started` (513), hooks and any compaction they ask for (541-594), slot resolvers
(598), `stepSettings` (614), `context.assembled` (663), `model.request.started` (697),
`model.response.completed` (794), the reply check (812-826), each tool call in turn
(`runCall`, 1215-1331), `step.completed`. Tools run one at a time.

### Gaps this plan closes

1. **No complete cost.** A run's figure leaves out the runs beneath it
   (`packages/devtools/src/timeline.ts:236`, `includeSubRuns: false`). Host-record cost
   sits on its own line and joins no total
   (`packages/devtools-ui/src/views/RunSections.tsx:105-114`).
2. **Host cost cannot be priced.** `HostRecord` carries only `costUsd`. It cannot carry
   tokens or a metered quantity. So `priceSpend` and `PriceSheet.priceForMeter`
   (`packages/metrics/src/price.ts`) have no caller, and the host's dollars ignore the
   price sheet's currency.
3. **The joins live in the browser.** `buildTrace` (`packages/devtools-ui/src/trace.ts`),
   `timeSplit` (`views/Inspector.tsx:106-128`), `placeRecords` (`host-rows.ts`) and the
   host spend sum are client code. The CLI and HTTP answers lack them.
4. **The trace covers one run id.** `buildTrace` drops runs beneath and host records.
5. **Time is split three ways.** "Everything else" lumps hooks, resolvers, assembly,
   reply checks, event writes and the wait on a client-side tool.
6. **A host must build a table and a provider first.** Nothing shows until it does.
7. **No conversation-level elapsed time**, and no cost by model, tool or kind of call.

### Mismatches between docs, comments and code, fixed along the way

- `packages/devtools/src/timeline.ts:109` says time to first token is "measured on the
  last attempt". `packages/metrics/src/fold.ts:361-363` and `docs/metrics.md:106-107`
  measure it from `model.request.started`, retries included. The comment changes.
- `docs/configuring-an-agent.md:369` and the `hostRecords` comment in
  `packages/agent/src/index.ts` say a record's cost is added to the run's. The UI keeps
  it apart. Stage 4 makes the sentence true.
- `packages/devtools-ui/src/trace.ts:6`, `views/Inspector.tsx:124` and
  `docs/devtools-inspector.md:55-57` describe tool calls that ran side by side. The loop
  runs one at a time.

## Design

### Rules the design keeps

- **The log rule stands.** Whorl logs what the turn loop observes. Host spend never
  enters an event. The recorder writes to its own store beside the log.
- **Cost is derived, never recorded.** A record carries facts, such as tokens and
  quantities. The reader prices them with the price sheet each time it reads.
- **Never guess.** A total counts what it could not price and says so. It never sums two
  currencies.
- **Cost sums, time nests.** A host record's time sits inside its tool call. A run
  beneath another sits inside its parent's step. The report adds cost down the tree and
  never adds nested time.
- **One computation, three readers.** The server builds the report. The HTTP route, the
  CLI and the web UI read the same answer.
- **Additive changes only.** `HostRecord` and `ConversationTimeline` shipped in 1.6.0.
  Every change to them is an optional field.
- **Whorl's own terms.** Examples use a weather tool that calls a classifier, a small
  model and a paid forecast search in one handler.

### 1. Line items on a host record

`packages/metrics/src/host-record.ts` gains three optional fields.

```ts
export interface HostModelUsage {
  readonly providerId: string
  readonly model: string
  readonly usage: NormalizedUsage
}

export interface HostRecord {
  // ...existing fields unchanged: id, ts, endedTs, runId, toolCallId, kind, label,
  // outcome, costUsd, facts, payload
  /** The step it was made in, counting from 0. A record with no tool call sits under this step. */
  readonly stepIndex?: number
  /** Token counts of a model call the host made. The reader prices them with its own price sheet. */
  readonly modelUsage?: HostModelUsage
  /** Quantities that are not tokens, such as one paid search query, named as the price sheet names its meters. */
  readonly spend?: readonly MeteredSpend[]
}
```

A new `priceHostRecord(record, sheet)` in `packages/metrics/src/host-cost.ts` answers
with one of four results. It reuses `priceUsage` and `priceSpend`.

```ts
type Priced = Extract<CostFigure, { state: 'priced' }>
type Unpriced = Extract<CostFigure, { state: 'unpriced' }>

export type HostCost =
  | { readonly basis: 'priced'; readonly figure: Priced }
  | {
      readonly basis: 'stated'
      readonly currency: 'USD'
      readonly amount: number
      readonly unpriced?: Unpriced
    }
  | { readonly basis: 'unpriced'; readonly figure: Unpriced }
  | { readonly basis: 'none' }

/** The four token counts, summed. Used wherever the report totals tokens. */
export interface TokenSums {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}
```

| The record carries                                               | Result                                                    |
| ---------------------------------------------------------------- | --------------------------------------------------------- |
| `modelUsage` or `spend`, and the sheet prices all of it          | `priced`, stamped with the sheet version                  |
| `modelUsage` or `spend` the sheet cannot price, and a `costUsd`  | `stated`, with the reason the sheet failed kept beside it |
| `modelUsage` or `spend` the sheet cannot price, and no `costUsd` | `unpriced`, with the reason and the field or meter        |
| only `costUsd`                                                   | `stated`                                                  |
| none of these                                                    | `none`                                                    |

We let the sheet win over `costUsd`. Tokens and quantities are facts, and a new sheet
then reprices old records the same way it reprices whorl's own model calls.

A stated amount is in US dollars. It joins a total only when the price sheet's currency
is `USD`. Under another currency, or with no sheet at all, the report lists it apart and
never adds it. So a server with no price sheet still shows what the host stated, as it
does today.

One tool call that makes three outside calls yields three records under one
`toolCallId`. One record can also carry several meters.

### 2. The cost rollup

Every run, tool call and conversation in the report carries this shape.

```ts
export interface CostRollup {
  /** In the price sheet's currency. Absent when nothing beneath was priced or stated in it. */
  readonly total?: {
    readonly currency: string
    readonly amount: number
    readonly priceSheetVersions: readonly string[]
  }
  /** These add up to `total.amount`. */
  readonly parts: {
    readonly modelCalls: number // this run's own model calls
    readonly hostRecords: number // records the sheet priced
    readonly hostStated: number // amounts the host stated, in the sheet's currency
    readonly subRuns: number // every run beneath this one, their records included
  }
  /** Stated amounts in a currency the total is not in. Never added to it. */
  readonly apart: readonly {
    readonly currency: string
    readonly amount: number
    readonly records: number
  }[]
  /** Counted over this node and everything beneath it. */
  readonly unpricedModelCalls: number
  readonly unmeteredModelCalls: number // a request whose process died before usage was reported
  readonly hostRecords: {
    readonly priced: number
    readonly stated: number
    readonly unpriced: number
    readonly uncosted: number
  }
  /** False when anything went unpriced or unmetered, or `apart` holds an amount. The total is then a floor. */
  readonly complete: boolean
}
```

### 3. The run report

A new module `packages/devtools/src/report.ts` builds one tree for a run and every run
beneath it.

```ts
export interface Span {
  readonly startTs: number
  readonly endTs?: number
  readonly tookMs?: number
}

export type ReportNode =
  | {
      readonly kind: 'before-request'
      readonly span: Span
      readonly deviations: number
      readonly children: readonly ReportNode[]
    }
  | {
      readonly kind: 'model-call'
      readonly eventSeq: number
      readonly span: Span
      readonly providerId?: string
      readonly model?: string
      readonly outcome: 'completed' | 'failed' | 'abandoned' | 'open'
      readonly stopReason?: StopReason
      readonly usage?: NormalizedUsage
      readonly cost: CostFigure
      readonly rates?: ModelPrice
      readonly retryCount?: number
      readonly retryWaitMs?: number
      readonly ttftMs?: number
      readonly outputTokensPerSecond?: number
      readonly renderedBytes?: number
    }
  | {
      readonly kind: 'guardrail'
      readonly span: Span
      readonly guardrailId: string
      readonly verdict: string
      readonly children: readonly ReportNode[]
    }
  | {
      readonly kind: 'tool-call'
      readonly toolCallId: string
      readonly name: string
      readonly span: Span
      readonly outcome: 'completed' | 'failed' | 'denied' | 'expired' | 'open'
      readonly isError?: boolean
      readonly fulfilledBy?: 'tool' | 'client' | 'system'
      /** Time its host records cover, overlaps counted once, and the handler's own time. */
      readonly outsideMs: number
      readonly ownMs?: number
      readonly cost: CostRollup
      readonly children: readonly ReportNode[]
    }
  | {
      readonly kind: 'host-record'
      readonly record: HostRecord
      readonly span: Span
      readonly cost: HostCost
    }
  | { readonly kind: 'sub-run'; readonly report: RunReport }
  | {
      readonly kind: 'cancelled-spend'
      readonly usage?: NormalizedUsage
      readonly cost: CostFigure
    }

export interface TimeBucket {
  readonly ms: number
  readonly hostRecordMs?: number
}

export interface TimeSplit {
  readonly elapsedMs: number // first event to last
  readonly activeMs: number // elapsed less the wait on a client
  readonly open: boolean // the run has not ended
  /** Exclusive. They add up to `elapsedMs`. */
  readonly buckets: {
    readonly beforeRequest: TimeBucket // hooks, resolvers, settings and assembly
    readonly modelCalls: TimeBucket & { readonly retryWaitMs: number }
    readonly guardrail: TimeBucket
    readonly tools: TimeBucket // handlers the host ran
    readonly clientWait: TimeBucket // paused on a client-side tool
    readonly subRuns: TimeBucket
    readonly other: TimeBucket // event writes and anything unnamed
  }
}

export interface RunSignals {
  readonly steps: number
  readonly firstTokenMs?: number // run start to the first token of its first model call
  readonly cacheReadShare?: number // cache-read tokens over all request tokens
  readonly requestBytesByStep: readonly number[] // `renderedBytes`, step by step
  readonly stopReasons: Readonly<Record<string, number>>
  readonly missedToolCalls: number
  readonly retries: number
  readonly retryWaitMs: number
  readonly tools: {
    readonly errors: number
    readonly failed: number
    readonly denied: number
    readonly expired: number
    readonly notRun: number
  }
  readonly guardrailVerdicts: Readonly<Record<string, number>>
  readonly deviations: Readonly<Record<string, number>>
  readonly compactions: number
  readonly outputTokensPerSecond?: number
  readonly slowest?: {
    readonly kind: 'model-call' | 'tool-call'
    readonly name: string
    readonly ms: number
  }
}

export interface RunReport {
  readonly runId: RunId
  readonly parentRunId?: RunId
  readonly runKind?: string
  readonly agent?: string
  readonly outcome: RunOutcome
  readonly waitingOnToolCallId?: string
  readonly span: Span
  readonly cost: CostRollup
  readonly tokens: { readonly modelCalls: TokenSums; readonly hostRecords: TokenSums }
  readonly time: TimeSplit
  readonly signals: RunSignals
  readonly breakdown: Breakdown // by model, by tool, by host-record kind. Same rows as the conversation rollup
  readonly steps: readonly {
    readonly stepIndex: number
    readonly span: Span
    readonly outcome: 'completed' | 'failed' | 'open'
    readonly children: readonly ReportNode[]
  }[]
  /** Records and runs beneath that fit no step, and a cancelled run's partial spend. */
  readonly loose: readonly ReportNode[]
}

/** Whether the host's records were read, so a missing figure never looks like a zero. */
export type HostRecordsState =
  | { readonly state: 'none' }
  | { readonly state: 'read'; readonly records: number }
  | { readonly state: 'failed'; readonly message: string }
```

How the report is built:

- **Sources.** It reads the conversation's stream and each run's stream once. It reuses
  `listRuns` and `traceOf` (`packages/devtools/src/runs.ts`), `metricsOf` and
  `ReadStream` (`packages/devtools/src/cost.ts`), `runsBeneath` and `runHostRecords`
  (`packages/devtools/src/host-records.ts`), `totalUp`
  (`packages/metrics/src/store.ts`) and `priceHostRecord`. A metrics row's id is the id
  of the event that closed the call, so rows join to events by id.
- **The conversation's stream is needed.** `tool.call.expired` is written there, and the
  run's own stream ends at `run.paused`.
- **Placement.** A record goes under its `toolCallId`. Failing that, it goes under the
  innermost node of its `stepIndex` whose window holds its start. Failing that, it goes
  in `loose`. A run beneath another goes under the tool call or before-request node
  whose window holds its first event. This moves `placeRecords` to the server.
- **Cost sums upward.** A node's own figure plus its children. A run's own model part
  comes from `totalUp(records, { runId, includeSubRuns: false })`.
- **Time nests.** One pass cuts the run's window at every boundary and gives each piece
  to the innermost span. A tool's window is its closing event's `ts` less `durationMs`.
  A child run's window is clipped to its parent. An open span stays open and is never
  timed against the wall clock.
- **Reply check time** is the `durationMs` that `guardrail.evaluated` states, ending at
  the event's `ts`. A log written before that field existed falls back to the event's
  `ts` less the model response's `ts`.
- **Retry wait** is shown as a part of model time, taken from the metrics row. It is the
  delay the adapter planned, so the report never draws it as a measured stretch.
- **A tool call answered with `fulfilledBy: system`** ran no handler, so it has no host
  records. The node says so, and names the recorded call when the event carries a
  `fixture` block. A replay's lower cost then reads as expected.
- **A failing provider** yields the report without records and `state: 'failed'`.

Served three ways:

- `GET /runs/:id/report` in `packages/devtools/src/server.ts`.
- `whorl runs report <runId> --conversation <id>` in `packages/devtools/src/cli.ts`.
- `ConversationTimeline.reports`, one report for each run that no other run started,
  built from the streams `conversationTimeline` already reads. The web UI makes no
  request per run.

The bare `whorl` command has no price sheet and no provider today
(`packages/devtools/src/bin.ts`). Stage 2 gives it a `--config` flag that reads the same
file `whorl-dev` reads and checks it with `checkServeConfig`. Without the flag the report
still prints, unpriced and without records.

### 4. The opt-in recorder

A host that keeps no table of its own gets one from whorl. The recorder writes to a
store beside the log and answers as the `hostRecords` provider.

```ts
export interface HostRecordContext {
  readonly scope: ConversationScope
  readonly runId: RunId
  readonly toolCallId?: string
  readonly stepIndex?: number
}

export interface HostRecordItem {
  modelUsage(model: { providerId: string; model: string }, usage: NormalizedUsage): void
  /** Calls naming the same meter add up. */
  spend(meter: string, quantity: number): void
  costUsd(amount: number): void
  facts(facts: Readonly<Record<string, string | number | boolean>>): void
  /** Dropped unless the recorder was created with `keepPayloads`, because a body can hold a secret. */
  payload(value: unknown): void
}

export interface HostRecordStore {
  /** Writes the record, replacing one with the same id. */
  put(scope: ConversationScope, record: HostRecord): Promise<void>
  read(scope: ConversationScope, runIds: readonly RunId[]): Promise<readonly HostRecord[]>
  /** Removes every record of the conversation and answers with how many. */
  erase(scope: ConversationScope): Promise<number>
}

export interface HostRecorder {
  /** Times `work`, records how it ended, and hands back its answer. A throw is recorded and rethrown. */
  record<T>(
    context: HostRecordContext,
    start: { readonly kind: string; readonly label: string },
    work: (item: HostRecordItem) => Promise<T> | T,
  ): Promise<T>
  /** The reader the dev tools ask. */
  readonly provider: HostRecordsProvider
  erase(scope: ConversationScope): Promise<number>
  /** Gives a recorder created without a store its store. Throws once a record exists or a store was passed. */
  bind(store: HostRecordStore): void
}

export function createHostRecorder(options?: {
  readonly store?: HostRecordStore
  readonly now?: () => number
  readonly keepPayloads?: boolean
  readonly onError?: (error: unknown, record: HostRecord) => void
}): HostRecorder
```

A weather tool that makes three outside calls in one handler:

```ts
run: async (args, context) => {
  const kind = await recorder.record(
    context,
    { kind: 'model', label: 'classify the request' },
    async (item) => {
      const reply = await classifier.send(args.question)
      item.modelUsage({ providerId: 'acme', model: 'classifier-1' }, reply.usage)
      return reply.label
    },
  )
  const hits = await recorder.record(
    context,
    { kind: 'search', label: 'forecast search' },
    async (item) => {
      const found = await forecasts.search(args.place)
      item.spend('forecast-query', 1)
      item.facts({ results: found.length })
      return found
    },
  )
  // ...a third `record` for the small model that writes the summary
}
```

The recorder is not tied to model calls. `kind` is any word the host picks, and a record
carries whichever cost shape fits how the outside service bills.

| How the service bills                                      | What the handler calls                                                       | How the report prices it                                        |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Per token, such as a chat model or an embedding service    | `item.modelUsage(model, usage)`. An embedding call reports `outputTokens: 0` | The price sheet's per-million rates for that provider and model |
| Per request or per unit, such as a search billed per query | `item.spend(meter, quantity)`, once for each meter                           | The price sheet's per-unit rate for that meter                  |
| A flat amount the host already knows                       | `item.costUsd(amount)`                                                       | Taken as stated                                                 |
| Nothing the host can state                                 | none of the three                                                            | The record shows its time and reads as uncosted                 |

The tests in stage 3 and `examples/recorded-tool` cover one record of each of the first
three shapes, including an embedding call.

Decisions:

- **No signature changes.** `ToolContext`, a reply check's input and a hook's context
  each already hold `scope`, `runId` and `stepIndex`. `ToolScope` has the same two fields
  as `ConversationScope`. A slot resolver gets no ids, so it cannot record. That is an
  issue of its own.
- **Two awaited writes.** The recorder writes a `running` row before the work and
  overwrites it at the end. A crash leaves the row. Both writes are awaited, so a reader
  that wakes on `tool.call.completed` sees the final row.
- **A store failure never fails the tool.** The recorder reports it to `onError` and
  carries on.
- **One clock.** The recorder takes `now` the way `TurnRequest` does, so its times share
  a clock with an event's `ts`. The report clips a record that falls outside its tool
  call's window.
- **No error text is stored.** A failed record holds its outcome and nothing the thrown
  error said.
- **The store is attached late under `whorl-dev`.** `packages/devtools/src/serve.ts`
  imports the config before it opens the database, and a SQLite store needs the open
  driver. So the config carries the recorder, and `whorl-dev` calls `bind` with a
  `SqliteHostRecordStore`. A recorder with no store keeps its rows in memory, which suits
  a test.
- **Erasure is the host's call.** `destroyMarkedConversation`
  (`packages/conversation/src/destroy.ts`) removes the driver's streams and blobs and no
  store's tables. The metrics and audit stores behave the same way today. The host calls
  `recorder.erase(scope)` when it destroys a conversation. Letting the destroy step call
  registered erasers is an issue of its own.
- **Do not record work whorl ran.** A tool that wraps a run beneath it in `record` and
  reports its usage would count it twice. The doc says so, and the report flags a costed
  record whose window holds a run beneath.
- **Stores follow the existing families.** An in-memory store beside the recorder, a
  SQLite store in `packages/sqlite-stores`, a Postgres store in
  `packages/postgres-stores`. Each creates its own table with `CREATE TABLE IF NOT
EXISTS`, so the shared schema version does not move. `StoreFamily` in
  `packages/store-conformance/src/family.ts` has only required members, so the shared
  cases ship as a separate function, `runHostRecordStoreConformance(name, open)`.

### 5. The web UI renders the report

- **Run panel.** The trace table shows the whole tree: a before-request row for each
  step, the model call, the reply check, each tool call with its host records nested
  under it, and each run beneath nested in the step it ran in. The total row shows the
  complete cost with its parts and its gaps. The time section shows the server's
  buckets, with the wait on a client set apart from active time.
- **Tool panel.** Its strip adds outside time, own time and the call's cost.
- **Chat run line and run strip.** Both show the complete cost. A total that is a floor
  is marked as one.
- **Conversation header.** It sums the root reports only, because a parent's figure now
  holds its children. It gains elapsed time.
- **Removed from the browser.** `timeSplit`, `costByField` and the `hostSpend` sum.
  `buildTrace` becomes a flattener of a `RunReport` into rows with a depth.
  `host-rows.ts` shrinks to a lookup.

### 6. Conversation rollup (second priority)

```ts
export interface Breakdown {
  readonly byModel: readonly {
    readonly providerId: string
    readonly model: string
    readonly source: 'run' | 'host-record'
    readonly calls: number
    readonly usage: TokenSums
    readonly amount?: number
    readonly unpriced: number
  }[]
  readonly byTool: readonly {
    readonly name: string
    readonly calls: number
    readonly errors: number
    readonly ms: number
    readonly hostRecords: number
    readonly amount?: number
  }[]
  readonly byHostRecordKind: readonly {
    readonly kind: string
    readonly records: number
    readonly ms: number
    readonly amount?: number
    readonly unpriced: number
  }[]
}

export interface ConversationReport {
  /** One row for each run that no other run started. A run beneath one is inside its row. */
  readonly runs: readonly {
    readonly runId: RunId
    readonly sequence: number
    readonly outcome: RunOutcome
    readonly span: Span
    readonly cost: CostRollup
    readonly elapsedMs: number
    readonly activeMs: number
  }[]
  readonly wallMs: number // first event to last
  readonly runMs: number // elapsed, summed over the rows
  readonly activeMs: number
  readonly cost: CostRollup
  readonly breakdown: Breakdown
  readonly hostRecords: HostRecordsState
}
```

Served by `GET /conversations/:id/report` and `whorl conversations report`. The web UI
adds a summary panel with the run rows and the three breakdowns.

## Metrics beyond time and cost

**Derived from today's records. Stage 2 adds them to `signals` and `breakdown`.**

| Metric                                                           | Why it matters when evaluating an agent                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------- |
| Time to the first token of the turn                              | What a person waiting on the reply feels                   |
| Active time apart from the wait on a client                      | A paused run is not a slow agent                           |
| Steps in the turn                                                | A rising count means the agent is looping                  |
| Cache-read share of request tokens                               | Shows whether prompt caching works. A drop multiplies cost |
| Request size step by step (`renderedBytes`)                      | Shows context growth, the usual cause of rising cost       |
| Stop reasons, with `max-tokens` and missed tool calls called out | Truncated replies and lost tool calls                      |
| Retries and retry wait                                           | Provider trouble hidden inside latency                     |
| Tool errors, failures, denials and expiries, by tool             | Which tool the model misuses                               |
| Slowest model call and slowest tool call                         | Where to look first                                        |
| Output tokens per second                                         | Model speed apart from queueing                            |
| Cost by model, by tool and by host-record kind                   | Where the money goes                                       |
| A tool's time split into outside calls and its own               | Whether the tool or its provider is slow                   |
| Time before each request                                         | Hooks, resolvers and assembly, in total for the step       |
| Reply check time and verdicts                                    | What the check costs and how often it rewrites the reply   |
| Assembly deviations and compactions                              | Messages dropped or summarized to fit                      |
| Unpriced, unmetered and uncosted counts                          | Whether the total is a bill or a floor                     |
| Tool calls that ran no handler                                   | Explains a replay's lower cost                             |

**Each of these needs a recorded change, so each becomes an issue (stage 7).**

| Metric                                                      | What it needs                                        |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| How long each hook and each resolver took                   | New fields on `context.assembled`                    |
| A resolver's own outside calls                              | A run id handed to `Resolver.resolve`                |
| Time to first token of the last attempt                     | New arithmetic and `METRICS_VERSION` 3               |
| Which tool call started a run beneath it                    | A field on `run.started`                             |
| Reasoning tokens and counts for tools the model vendor runs | [#45](https://github.com/rrharvey/whorl/issues/45)   |
| The provider's request id                                   | [#142](https://github.com/rrharvey/whorl/issues/142) |
| How full the context budget was                             | [#143](https://github.com/rrharvey/whorl/issues/143) |
| Two runs side by side on time and cost                      | A compare view over two reports                      |

## Stages

Each stage is one pull request. It leaves `pnpm check` green and updates the docs it
changes.

### Stage 0: keep this plan in the repo while the work runs

- Write this plan to `plans/complete-turn-report.md` at the repo root. It sits outside
  `docs/` on purpose. The pages in `docs/` describe what the code does, and this file
  describes work not yet built.
- Open it with one line saying it is temporary and that stage 7 deletes it.
- Rewrite any sentence that breaks the repo's writing rules before saving it.
- Leave it uncommitted until asked to commit.

### Stage 1: line items and one pricing helper

Status: built. `HostCost`, `HostModelUsage`, `MeteredSpend` and `MeterPrice` are
re-exported from `whorl-agent`. `TokenSums` lives in `host-cost.ts` and waits for stage 2
to use it.

- Modify `packages/metrics/src/host-record.ts` and `packages/metrics/src/index.ts`.
  Re-export the new types from `packages/agent/src/index.ts`.
- Create `packages/metrics/src/host-cost.ts` with `HostCost` and `priceHostRecord`.
- Tests in `host-cost.test.ts`: each row of the precedence table, a record with usage
  and a meter refused whole when one rate is missing, and the no-sheet case.
- Docs: `docs/devtools.md` (the record's new fields) and `docs/metrics.md` (how
  `priceHostRecord` prices a record). The pages that describe the total wait for stage 2,
  when the report first calls the helper.

### Stage 2: the run report, its route and its command

Status: built. What changed from the design above:

- `runReport` answers with `{ report, hostRecords, priceSheet? }`, so the
  `HostRecordsState` has a home. `Breakdown` is defined in `report.ts` in this stage.
- The `--config` loader moved to `packages/devtools/src/config-file.ts`, because
  `serve.ts` starts a server on import. `runCli` handles the flag. The config's `db`
  resolves against its own directory, `--db` wins, and options a bin passes win over the
  config. `hostOptions` stays unused.
- The report does not fold the conversation's stream. It reads that stream only for
  expiries.
- The same pull request closes [#20](https://github.com/rrharvey/whorl/issues/20).
  `tool.call.expired` now names its call, and the metrics fold no longer throws on an
  older expiry that does not.
- The docs are a new page, `docs/run-report.md`, with pointers from `devtools.md` and
  `devtools-inspector.md`. `devtools.md` was already over the length limit.

- Create `packages/devtools/src/report.ts` with `buildRunReports` (pure, over streams
  already read) and `runReport` (reads, then builds). Export from `index.ts`.
- Add `GET /runs/:id/report`, `whorl runs report`, and the `--config` flag on `whorl`.
- Fix the comment at `packages/devtools/src/timeline.ts:109`.
- Extend `recordTurn` in `packages/devtools/src/fixtures.test-support.ts` to take `now`,
  a guardrail and `parentRunId`.
- Tests in `report.test.ts`, with `recordTurn`, `scriptedModel` and `clockTools` under a
  stepping `now`:
  - the buckets add up exactly to elapsed
  - reply check time, a client wait and an expiry each land in the right bucket
  - three records under one tool call nest and sum, and overlapping records count once
  - a compaction's cost appears once, inside its parent
  - the root's model part equals `totalUp` with its default of including runs beneath
  - a model with no price turns the total into a floor
  - a provider that throws yields `state: 'failed'`
- Route and command cases in `server.test.ts` and `cli.test.ts`.
- Docs: `docs/devtools.md`, `docs/devtools-inspector.md` ("The same answers without the
  screen").

### Stage 3: the recorder, its stores and its wiring

Status: built, with the Postgres store from stage 6 folded in, so every store family
ships at once. Where the code differs from this section:

- `HostRecorder` gained `canBind`. The dev tools bind only a recorder with no store, and
  only over a SQLite driver. A Postgres host passes its store to `createHostRecorder`.
- `bind` may be called again until a record is written. `whorl --config` binds on every
  command, and a process that loads the config once runs several commands.
- `hostRecordsFrom` in `packages/devtools/src/host-records.ts` binds the recorder and
  picks the provider. A `hostRecords` provider wins, and the recorder is still bound.
- The recorder sums repeated `spend`, `costUsd` and same-model `modelUsage` calls, and
  throws on a second model in one record.
- The report clips a record's time to its run. No new double-count flag was needed,
  because stage 2's `overlapsSubRun` already marks it.

- Create `packages/metrics/src/host-recorder.ts` with `createHostRecorder` and
  `MemoryHostRecordStore`.
- Create `packages/sqlite-stores/src/host-records.ts` and add a `host_records` table to
  that package's `schema.ts`.
- Create `packages/store-conformance/src/host-records.ts`. The memory store runs it from
  a test inside `packages/store-conformance`, which keeps `metrics` from depending on
  the conformance kit.
- Wiring: `hostRecorder` on `AgentServeOptions` and `AgentConfig`
  (`packages/agent/src/index.ts`), on `ServeConfig` and in `SERVE_CONFIG_FIELDS`
  (`packages/devtools/src/serve-config.ts`). `serve.ts` binds the SQLite store and uses
  `recorder.provider` when no `hostRecords` was given. The `--config` path of the `whorl`
  CLI binds the same store the same way, so `whorl runs report` reads the recorder's
  rows. A `cli.test.ts` case covers it.
- Add `examples/recorded-tool`: a private package with a scripted model, a weather tool
  that records three outside calls, a price sheet with one meter, and a
  `devtools.config.mjs` that `whorl-dev --config` reads. It needs no API key.
- Tests: outcome stamping and rethrow, three records under one tool call, payload
  dropped by default, a store failure that never fails the work, `bind` refusals,
  `erase`, rows that survive a restart, a `serve-config.test.ts` case.
- Docs: a new `docs/host-records.md` (the recorder, line items, precedence, erasure)
  linked from `docs/README.md`. Also `docs/what-whorl-records.md` (the log rule stands
  and the recorder sits outside the log), `docs/configuring-an-agent.md`,
  `docs/hosting.md`, `docs/deleting-a-conversation.md` (the host calls `erase`).

### Stage 4: the web UI shows the complete turn

Status: done. Where the code differs from the design:

- `readHostRecords` and `rootReports` in `report.ts` are shared by the run route and the
  timeline, so a failing provider reads the same in both.
- The walk over reports lives in `devtools-ui/src/run-report.ts`. `trace.ts` flattens one
  report into rows with a depth.
- `host-rows.ts` keeps `placeRecords` whole. The event stream places a record among
  event rows, and the report places it among report nodes, so the two answer different
  questions. Both key on `toolCallId` first.
- The retry wait is no longer drawn as a hatched stretch. It moved to the bar's hover,
  because the report gives the planned wait and not when it happened.
- `j` and `k` walk the run's own model calls and tool calls. The rows before a request,
  reply checks, host records and runs beneath are not stops.

- Server: `conversationTimeline` takes the provider and answers with `reports` and a
  `HostRecordsState`.
- UI: `api.ts`, `trace.ts`, `views/RunTrace.tsx`, `views/Inspector.tsx`,
  `views/RunSections.tsx`, `views/ToolPanel.tsx`, `views/ChatView.tsx`,
  `views/StreamWorkspace.tsx`, `host-rows.ts`, as section 5 describes.
- The UI imports the dev tools as types only. Its `fixtures.test-support.ts` gains a
  `report()` builder.
- Tests: `trace.test.ts`, `views/RunPanel.test.tsx`, `views/HostRecords.test.tsx`,
  `views/StreamWorkspace.test.tsx`. One server test that the root reports sum to
  `totalUp(records)` plus the host records.
- Docs. This stage reverses a stated decision, that the host's figure and whorl's never
  merge:
  - `docs/devtools-web-ui.md` (lines 199-207 and the run line)
  - `docs/devtools.md` ("Every count in the side panel reads exactly what it reads
    without a provider", and the sentence that the cost view does not nest sub-runs)
  - `docs/devtools-inspector.md` (the run trace and the side-by-side wording)
  - `docs/configuring-an-agent.md:369` and the comment in `packages/agent/src/index.ts`
    become true
- [#72](https://github.com/rrharvey/whorl/issues/72) stays open. This settles only its
  first item, and the pull request says so in a comment there.

### Stage 5: the conversation rollup

Status: done. Where the code differs from the design:

- `ConversationReport` also carries `priceSheet`, as `RunReportAnswer` does.
- `summarizeConversation` builds it from the root reports, so `conversationReport` and
  the timeline answer alike. The timeline carries it as `report`, and the web UI reads
  the header and the panel from there with no second request.
- The conversation's cost parts add up each part of every row. `rollup` alone would have
  put the whole amount under `subRuns`.
- `inStartOrder` in `runs.ts` numbers runs for both the timeline and the report.
- `buildRunReports` no longer nests a run that names itself as its parent inside itself.
  It had counted that run's cost twice.
- The panel opens from the header as a new side panel subject, `conversation`, which the
  URL carries.

- `conversationReport` in `report.ts`, `GET /conversations/:id/report`,
  `whorl conversations report`, and the summary panel.
- Docs: `docs/devtools.md`, `docs/devtools-web-ui.md`.

### Stage 6: the Postgres store

Status: folded into stage 3.

- Create `packages/postgres-stores/src/host-records.ts`, add its table, and run the
  shared cases from that package's `stores.test.ts`.
- Docs: `docs/host-records.md`, `docs/postgres.md`.

### Stage 7: issues for what this plan defers

- File one issue for each row of the second metrics table that has no issue yet, and
  one for letting the destroy step call registered erasers. Each names its docs under
  **Docs to update**.
- Comment on [#45](https://github.com/rrharvey/whorl/issues/45) with the fields this
  review found missing.
- Link the open issues from the "Open issues" section of `docs/host-records.md`.
- Delete `plans/complete-turn-report.md`.

## Decisions taken in this plan

Each can change before its stage starts.

1. The price sheet wins over `costUsd` when it can price a record's line items.
2. The host erases the recorder's rows. Whorl's destroy step does not, for now. The
   metrics and audit stores are also left alone by the destroy step, and they hold no
   content. The recorder's store can hold content, in labels, facts and kept payloads.
   So a host that forgets to call `erase` keeps that content after a deletion.
3. A recorder with no store keeps rows in memory, and `whorl-dev` binds a SQLite store.
4. The `whorl` CLI gains `--config` so its report has prices and records.
5. The recorder and its stores land before the UI stage, so the complete numbers are
   readable from the CLI and the HTTP route first. The Postgres store landed with the
   SQLite one in stage 3. Between
   stages 3 and 4 the web UI still sums `costUsd` only, so a record with `modelUsage` or
   `spend` shows no cost on screen until stage 4.
6. The web UI drops its separate fetch of host records and reads them from the reports.
   The two host-record routes stay.

## Verification

After every stage:

```sh
pnpm check
```

Focused runs:

```sh
pnpm vitest run packages/metrics/src/host-cost.test.ts          # stage 1
pnpm vitest run packages/devtools/src/report.test.ts            # stage 2
pnpm vitest run packages/metrics/src/host-recorder.test.ts      # stage 3
pnpm test:postgres                                              # stage 6
```

End to end, from stage 3 on, with no API key:

```sh
pnpm build && pnpm --filter @rrharvey/whorl-devtools-ui build
node packages/devtools/dist/serve.js --config examples/recorded-tool/devtools.config.mjs
# send one message from the web UI at http://127.0.0.1:4319, then:
curl -s 'http://127.0.0.1:4319/runs/<runId>/report?conversation=<id>'
curl -s 'http://127.0.0.1:4319/conversations/<id>/report'      # stage 5
# stop whorl-dev, then read the same database from the CLI:
node packages/devtools/dist/bin.js runs report <runId> --conversation <id> \
  --config examples/recorded-tool/devtools.config.mjs
```

The CLI runs after the server stops because reading a database another process is
writing is still open ([#32](https://github.com/rrharvey/whorl/issues/32)).

What to check:

1. The report shows three host records under the one tool call.
2. `parts.modelCalls + parts.hostRecords + parts.hostStated + parts.subRuns` equals
   `total.amount`.
3. The seven time buckets add up to `elapsedMs`.
4. Removing the meter from the example's price sheet turns the total into a floor with
   one unpriced record.
5. From stage 4, the run panel shows the same tree and the same total as the CLI.
6. After restarting `whorl-dev`, the records are still there.
