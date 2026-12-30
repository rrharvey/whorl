# @rharvey/whorl/metrics

The metrics projection: what a conversation cost, and how long it took.

Like audit, this is a reader of the durable log rather than a second path
through the run loop. Almost everything a metrics system wants is already
derivable from events written for other reasons, so this computes it instead
of recording it again — model latency from a request and its response, time
to first token from the adapter's own stamp, tool latency from the duration
the event already states, and run totals as a query over the rows.

Cost is derived and never recorded. Events hold tokens and versions; a price
sheet is policy applied to them, and it lives here where it can be corrected
and re-run. The framework ships the mechanism and none of the numbers.

The host recorder is the one part that reads no log. A tool handler calls it
to record an outside call whorl never sees, and its rows go in a store beside
the log. It lives here because its rows are priced with the same sheet.

## Classes

### MemoryHostRecordStore

**`Stable`**

Rows in a `Map`, which last as long as the process. Suits a test.

#### Implements

- [`HostRecordStore`](#hostrecordstore)

#### Constructors

##### Constructor

```ts
new MemoryHostRecordStore(): MemoryHostRecordStore;
```

###### Returns

[`MemoryHostRecordStore`](#memoryhostrecordstore)

#### Methods

##### erase()

```ts
erase(scope): Promise<number>;
```

Removes every record of the conversation and answers with how many there were.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### Returns

`Promise`\<`number`\>

###### Implementation of

[`HostRecordStore`](#hostrecordstore).[`erase`](#erase-2)

##### put()

```ts
put(scope, record): Promise<void>;
```

Writes the record, replacing one with the same id in the same conversation.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### record

[`HostRecord`](#hostrecord)

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`HostRecordStore`](#hostrecordstore).[`put`](#put-1)

##### read()

```ts
read(scope, runIds): Promise<readonly HostRecord[]>;
```

Every record of the conversation made under one of these runs, in any order.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### runIds

readonly [`RunId`](events.md#runid)[]

###### Returns

`Promise`\<readonly [`HostRecord`](#hostrecord)[]\>

###### Implementation of

[`HostRecordStore`](#hostrecordstore).[`read`](#read-1)

***

### MemoryMetricsStore

**`Stable`**

A metrics store that keeps everything in a Map. For tests and for reading a
short-lived process's numbers — it is durable for exactly as long as the
process is.

**A volatile store must not be left with a durable checkpoint.** The
checkpoint lives in the driver and survives a restart; these rows do not. Pair
the two and the second start folds nothing, because the checkpoint says it has
all been read, while the rows that reading produced are gone. Two ways out,
and the second is usually what you want:

- Register a different reader name each run, so the fold starts at 0. Costs a
  checkpoint row per run, which the deletion gate ignores because nothing
  registered them.
- Wrap it in a store that claims `savesCheckpoint: true` and writes no
  checkpoint at all. The projection then saves none, every start folds the
  whole stream again, and the rows are always complete.

Either way, do not register a volatile reader with the deletion gate. A gating
reader is one that has genuinely kept what it read.

#### Implements

- [`MetricsStore`](#metricsstore)

#### Constructors

##### Constructor

```ts
new MemoryMetricsStore(): MemoryMetricsStore;
```

###### Returns

[`MemoryMetricsStore`](#memorymetricsstore)

#### Accessors

##### size

###### Get Signature

```ts
get size(): number;
```

###### Returns

`number`

#### Methods

##### append()

```ts
append(batch): Promise<void>;
```

Makes `batch.records` durable, returning only once they are. Keyed so that
folding the same event twice leaves one record.

###### Parameters

###### batch

[`MetricsBatch`](#metricsbatch)

###### Returns

`Promise`\<`void`\>

###### Implementation of

`MetricsStore.append`

##### get()

```ts
get(reader, id): MetricsRecord | undefined;
```

###### Parameters

###### reader

`string`

###### id

`string`

###### Returns

[`MetricsRecord`](#metricsrecord) \| `undefined`

##### records()

```ts
records(): readonly MetricsRecord[];
```

Every row held, in insertion order.

###### Returns

readonly [`MetricsRecord`](#metricsrecord)[]

##### totals()

```ts
totals(query?): MetricsTotals;
```

###### Parameters

###### query?

[`TotalsQuery`](#totalsquery) = `{}`

###### Returns

[`MetricsTotals`](#metricstotals)

## Interfaces

### CostBreakdown

**`Stable`**

What a figure cost, split into input, output, cache and other meters.

#### Properties

##### cacheRead?

```ts
readonly cacheRead?: number;
```

##### cacheWrite?

```ts
readonly cacheWrite?: number;
```

##### input

```ts
readonly input: number;
```

##### meters?

```ts
readonly meters?: Readonly<Record<string, number>>;
```

Quantities that are not tokens, priced per meter name. Only on a figure from `priceSpend`.

##### output

```ts
readonly output: number;
```

***

### HostModelAttempt

**`Stable`**

One attempt of a host's model call that failed and went out again.

#### Properties

##### code?

```ts
readonly code?: string;
```

##### delayMs?

```ts
readonly delayMs?: number;
```

How long the host waited before the next attempt.

##### message?

```ts
readonly message?: string;
```

##### status?

```ts
readonly status?: number;
```

The provider's HTTP status. Absent when the failure had no response.

##### ts

```ts
readonly ts: number;
```

When the attempt failed, in milliseconds since the epoch.

***

### HostModelCall

**`Stable`**

The details of a host record that is a model call: what was asked, what
came back, each attempt that was sent again, and how it failed.

Every provider's call has this one shape, so a reader needs no knowledge of
the provider. Which model answered and the tokens it used are the record's
`modelUsage`.

#### Properties

##### attempts?

```ts
readonly attempts?: readonly HostModelAttempt[];
```

Each attempt that failed and went out again, oldest first. The last failure is `failure`.

##### failure?

```ts
readonly failure?: HostModelFailure;
```

##### request?

```ts
readonly request?: HostModelRequest;
```

##### response?

```ts
readonly response?: HostModelResponse;
```

***

### HostModelFailure

**`Stable`**

Why a host's model call ended in an error.

#### Properties

##### code?

```ts
readonly code?: string;
```

##### message?

```ts
readonly message?: string;
```

##### status?

```ts
readonly status?: number;
```

The provider's HTTP status. Absent when the failure had no response.

***

### HostModelMessage

**`Stable`**

One message of a model call the host made: who spoke, and what they said.

#### Properties

##### parts

```ts
readonly parts: readonly HostModelPart[];
```

##### role

```ts
readonly role: BlockRole;
```

***

### HostModelRequest

**`Stable`**

What a model call the host made asked for.

#### Properties

##### messages

```ts
readonly messages: readonly HostModelMessage[];
```

##### modelSettings?

```ts
readonly modelSettings?: Partial<ModelSettings>;
```

The settings the request named. One it left out is absent here too.

##### system?

```ts
readonly system?: string;
```

The instructions the request carried apart from its messages.

##### tools?

```ts
readonly tools?: readonly string[];
```

The names of the tools the request offered, in its order.

***

### HostModelResponse

**`Stable`**

What a model call the host made answered.

#### Properties

##### parts?

```ts
readonly parts?: readonly HostModelPart[];
```

What the model wrote. Absent on a record whose writer kept no bodies.

##### stopReason?

```ts
readonly stopReason?: StopReason;
```

***

### HostModelUsage

**`Stable`**

The token counts of a model call the host made, and which model made it.

#### Properties

##### model

```ts
readonly model: string;
```

##### providerId

```ts
readonly providerId: string;
```

##### usage

```ts
readonly usage: NormalizedUsage;
```

***

### HostRecord

**`Stable`**

One thing a host recorded under a run, such as a paid call a tool made.

#### Properties

##### costUsd?

```ts
readonly costUsd?: number;
```

An amount in US dollars the host already knows. The price sheet wins over
it when the sheet can price the record's `modelUsage` and `spend`.

##### endedTs?

```ts
readonly endedTs?: number;
```

##### facts?

```ts
readonly facts?: Readonly<Record<string, string | number | boolean>>;
```

##### id

```ts
readonly id: string;
```

The host's own id. Unique within one answer.

##### input?

```ts
readonly input?: unknown;
```

What the work was given, such as a search's query. Shown as JSON.

##### kind

```ts
readonly kind: string;
```

A short word the host picks, such as `model` or `search`.

##### label

```ts
readonly label: string;
```

One line for the row, such as `forecast-summary · small-model`.

##### modelCall?

```ts
readonly modelCall?: HostModelCall;
```

Set on a record that is a model call. A reader shows it the way it shows one of Whorl's own.

##### modelUsage?

```ts
readonly modelUsage?: HostModelUsage;
```

Token counts of a model call the host made. A reader prices them with its own price sheet.

##### outcome?

```ts
readonly outcome?: "failed" | "running" | "completed";
```

##### output?

```ts
readonly output?: unknown;
```

What the work answered, such as a search's results. Shown as JSON.

##### payload?

```ts
readonly payload?: unknown;
```

Anything else, shown as JSON, for example a provider's own request and response bodies.

##### runId

```ts
readonly runId: RunId;
```

##### spend?

```ts
readonly spend?: readonly MeteredSpend[];
```

Quantities that are not tokens, such as one paid search query, named the
way the price sheet names its meters.

##### stepIndex?

```ts
readonly stepIndex?: number;
```

The step it was made in, counting from 0. A record with no tool call sits under this step.

##### toolCallId?

```ts
readonly toolCallId?: string;
```

The tool call it was made in, when there was one.

##### ts

```ts
readonly ts: number;
```

When it started, in milliseconds since the epoch, on the same clock as an event's `ts`.

***

### HostRecordContext

**`Stable`**

Where a record was made. A tool's context, a reply check's input and a hook's
context each already hold these fields, so a handler passes its own context
as it is. The recorder copies these fields and nothing else.

#### Properties

##### runId

```ts
readonly runId: RunId;
```

##### scope

```ts
readonly scope: ConversationScope;
```

##### stepIndex?

```ts
readonly stepIndex?: number;
```

##### toolCallId?

```ts
readonly toolCallId?: string;
```

***

### HostRecorder

**`Stable`**

Records the work a tool does inside its call, such as a paid outside call,
keyed by the run and tool call.

#### Properties

##### canBind

```ts
readonly canBind: boolean;
```

Whether [HostRecorder.bind](#bind) would accept a store now.

##### provider

```ts
readonly provider: HostRecordsProvider;
```

The reader the dev tools ask. Pass it as `hostRecords`.

#### Methods

##### bind()

```ts
bind(store): void;
```

Gives a recorder created without a store the store it should write to.
`whorl-dev` calls it once the database is open, because the config that
creates the recorder loads first. It may be called again before any record
is written. It throws when a store was passed at creation, or once a record
was written, because rows already in memory would be lost.

###### Parameters

###### store

[`HostRecordStore`](#hostrecordstore)

###### Returns

`void`

##### erase()

```ts
erase(scope): Promise<number>;
```

Removes every record of the conversation. The host calls it when it destroys one.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### Returns

`Promise`\<`number`\>

##### record()

```ts
record<T>(
   context, 
   start, 
   work
): Promise<T>;
```

Times `work`, records how it ended, and hands back its answer. A throw is
recorded as `failed` and thrown again. The record keeps nothing the error
said, because an error message can quote the request it failed on.

###### Type Parameters

###### T

`T`

###### Parameters

###### context

[`HostRecordContext`](#hostrecordcontext)

###### start

[`HostRecordStart`](#hostrecordstart)

###### work

(`item`) => `T` \| `Promise`\<`T`\>

###### Returns

`Promise`\<`T`\>

***

### HostRecorderOptions

**`Stable`**

Where a host recorder writes, its clock, and whether it keeps request bodies.

#### Properties

##### keepPayloads?

```ts
readonly keepPayloads?: boolean;
```

Keeps what `item.payload`, `item.input`, `item.output` and
`item.modelRequest` are given, the parts of a model response, and what an
error said. Off by default, because each can hold a user's words or a secret.

##### now?

```ts
readonly now?: () => number;
```

The clock for a record's times. Pass the one the run uses, so the two line up.

###### Returns

`number`

##### onError?

```ts
readonly onError?: (error, record) => void;
```

Hears a store failure. The work carries on either way. Defaults to `console.error`.

###### Parameters

###### error

`unknown`

###### record

[`HostRecord`](#hostrecord)

###### Returns

`void`

##### store?

```ts
readonly store?: HostRecordStore;
```

Where rows go. Without one, they stay in memory until `bind` gives the recorder a store.

***

### HostRecordItem

**`Stable`**

What the work reports about itself while it runs. Calls after the work ends are ignored.

#### Methods

##### costUsd()

```ts
costUsd(amount): void;
```

An amount in US dollars the host already knows. Calls add up.

###### Parameters

###### amount

`number`

###### Returns

`void`

##### facts()

```ts
facts(facts): void;
```

Short facts shown beside the row, such as a result count. Later calls add to earlier ones.

###### Parameters

###### facts

`Readonly`\<`Record`\<`string`, `string` \| `number` \| `boolean`\>\>

###### Returns

`void`

##### input()

```ts
input(value): void;
```

What the work was given, such as a search's query. Dropped unless the
recorder was created with `keepPayloads`, because it can hold a user's words.

###### Parameters

###### value

`unknown`

###### Returns

`void`

##### modelAttempt()

```ts
modelAttempt(attempt): void;
```

One attempt of a model call that failed and is going out again. Call it
once for each, in order. Left out, `ts` is the recorder's clock now. The
message is dropped unless the recorder was created with `keepPayloads`,
because an error message can quote the request it failed on.

###### Parameters

###### attempt

`Omit`\<[`HostModelAttempt`](#hostmodelattempt), `"ts"`\> & `object`

###### Returns

`void`

##### modelFailure()

```ts
modelFailure(failure): void;
```

Why a model call ended in an error. The message is dropped unless the
recorder was created with `keepPayloads`.

###### Parameters

###### failure

[`HostModelFailure`](#hostmodelfailure)

###### Returns

`void`

##### modelRequest()

```ts
modelRequest(request): void;
```

What a model call asked for, which makes the record a model call. Dropped
unless the recorder was created with `keepPayloads`.

###### Parameters

###### request

[`HostModelRequest`](#hostmodelrequest)

###### Returns

`void`

##### modelResponse()

```ts
modelResponse(response): void;
```

What a model call answered. The stop reason is always kept. The parts are
dropped unless the recorder was created with `keepPayloads`.

###### Parameters

###### response

[`HostModelResponse`](#hostmodelresponse)

###### Returns

`void`

##### modelUsage()

```ts
modelUsage(model, usage): void;
```

The token counts of a model call. Calls naming the same model add up. A
record holds one model, so naming a second model throws. Record that call
in a record of its own.

###### Parameters

###### model

###### model

`string`

###### providerId

`string`

###### usage

[`NormalizedUsage`](run.md#normalizedusage)

###### Returns

`void`

##### output()

```ts
output(value): void;
```

What the work answered, such as a search's results. Dropped unless the recorder was created with `keepPayloads`.

###### Parameters

###### value

`unknown`

###### Returns

`void`

##### payload()

```ts
payload(value): void;
```

Anything else worth keeping, such as a provider's own request and response
bodies, shown as JSON. Dropped unless the recorder was created with
`keepPayloads`, because a body can hold a secret.

###### Parameters

###### value

`unknown`

###### Returns

`void`

##### spend()

```ts
spend(meter, quantity): void;
```

A quantity the price sheet prices by meter, such as one search query. Calls naming the same meter add up.

###### Parameters

###### meter

`string`

###### quantity

`number`

###### Returns

`void`

***

### HostRecordStart

**`Stable`**

What the work names about itself before it starts.

#### Properties

##### kind

```ts
readonly kind: string;
```

A short word the host picks, such as `model` or `search`.

##### label

```ts
readonly label: string;
```

One line for the row, such as `forecast search`.

***

### HostRecordStore

**`Stable`**

Where a recorder keeps its rows.

#### Methods

##### erase()

```ts
erase(scope): Promise<number>;
```

Removes every record of the conversation and answers with how many there were.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### Returns

`Promise`\<`number`\>

##### put()

```ts
put(scope, record): Promise<void>;
```

Writes the record, replacing one with the same id in the same conversation.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### record

[`HostRecord`](#hostrecord)

###### Returns

`Promise`\<`void`\>

##### read()

```ts
read(scope, runIds): Promise<readonly HostRecord[]>;
```

Every record of the conversation made under one of these runs, in any order.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### runIds

readonly [`RunId`](events.md#runid)[]

###### Returns

`Promise`\<readonly [`HostRecord`](#hostrecord)[]\>

***

### MeteredSpend

**`Stable`**

A quantity of something paid for that is not a model call, such as one
search query against a paid API, named the way the price sheet names it.

Whorl records no such spend itself. A tool's calls to outside services
happen where whorl cannot see them, so the host records them in its own
store and prices them with [priceSpend](#pricespend) against the same sheet the
metrics projection uses.

#### Properties

##### meter

```ts
readonly meter: string;
```

What was used. The price sheet looks it up by this name.

##### quantity

```ts
readonly quantity: number;
```

***

### MeterPrice

**`Stable`**

One unit of a named meter, in the sheet's currency.

#### Properties

##### perUnit

```ts
readonly perUnit: number;
```

***

### MetricsProjectionConfig

**`Stable`**

What the metrics reader needs: the driver, the shared hub, the store, and an
optional price sheet.

#### Properties

##### discoveryIntervalMs?

```ts
readonly discoveryIntervalMs?: number;
```

How often a followed conversation asks for new run streams. Defaults to 1s.

##### driver

```ts
readonly driver: StorageDriver;
```

##### estimateUsage?

```ts
readonly estimateUsage?: (input) => NormalizedUsage | undefined;
```

Fills in usage a provider did not report on an interrupted response.

###### Parameters

###### input

[`UsageEstimateInput`](#usageestimateinput)

###### Returns

[`NormalizedUsage`](run.md#normalizedusage) \| `undefined`

##### hub

```ts
readonly hub: StreamHub;
```

##### maxRewind?

```ts
readonly maxRewind?: number;
```

How far back a restart may re-read to rebuild a span it was part-way
through. Defaults to the start of the stream, which is where a run's own
span begins.

##### onError?

```ts
readonly onError?: (error, stream?) => void;
```

Called when a stream stops advancing, and when a record below the
checkpoint could not be read.

###### Parameters

###### error

`unknown`

###### stream?

[`StreamId`](log.md#streamid)

###### Returns

`void`

##### prices?

```ts
readonly prices?: PriceSheet;
```

No sheet means every cost figure reads `unpriced` with the reason on it.
Tokens, latency and time to first token all land either way.

##### reader?

```ts
readonly reader?: string;
```

Defaults to [DEFAULT\_METRICS\_READER](metrics/advanced.md#default_metrics_reader). Give a rebuild its own name.

##### store

```ts
readonly store: MetricsStore;
```

***

### MetricsRecordCommon

**`Stable`**

The fields every metrics row carries.

#### Extended by

- [`ModelCallMetrics`](#modelcallmetrics)
- [`RunMetrics`](#runmetrics)
- [`StepMetrics`](#stepmetrics)
- [`ToolCallMetrics`](#toolcallmetrics)

#### Properties

##### agent?

```ts
readonly agent?: string;
```

From `run.started`: the agent that ran, when the host named one. Absent on
a conversation-scoped row and on a run whose host named no agent. This is
what answers "what did each agent spend".

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### eval?

```ts
readonly eval?: EvalProvenance;
```

Copied whole. `experimentRef` is what makes an experiment's cost a query.

##### id

```ts
readonly id: EventId;
```

The id of the event that closed the span.

The same id on purpose. A crash between writing a record and moving the
checkpoint makes a restart fold those events again, so a store keys on this
and overwrites rather than appending a second copy. Key on
[MetricsRecordCommon.reader](#reader-1) too — a rebuild under a second name is
meant to produce its own rows for the same events.

##### metricsVersion

```ts
readonly metricsVersion: number;
```

The derivation rules this row's numbers were computed under.

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run. This is the link that rolls a compaction into its parent's bill.

##### principal

```ts
readonly principal: PrincipalId;
```

Always a stand-in id the host issued. This is what answers "which customer spent this".

##### reader

```ts
readonly reader: string;
```

Which projection wrote this. `metrics` unless a rebuild is running beside it.

##### runId?

```ts
readonly runId?: RunId;
```

On a `tool.call.expired` row this comes from the payload rather than the
envelope: that event is conversation-scoped, because a suspension can
outlive the run that started the call.

##### runKind?

```ts
readonly runKind?: RunKind;
```

From `run.started` at seq 1 of this stream. Absent on a conversation-scoped row.

##### seq

```ts
readonly seq: number;
```

Position in this record's own stream.

##### stepId?

```ts
readonly stepId?: StepId;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### traceId

```ts
readonly traceId: TraceId;
```

##### ts

```ts
readonly ts: number;
```

***

### MetricsTotals

**`Stable`**

Counts, tokens, time and cost summed over a set of metrics rows.

#### Properties

##### cacheReadTokens

```ts
readonly cacheReadTokens: number;
```

##### cacheWriteTokens

```ts
readonly cacheWriteTokens: number;
```

##### cost?

```ts
readonly cost?: object;
```

Summed over priced rows only. Absent when nothing could be priced. It
covers the model calls whorl made itself. Anything a tool spent inside its
handler is the host's to record and add.

###### amount

```ts
readonly amount: number;
```

###### currency

```ts
readonly currency: string;
```

###### priceSheetVersions

```ts
readonly priceSheetVersions: readonly string[];
```

Every sheet that contributed, so a total spanning two of them shows it.

##### inputTokens

```ts
readonly inputTokens: number;
```

##### modelCalls

```ts
readonly modelCalls: number;
```

##### outputTokens

```ts
readonly outputTokens: number;
```

##### runs

```ts
readonly runs: number;
```

##### toolCalls

```ts
readonly toolCalls: number;
```

##### unmetered

```ts
readonly unmetered: number;
```

Model calls that may have been billed and have no usage, reported or
estimated: a request whose process died, closed by recovery, and a failed
call that had already streamed output. The provider may have billed each
one, so a total with this above zero is a floor. A spend cap reading it should treat it the
way it treats `unpriced`.

##### unpriced

```ts
readonly unpriced: number;
```

Rows that carried spend nobody could price. A total with this above zero is
not a bill — and a total that silently left them out would be worse than no
total at all.

***

### ModelCallMetrics

**`Stable`**

One model call's tokens, timing, outcome and cost.

#### Extends

- [`MetricsRecordCommon`](#metricsrecordcommon)

#### Properties

##### agent?

```ts
readonly agent?: string;
```

From `run.started`: the agent that ran, when the host named one. Absent on
a conversation-scoped row and on a run whose host named no agent. This is
what answers "what did each agent spend".

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`agent`](#agent)

##### conversationId

```ts
readonly conversationId: ConversationId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`conversationId`](#conversationid)

##### cost

```ts
readonly cost: CostFigure;
```

##### deltaCount?

```ts
readonly deltaCount?: number;
```

Absent on an abandoned request. The process that saw its deltas is gone, and no record says.

##### eval?

```ts
readonly eval?: EvalProvenance;
```

Copied whole. `experimentRef` is what makes an experiment's cost a query.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`eval`](#eval)

##### failureCode?

```ts
readonly failureCode?: string;
```

##### id

```ts
readonly id: EventId;
```

The id of the event that closed the span.

The same id on purpose. A crash between writing a record and moving the
checkpoint makes a restart fold those events again, so a store keys on this
and overwrites rather than appending a second copy. Key on
[MetricsRecordCommon.reader](#reader-1) too — a rebuild under a second name is
meant to produce its own rows for the same events.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`id`](#id-1)

##### kind

```ts
readonly kind: "model-call";
```

##### latencyMs?

```ts
readonly latencyMs?: number;
```

Response minus request. Absent when the opening event was out of reach.

##### metricsVersion

```ts
readonly metricsVersion: number;
```

The derivation rules this row's numbers were computed under.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`metricsVersion`](#metricsversion)

##### model?

```ts
readonly model?: string;
```

##### outcome

```ts
readonly outcome: "failed" | "completed" | "abandoned";
```

`abandoned`: the process that sent the request died, and recovery closed it later.

##### outputTokensPerSecond?

```ts
readonly outputTokensPerSecond?: number;
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run. This is the link that rolls a compaction into its parent's bill.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`parentRunId`](#parentrunid)

##### principal

```ts
readonly principal: PrincipalId;
```

Always a stand-in id the host issued. This is what answers "which customer spent this".

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`principal`](#principal)

##### providerId?

```ts
readonly providerId?: string;
```

From `model.request.started`, the only event that states them.

##### reader

```ts
readonly reader: string;
```

Which projection wrote this. `metrics` unless a rebuild is running beside it.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`reader`](#reader-1)

##### requestedAt?

```ts
readonly requestedAt?: number;
```

##### retryCount?

```ts
readonly retryCount?: number;
```

Attempts that failed and were retried before this outcome. Absent means none.

##### retryWaitMs?

```ts
readonly retryWaitMs?: number;
```

Time spent waiting between attempts. It sits inside `latencyMs`, and is what explains an inflated one.

##### runId?

```ts
readonly runId?: RunId;
```

On a `tool.call.expired` row this comes from the payload rather than the
envelope: that event is conversation-scoped, because a suspension can
outlive the run that started the call.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`runId`](#runid-2)

##### runKind?

```ts
readonly runKind?: RunKind;
```

From `run.started` at seq 1 of this stream. Absent on a conversation-scoped row.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`runKind`](#runkind)

##### seq

```ts
readonly seq: number;
```

Position in this record's own stream.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`seq`](#seq)

##### stepId?

```ts
readonly stepId?: StepId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`stepId`](#stepid)

##### stopReason?

```ts
readonly stopReason?: StopReason;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`tenantId`](#tenantid)

##### traceId

```ts
readonly traceId: TraceId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`traceId`](#traceid)

##### ts

```ts
readonly ts: number;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`ts`](#ts-2)

##### ttftMs?

```ts
readonly ttftMs?: number;
```

Provider time to first token: one process, one clock, so no skew.

##### usage?

```ts
readonly usage?: NormalizedUsage;
```

##### usageBasis

```ts
readonly usageBasis: UsageBasis;
```

***

### ModelPrice

**`Stable`**

Rates per million tokens, which is how providers publish them. Per-token
rates would be a config file full of `3e-6` that nobody can proofread.

#### Properties

##### cacheReadPerMillion?

```ts
readonly cacheReadPerMillion?: number;
```

##### cacheWritePerMillion?

```ts
readonly cacheWritePerMillion?: number;
```

##### inputPerMillion

```ts
readonly inputPerMillion: number;
```

##### outputPerMillion

```ts
readonly outputPerMillion: number;
```

***

### PricedModel

**`Stable`**

Which model a figure is being priced for.

#### Properties

##### model

```ts
readonly model: string;
```

##### providerId

```ts
readonly providerId: string;
```

***

### PriceSheet

**`Stable`**

Turns token counts and other quantities into money, for each provider and model.

#### Properties

##### currency

```ts
readonly currency: string;
```

ISO 4217. One currency per sheet — mixing them inside one sum is the bug this prevents.

##### version

```ts
readonly version: string;
```

Stamped on every figure priced under it. Required rather than defaulted,
for the same reason `AuditFilter.version` is: a row that claims a version
it was not priced under makes "why does this number say what it says"
permanently unanswerable.

#### Methods

##### priceFor()

```ts
priceFor(providerId, model): ModelPrice | undefined;
```

`undefined` when this sheet has no entry. Never a guess, never a zero.

###### Parameters

###### providerId

`string`

###### model

`string`

###### Returns

[`ModelPrice`](#modelprice) \| `undefined`

##### priceForMeter()?

```ts
priceForMeter?(meter): MeterPrice | undefined;
```

The price of one unit of something that is not a model call, such as one
paid search query. `undefined` when this sheet has no entry. Optional, so
a sheet with only model prices still compiles, and every such quantity
reads `unpriced` under it.

###### Parameters

###### meter

`string`

###### Returns

[`MeterPrice`](#meterprice) \| `undefined`

***

### PriceSheetSpec

**`Stable`**

The prices a static price sheet holds, with the version stamped on every figure it prices.

#### Properties

##### currency?

```ts
readonly currency?: string;
```

Defaults to `USD`.

##### meters?

```ts
readonly meters?: Readonly<Record<string, MeterPrice>>;
```

Keyed by meter name, matched exactly.

##### prices

```ts
readonly prices: Readonly<Record<string, ModelPrice>>;
```

Keyed `providerId/model`, matched exactly.

##### version?

```ts
readonly version?: string;
```

Leave it out and the version is the start of a hash of the currency, prices
and meters, such as `sha256:9f2c41d07ab3`, so it changes when a price does.
The order the prices are listed in does not count.

***

### RunMetrics

**`Stable`**

One run's outcome, timing, step count and cost.

#### Extends

- [`MetricsRecordCommon`](#metricsrecordcommon)

#### Properties

##### agent?

```ts
readonly agent?: string;
```

From `run.started`: the agent that ran, when the host named one. Absent on
a conversation-scoped row and on a run whose host named no agent. This is
what answers "what did each agent spend".

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`agent`](#agent)

##### conversationId

```ts
readonly conversationId: ConversationId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`conversationId`](#conversationid)

##### cost?

```ts
readonly cost?: CostFigure;
```

##### durationMs?

```ts
readonly durationMs?: number;
```

##### endedBy?

```ts
readonly endedBy?: ToolCallId;
```

Off `run.completed`: the tool call whose result ended the run with text
the host wrote. Such a run made one model call fewer than its answer
would suggest, and the model-call rows count only the calls that happened.

##### eval?

```ts
readonly eval?: EvalProvenance;
```

Copied whole. `experimentRef` is what makes an experiment's cost a query.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`eval`](#eval)

##### failureCode?

```ts
readonly failureCode?: string;
```

##### id

```ts
readonly id: EventId;
```

The id of the event that closed the span.

The same id on purpose. A crash between writing a record and moving the
checkpoint makes a restart fold those events again, so a store keys on this
and overwrites rather than appending a second copy. Key on
[MetricsRecordCommon.reader](#reader-1) too — a rebuild under a second name is
meant to produce its own rows for the same events.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`id`](#id-1)

##### kind

```ts
readonly kind: "run";
```

##### metricsVersion

```ts
readonly metricsVersion: number;
```

The derivation rules this row's numbers were computed under.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`metricsVersion`](#metricsversion)

##### model?

```ts
readonly model?: string;
```

##### outcome

```ts
readonly outcome: "failed" | "completed" | "cancelled";
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run. This is the link that rolls a compaction into its parent's bill.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`parentRunId`](#parentrunid)

##### principal

```ts
readonly principal: PrincipalId;
```

Always a stand-in id the host issued. This is what answers "which customer spent this".

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`principal`](#principal)

##### providerId?

```ts
readonly providerId?: string;
```

A cancellation's partial spend, priced against the request it interrupted.

##### reader

```ts
readonly reader: string;
```

Which projection wrote this. `metrics` unless a rebuild is running beside it.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`reader`](#reader-1)

##### runId?

```ts
readonly runId?: RunId;
```

On a `tool.call.expired` row this comes from the payload rather than the
envelope: that event is conversation-scoped, because a suspension can
outlive the run that started the call.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`runId`](#runid-2)

##### runKind?

```ts
readonly runKind?: RunKind;
```

From `run.started` at seq 1 of this stream. Absent on a conversation-scoped row.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`runKind`](#runkind)

##### seq

```ts
readonly seq: number;
```

Position in this record's own stream.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`seq`](#seq)

##### startedAt?

```ts
readonly startedAt?: number;
```

##### stepCount?

```ts
readonly stepCount?: number;
```

##### stepId?

```ts
readonly stepId?: StepId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`stepId`](#stepid)

##### tenantId

```ts
readonly tenantId: TenantId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`tenantId`](#tenantid)

##### traceId

```ts
readonly traceId: TraceId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`traceId`](#traceid)

##### ts

```ts
readonly ts: number;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`ts`](#ts-2)

##### usage?

```ts
readonly usage?: NormalizedUsage;
```

##### usageBasis?

```ts
readonly usageBasis?: UsageBasis;
```

***

### StepMetrics

**`Stable`**

One step's outcome and timing.

#### Extends

- [`MetricsRecordCommon`](#metricsrecordcommon)

#### Properties

##### agent?

```ts
readonly agent?: string;
```

From `run.started`: the agent that ran, when the host named one. Absent on
a conversation-scoped row and on a run whose host named no agent. This is
what answers "what did each agent spend".

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`agent`](#agent)

##### conversationId

```ts
readonly conversationId: ConversationId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`conversationId`](#conversationid)

##### durationMs?

```ts
readonly durationMs?: number;
```

##### eval?

```ts
readonly eval?: EvalProvenance;
```

Copied whole. `experimentRef` is what makes an experiment's cost a query.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`eval`](#eval)

##### failureCode?

```ts
readonly failureCode?: string;
```

##### id

```ts
readonly id: EventId;
```

The id of the event that closed the span.

The same id on purpose. A crash between writing a record and moving the
checkpoint makes a restart fold those events again, so a store keys on this
and overwrites rather than appending a second copy. Key on
[MetricsRecordCommon.reader](#reader-1) too — a rebuild under a second name is
meant to produce its own rows for the same events.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`id`](#id-1)

##### kind

```ts
readonly kind: "step";
```

##### metricsVersion

```ts
readonly metricsVersion: number;
```

The derivation rules this row's numbers were computed under.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`metricsVersion`](#metricsversion)

##### outcome

```ts
readonly outcome: "failed" | "completed";
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run. This is the link that rolls a compaction into its parent's bill.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`parentRunId`](#parentrunid)

##### principal

```ts
readonly principal: PrincipalId;
```

Always a stand-in id the host issued. This is what answers "which customer spent this".

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`principal`](#principal)

##### reader

```ts
readonly reader: string;
```

Which projection wrote this. `metrics` unless a rebuild is running beside it.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`reader`](#reader-1)

##### runId?

```ts
readonly runId?: RunId;
```

On a `tool.call.expired` row this comes from the payload rather than the
envelope: that event is conversation-scoped, because a suspension can
outlive the run that started the call.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`runId`](#runid-2)

##### runKind?

```ts
readonly runKind?: RunKind;
```

From `run.started` at seq 1 of this stream. Absent on a conversation-scoped row.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`runKind`](#runkind)

##### seq

```ts
readonly seq: number;
```

Position in this record's own stream.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`seq`](#seq)

##### startedAt?

```ts
readonly startedAt?: number;
```

##### stepId?

```ts
readonly stepId?: StepId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`stepId`](#stepid)

##### stepIndex

```ts
readonly stepIndex: number;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`tenantId`](#tenantid)

##### traceId

```ts
readonly traceId: TraceId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`traceId`](#traceid)

##### ts

```ts
readonly ts: number;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`ts`](#ts-2)

***

### ToolCallMetrics

**`Stable`**

One tool call's outcome and timing.

#### Extends

- [`MetricsRecordCommon`](#metricsrecordcommon)

#### Properties

##### agent?

```ts
readonly agent?: string;
```

From `run.started`: the agent that ran, when the host named one. Absent on
a conversation-scoped row and on a run whose host named no agent. This is
what answers "what did each agent spend".

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`agent`](#agent)

##### conversationId

```ts
readonly conversationId: ConversationId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`conversationId`](#conversationid)

##### durationMs?

```ts
readonly durationMs?: number;
```

Off the payload. This one needs no join, and the event says so.

##### eval?

```ts
readonly eval?: EvalProvenance;
```

Copied whole. `experimentRef` is what makes an experiment's cost a query.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`eval`](#eval)

##### failureCode?

```ts
readonly failureCode?: string;
```

##### fulfilledBy?

```ts
readonly fulfilledBy?: "system" | "tool" | "client";
```

##### id

```ts
readonly id: EventId;
```

The id of the event that closed the span.

The same id on purpose. A crash between writing a record and moving the
checkpoint makes a restart fold those events again, so a store keys on this
and overwrites rather than appending a second copy. Key on
[MetricsRecordCommon.reader](#reader-1) too — a rebuild under a second name is
meant to produce its own rows for the same events.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`id`](#id-1)

##### isError?

```ts
readonly isError?: boolean;
```

The tool answered "no". Still a completion, not a failure.

##### kind

```ts
readonly kind: "tool-call";
```

##### metricsVersion

```ts
readonly metricsVersion: number;
```

The derivation rules this row's numbers were computed under.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`metricsVersion`](#metricsversion)

##### name

```ts
readonly name: string;
```

##### outcome

```ts
readonly outcome: "failed" | "completed" | "expired";
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run. This is the link that rolls a compaction into its parent's bill.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`parentRunId`](#parentrunid)

##### principal

```ts
readonly principal: PrincipalId;
```

Always a stand-in id the host issued. This is what answers "which customer spent this".

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`principal`](#principal)

##### reader

```ts
readonly reader: string;
```

Which projection wrote this. `metrics` unless a rebuild is running beside it.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`reader`](#reader-1)

##### runId?

```ts
readonly runId?: RunId;
```

On a `tool.call.expired` row this comes from the payload rather than the
envelope: that event is conversation-scoped, because a suspension can
outlive the run that started the call.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`runId`](#runid-2)

##### runKind?

```ts
readonly runKind?: RunKind;
```

From `run.started` at seq 1 of this stream. Absent on a conversation-scoped row.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`runKind`](#runkind)

##### seq

```ts
readonly seq: number;
```

Position in this record's own stream.

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`seq`](#seq)

##### stepId?

```ts
readonly stepId?: StepId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`stepId`](#stepid)

##### tenantId

```ts
readonly tenantId: TenantId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`tenantId`](#tenantid)

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

##### traceId

```ts
readonly traceId: TraceId;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`traceId`](#traceid)

##### ts

```ts
readonly ts: number;
```

###### Inherited from

[`MetricsRecordCommon`](#metricsrecordcommon).[`ts`](#ts-2)

##### waitedMs?

```ts
readonly waitedMs?: number;
```

On an expiry: how long the call waited, and what it was allowed.

***

### TotalsQuery

**`Stable`**

Which metrics rows to sum: by reader, conversation or run, with or without the runs beneath.

#### Properties

##### agent?

```ts
readonly agent?: string;
```

One agent's spend, from `agent` on `run.started`. Rows of runs with no agent never match.

##### conversationId?

```ts
readonly conversationId?: ConversationId;
```

##### experimentRef?

```ts
readonly experimentRef?: string;
```

The runs whose `eval` block names this experiment and their sub-runs.
With `includeSubRuns: false`, only rows that name the experiment count.
With `runId`, a row must match both filters.

##### includeSubRuns?

```ts
readonly includeSubRuns?: boolean;
```

Include the sub-runs of the named run or experiment. Defaults to true.

##### reader?

```ts
readonly reader?: string;
```

Defaults to every reader in the store.

##### runId?

```ts
readonly runId?: RunId;
```

***

### UsageEstimateInput

**`Stable`**

What a host-supplied estimator is told about a partial it might fill in.

#### Properties

##### deltaCount?

```ts
readonly deltaCount?: number;
```

How many deltas the interrupted response streamed. Absent on an abandoned
request, because the process that saw them is gone and no record says.

##### model

```ts
readonly model: string;
```

##### outcome

```ts
readonly outcome: "failed" | "cancelled" | "abandoned";
```

##### providerId

```ts
readonly providerId: string;
```

##### renderedBytes?

```ts
readonly renderedBytes?: number;
```

The request's size in bytes, off `model.request.started`. An abandoned
request has nothing else to go on, and input tokens grow with it.

## Type Aliases

### CostFigure

```ts
type CostFigure = 
  | {
  amount: number;
  breakdown: CostBreakdown;
  currency: string;
  priceSheetVersion: string;
  state: "priced";
}
  | {
  field?: string;
  priceSheetVersion?: string;
  reason: UnpricedReason;
  state: "unpriced";
};
```

**`Stable`**

What a call cost, or why nobody can say.

A union rather than an optional number, because an absent figure and a zero
figure are the same thing to a `SUM`, and "we could not price this" quietly
added up as nothing is exactly the misbilling that keeping cost out of the
events was meant to prevent.

#### Union Members

##### Type Literal

```ts
{
  amount: number;
  breakdown: CostBreakdown;
  currency: string;
  priceSheetVersion: string;
  state: "priced";
}
```

###### amount

```ts
readonly amount: number;
```

###### breakdown

```ts
readonly breakdown: CostBreakdown;
```

###### currency

```ts
readonly currency: string;
```

ISO 4217, on the row so no sum has to guess.

###### priceSheetVersion

```ts
readonly priceSheetVersion: string;
```

###### state

```ts
readonly state: "priced";
```

***

##### Type Literal

```ts
{
  field?: string;
  priceSheetVersion?: string;
  reason: UnpricedReason;
  state: "unpriced";
}
```

###### field?

```ts
readonly field?: string;
```

Which usage field, or which meter, had no rate, on `missing-rate`.

###### priceSheetVersion?

```ts
readonly priceSheetVersion?: string;
```

Set whenever a sheet was in force, so "which sheet had no entry" is answerable.

###### reason

```ts
readonly reason: UnpricedReason;
```

###### state

```ts
readonly state: "unpriced";
```

***

### HostCost

```ts
type HostCost = 
  | {
  basis: "priced";
  figure: Priced;
}
  | {
  amount: number;
  basis: "stated";
  currency: "USD";
  unpriced?: Unpriced;
}
  | {
  basis: "unpriced";
  figure: Unpriced;
}
  | {
  basis: "none";
};
```

**`Stable`**

What one host record cost, and on what grounds.

- `priced`: the price sheet priced every token and every meter the record used.
- `stated`: the host's own `costUsd`, always in US dollars. When the record
  also used tokens or meters the sheet could not price, `unpriced` says why.
- `unpriced`: the record used tokens or meters, the sheet could not price
  them, and the host stated no amount.
- `none`: the record carries nothing to price. It still has its time.

***

### HostModelPart

```ts
type HostModelPart = 
  | {
  kind: "text";
  text: string;
}
  | {
  arguments: string;
  kind: "tool-call";
  name: string;
  toolCallId: string;
}
  | {
  content: string;
  isError?: boolean;
  kind: "tool-result";
  toolCallId: string;
}
  | {
  kind: "other";
  type: string;
};
```

**`Stable`**

One piece of a message in a model call the host made.

The kinds and field names match the parts of a request Whorl renders itself,
so a reader draws both the same way. Ids are plain strings and no file's
bytes are kept, because a host copies these from a provider's body. `other`
stands for a piece the host did not copy, such as an image, and `type` is
the provider's own word for it.

#### Union Members

##### Type Literal

```ts
{
  kind: "text";
  text: string;
}
```

***

##### Type Literal

```ts
{
  arguments: string;
  kind: "tool-call";
  name: string;
  toolCallId: string;
}
```

###### arguments

```ts
readonly arguments: string;
```

The arguments as JSON text.

###### kind

```ts
readonly kind: "tool-call";
```

###### name

```ts
readonly name: string;
```

###### toolCallId

```ts
readonly toolCallId: string;
```

***

##### Type Literal

```ts
{
  content: string;
  isError?: boolean;
  kind: "tool-result";
  toolCallId: string;
}
```

***

##### Type Literal

```ts
{
  kind: "other";
  type: string;
}
```

***

### HostRecordsProvider

```ts
type HostRecordsProvider = (scope, runIds) => Promise<readonly HostRecord[]>;
```

**`Stable`**

Answers with every record the host holds for these runs, in any order.

The provider is a reader. It must not write, and the dev tools never call it
with a writer open on its behalf.

#### Parameters

##### scope

[`ConversationScope`](log.md#conversationscope)

##### runIds

readonly [`RunId`](events.md#runid)[]

#### Returns

`Promise`\<readonly [`HostRecord`](#hostrecord)[]\>

***

### MetricsBatch

```ts
type MetricsBatch = ProjectionBatch<MetricsRecord>;
```

**`Stable`**

The metrics rows one batch of events produced, written together with the
reader's new position.

***

### MetricsRecord

```ts
type MetricsRecord = 
  | ModelCallMetrics
  | ToolCallMetrics
  | StepMetrics
  | RunMetrics;
```

**`Stable`**

Any metrics row: a model call, a tool call, a step or a run.

***

### MetricsStore

```ts
type MetricsStore = ProjectionStore<MetricsRecord>;
```

**`Stable`**

Keyed by record id and reader name, so folding the same event twice leaves one row.

***

### UnpricedReason

```ts
type UnpricedReason = 
  | "no-price-sheet"
  | "no-entry"
  | "missing-rate"
  | "no-usage"
  | "unknown-model";
```

**`Stable`**

Why a figure has no cost.

***

### UsageBasis

```ts
type UsageBasis = "reported" | "estimated" | "absent";
```

**`Stable`**

Where a row's token counts came from.

## Variables

### METRICS\_VERSION

```ts
const METRICS_VERSION: 2 = 2;
```

**`Stable`**

The version of the derivation rules this build ships.

Not the same thing as `AUDIT_FILTER_VERSION`, though it rhymes. Audit's
number versions a filter, because what audit keeps is its interesting
variable. Metrics reads a fixed set of event types and its interesting
variable is the arithmetic — what time-to-first-token means, how tokens per
second is computed, which usage fields are priced. So this versions the
rules, and it moves whenever the same events would come out as different
numbers.

Version 2 stopped pricing the `spend` a tool call's outcome event carried in
logs from whorl 0.1 to 0.4. A tool-call row now carries no cost.

## Functions

### createHostRecorder()

```ts
function createHostRecorder(options?): HostRecorder;
```

**`Stable`**

Creates a host recorder. Without a store, rows stay in memory until the dev tools bind one.

#### Parameters

##### options?

[`HostRecorderOptions`](#hostrecorderoptions) = `{}`

#### Returns

[`HostRecorder`](#hostrecorder)

***

### createMetricsProjection()

```ts
function createMetricsProjection(config): Projection;
```

**`Stable`**

Creates the metrics reader. It follows each conversation's streams and writes
one row per closed span.

#### Parameters

##### config

[`MetricsProjectionConfig`](#metricsprojectionconfig)

#### Returns

[`Projection`](log.md#projection)

***

### priceHostRecord()

```ts
function priceHostRecord(record, sheet): HostCost;
```

**`Stable`**

Prices one host record, or says why it could not.

A record that used both tokens and meters is priced whole or not at all. One
missing rate refuses the whole figure, for the same reason `priceUsage`
refuses. A total that silently dropped the part it could not price would
look like a bill and not be one.

A stated amount is in US dollars whatever the sheet's currency. Whether it
may join a total in the sheet's currency is the reader's decision, so this
function reports it as stated and never converts it.

#### Parameters

##### record

[`HostRecord`](#hostrecord)

##### sheet

[`PriceSheet`](#pricesheet) \| `undefined`

#### Returns

[`HostCost`](#hostcost)

***

### priceSpend()

```ts
function priceSpend(spend, sheet): CostFigure;
```

**`Stable`**

Prices quantities that are not model calls, or says why it could not.

A host calls this for spend whorl never sees, such as the paid searches a
tool made, and adds the figure to what the metrics projection reports.

The same rule as [priceUsage](#priceusage): one meter with no rate refuses the whole
figure, because a total that silently left out the search queries it could
not price would look like a bill and not be one. Tokens are zero on this
figure because a meter counts no tokens.

#### Parameters

##### spend

readonly [`MeteredSpend`](#meteredspend)[]

##### sheet

[`PriceSheet`](#pricesheet) \| `undefined`

#### Returns

[`CostFigure`](#costfigure)

***

### priceUsage()

```ts
function priceUsage(
   usage, 
   sheet, 
   model
): CostFigure;
```

**`Stable`**

Prices one response's usage, or says why it could not.

A usage field that is present and non-zero with no rate behind it refuses the
whole figure rather than dropping the field. Pricing cache reads at the input
rate overbills by a known factor and leaving them out underbills, and either
produces a number that looks whole and is not.

#### Parameters

##### usage

[`NormalizedUsage`](run.md#normalizedusage) \| `undefined`

##### sheet

[`PriceSheet`](#pricesheet) \| `undefined`

##### model

[`PricedModel`](#pricedmodel) \| `undefined`

#### Returns

[`CostFigure`](#costfigure)

***

### staticPriceSheet()

```ts
function staticPriceSheet(spec): PriceSheet;
```

**`Stable`**

A sheet from a plain table.

Matching is exact, never by prefix. A model name comes from the renderer's
own output, and a fuzzy match on something like `claude-opus-*` is how a new
model silently gets last year's price.

#### Parameters

##### spec

[`PriceSheetSpec`](#pricesheetspec)

#### Returns

[`PriceSheet`](#pricesheet)
