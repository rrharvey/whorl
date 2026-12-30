# @rharvey/whorl/diagnostics

Diagnostics reports what went wrong in a run to a destination the host
chooses.

It reads three things. It reads the durable log, the streamed text that never
reaches the log, and faults that cannot become events, such as a write
rejected because a newer writer took over.

It keeps no store and saves no position. It subscribes to the shared stream
hub and hands each record on. A reader with no saved position counts as
position 0, so a host must never list diagnostics in the deletion register.
Listing it would hold back every deletion in the tenant.

## Classes

### JsonlDiagnosticSink

**`Stable`**

A sink that writes diagnostic records to a file, one JSON record per line. It
buffers records and writes them in batches.

#### Implements

- [`DiagnosticSink`](#diagnosticsink)

#### Constructors

##### Constructor

```ts
new JsonlDiagnosticSink(options): JsonlDiagnosticSink;
```

###### Parameters

###### options

[`JsonlSinkOptions`](#jsonlsinkoptions)

###### Returns

[`JsonlDiagnosticSink`](#jsonldiagnosticsink)

#### Accessors

##### dropped

###### Get Signature

```ts
get dropped(): number;
```

How many records were dropped because the buffer was full.

###### Returns

`number`

#### Methods

##### close()

```ts
close(): Promise<void>;
```

Flushes and stops. Further records are dropped.

###### Returns

`Promise`\<`void`\>

##### emit()

```ts
emit(record): void;
```

Never awaited, allowed to drop everything, and must not throw — see [safeSink](#safesink).

###### Parameters

###### record

[`DiagnosticRecord`](#diagnosticrecord)

###### Returns

`void`

###### Implementation of

[`DiagnosticSink`](#diagnosticsink).[`emit`](#emit-2)

##### flush()

```ts
flush(): Promise<void>;
```

Writes everything buffered and waits for it to land.

###### Returns

`Promise`\<`void`\>

***

### MemoryDiagnosticSink

**`Stable`**

Collects records in memory. For tests, and for a short-lived process.

#### Implements

- [`DiagnosticSink`](#diagnosticsink)

#### Constructors

##### Constructor

```ts
new MemoryDiagnosticSink(): MemoryDiagnosticSink;
```

###### Returns

[`MemoryDiagnosticSink`](#memorydiagnosticsink)

#### Properties

##### records

```ts
readonly records: DiagnosticRecord[] = [];
```

#### Methods

##### emit()

```ts
emit(record): void;
```

Never awaited, allowed to drop everything, and must not throw — see [safeSink](#safesink).

###### Parameters

###### record

[`DiagnosticRecord`](#diagnosticrecord)

###### Returns

`void`

###### Implementation of

[`DiagnosticSink`](#diagnosticsink).[`emit`](#emit-2)

##### faults()

```ts
faults(): readonly DiagnosticRecord[];
```

Just the faults, which is what a test usually wants to assert on.

###### Returns

readonly [`DiagnosticRecord`](#diagnosticrecord)[]

## Interfaces

### ContentShape

**`Stable`**

One piece of content, as its size, type, hash, and tags. Never its bytes.

#### Properties

##### bytes

```ts
readonly bytes: number;
```

##### hash

```ts
readonly hash: `${string}:${string}`;
```

##### kind

```ts
readonly kind: "dropped" | "inline" | "ref";
```

`inline`, `ref`, or `dropped` — which of the three a part was.

##### mediaType

```ts
readonly mediaType: string;
```

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

***

### DeltaRecord

**`Stable`**

One transient event: a token delta, a partial tool argument, or a tool's
progress.

The text is not here. Deltas are the largest thing diagnostics could produce
and almost all of their value is in the timing, so what is kept is when one
arrived and how big it was. A destination that wants the text of a response
reads the durable event that restates it.

#### Extends

- `RecordBase`

#### Properties

##### at

```ts
readonly at: number;
```

When diagnostics saw this, which is not when the thing happened.

###### Inherited from

`RecordBase.at`

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### deltaIndex

```ts
readonly deltaIndex: number;
```

Which one this is within its model request, or its tool call for progress, counting from 0.

##### eventId

```ts
readonly eventId: EventId;
```

##### kind

```ts
readonly kind: "delta";
```

##### length

```ts
readonly length: number;
```

Characters in the delta's text, or in the progress as JSON. Never the content.

##### runId?

```ts
readonly runId?: RunId;
```

##### severity

```ts
readonly severity: Severity;
```

###### Inherited from

`RecordBase.severity`

##### stepId?

```ts
readonly stepId?: StepId;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### toolCallId?

```ts
readonly toolCallId?: ToolCallId;
```

##### traceId

```ts
readonly traceId: TraceId;
```

##### ts

```ts
readonly ts: number;
```

##### type

```ts
readonly type: string;
```

***

### DeltaSinkOptions

**`Stable`**

The diagnostics sink streamed deltas go to, and the sampler that picks which traces are kept.

#### Properties

##### now?

```ts
readonly now?: () => number;
```

Injectable so a test gets fixed timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### sample?

```ts
readonly sample?: Sampler;
```

Defaults to keeping every trace.

##### sink

```ts
readonly sink: DiagnosticSink;
```

***

### DiagnosticSink

**`Stable`**

Where diagnostic records go. The host supplies it.

#### Methods

##### emit()

```ts
emit(record): void;
```

Never awaited, allowed to drop everything, and must not throw — see [safeSink](#safesink).

###### Parameters

###### record

[`DiagnosticRecord`](#diagnosticrecord)

###### Returns

`void`

***

### DiagnosticsReader

**`Stable`**

The diagnostics reader. It follows streams through the shared hub and hands
trace records to the sink.

#### Methods

##### follow()

```ts
follow(stream): Promise<void>;
```

Starts reading one stream. Resolves once everything it will replay has been handed over.

###### Parameters

###### stream

[`StreamId`](log.md#streamid)

###### Returns

`Promise`\<`void`\>

##### followConversation()

```ts
followConversation(scope): Promise<void>;
```

Follows a conversation's own stream and every run stream under it,
including runs that start later. Resolves once the streams that exist right
now have been picked up; keeps looking until [DiagnosticsReader.unfollowConversation](#unfollowconversation) or [DiagnosticsReader.stop](#stop).

Asking again for a conversation already followed starts nothing new. It
looks for new streams once and resolves when they are picked up.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### Returns

`Promise`\<`void`\>

##### stop()

```ts
stop(): Promise<void>;
```

###### Returns

`Promise`\<`void`\>

##### unfollowConversation()

```ts
unfollowConversation(scope): Promise<void>;
```

Stops looking for new streams in a conversation and closes every stream of
it this reader follows. A conversation not being followed is left alone.

Following it again later starts fresh. This reader keeps no checkpoint, so
each run stream starts over at seq 1 and the sink can see a past run's
trace a second time, the same as after a restart.

A host that follows a conversation only while it matters calls this when it
stops mattering. Each followed conversation otherwise keeps a discovery loop
for as long as the reader runs.

###### Parameters

###### scope

[`ConversationScope`](log.md#conversationscope)

###### Returns

`Promise`\<`void`\>

***

### DiagnosticsReaderConfig

**`Stable`**

What the diagnostics reader needs: the driver, the shared hub, the sink, and
an optional sampler.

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

##### hub

```ts
readonly hub: StreamHub;
```

##### now?

```ts
readonly now?: () => number;
```

Injectable so a test gets fixed timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### revealErrorMessages?

```ts
readonly revealErrorMessages?: boolean;
```

Whether a failure's trace record carries the error's message beside its
code. Defaults to false, because a message can quote content, such as the
start of a reply that was not valid JSON or whatever a tool put in its
error.

##### sample?

```ts
readonly sample?: Sampler;
```

Defaults to keeping every trace.

##### sink

```ts
readonly sink: DiagnosticSink;
```

***

### FailureDetail

**`Stable`**

What a `*.failed` payload carries, copied out because every one of them
shares a shape. `run.failed`, `step.failed`, and `model.response.failed` all
use it, which is what lets a destination render one thing.

#### Properties

##### code

```ts
readonly code: string;
```

##### message?

```ts
readonly message?: string;
```

The error's own words. Absent unless the reader was created with
`revealErrorMessages`, because a message can quote content.

##### retriable?

```ts
readonly retriable?: boolean;
```

***

### FaultRecord

**`Stable`**

Something broke in a place that could not write an event about it.

#### Extends

- `RecordBase`

#### Properties

##### at

```ts
readonly at: number;
```

When diagnostics saw this, which is not when the thing happened.

###### Inherited from

`RecordBase.at`

##### detail

```ts
readonly detail: FaultDetail;
```

##### error?

```ts
readonly error?: unknown;
```

##### kind

```ts
readonly kind: "fault";
```

##### severity

```ts
readonly severity: Severity;
```

###### Inherited from

`RecordBase.severity`

##### stream?

```ts
readonly stream?: StreamId;
```

##### traceId?

```ts
readonly traceId?: TraceId;
```

Absent when the fault had no trace behind it, which is common.

***

### JsonlSinkOptions

**`Stable`**

Where a [JsonlDiagnosticSink](#jsonldiagnosticsink) writes, and how it batches.

#### Properties

##### batchSize?

```ts
readonly batchSize?: number;
```

Records buffered before a write is scheduled. Defaults to 64.

##### flushIntervalMs?

```ts
readonly flushIntervalMs?: number;
```

How long a partial batch waits before being written. Defaults to 1s.

##### keepFiles?

```ts
readonly keepFiles?: number;
```

Rotated files kept beside the live one. Defaults to 2, so the most that
survives is three files' worth.

This is the retention policy, and it is deliberately a small number: these
records are for looking at an incident that happened recently.

##### maxBuffered?

```ts
readonly maxBuffered?: number;
```

Records held before the oldest is dropped. Defaults to 10,000.

A destination that fell behind without this would grow until the process
died, turning a slow disk into an outage. Dropping is what best effort
means when the alternative is taking the process down.

##### maxBytes?

```ts
readonly maxBytes?: number;
```

Size at which the file rotates. Defaults to 8MB.

##### onError?

```ts
readonly onError?: (error) => void;
```

Told when a write fails, since nothing else will be. Defaults to dropping it.

###### Parameters

###### error

`unknown`

###### Returns

`void`

##### path

```ts
readonly path: string;
```

The file to write. Its directory is created if missing.

***

### LagWatch

**`Stable`**

A running check on how far readers are behind. Stop it when the host shuts down.

#### Methods

##### stop()

```ts
stop(): void;
```

###### Returns

`void`

##### sweep()

```ts
sweep(): Promise<void>;
```

Reads every reader against every stream once, and reports what is behind.

###### Returns

`Promise`\<`void`\>

***

### LagWatchConfig

**`Stable`**

Which readers and streams to watch, where to report, and how often.

#### Properties

##### driver

```ts
readonly driver: StorageDriver;
```

##### intervalMs?

```ts
readonly intervalMs?: number;
```

How often. Defaults to 60s, because the walk is not free.

##### now?

```ts
readonly now?: () => number;
```

Injectable so a test gets fixed timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### readers

```ts
readonly readers: readonly string[];
```

The readers to ask about — the same names the deletion register holds.

##### sink

```ts
readonly sink: DiagnosticSink;
```

##### streams

```ts
readonly streams: readonly StreamId[];
```

The streams to ask about.

##### threshold?

```ts
readonly threshold?: number;
```

Records behind before a fault is reported. Defaults to 0, which reports
every reader that is behind at all.

A host that meters a busy log wants this well above zero: a reader one
batch behind is a reader doing its job.

***

### Measurement

**`Stable`**

A number measured outside the log, such as a client's time to first token.

#### Properties

##### conversationId?

```ts
readonly conversationId?: ConversationId;
```

##### name

```ts
readonly name: string;
```

##### runId?

```ts
readonly runId?: RunId;
```

##### traceId?

```ts
readonly traceId?: TraceId;
```

##### value

```ts
readonly value: number;
```

***

### MeasurementRecord

**`Stable`**

A number measured somewhere the framework was not.

Client-perceived time to first token is the one this exists for. The metrics
projection's own time to first token is measured at the model adapter, one
process and one clock; the client's includes the transient channel, the
network, and its own render loop. That is a different number, and it arrives
here rather than being retrofitted onto the metrics field.

It never becomes a log event. The framework did not witness it, and an event
is a record of something the framework saw.

#### Extends

- `RecordBase`

#### Properties

##### at

```ts
readonly at: number;
```

When diagnostics saw this, which is not when the thing happened.

###### Inherited from

`RecordBase.at`

##### conversationId?

```ts
readonly conversationId?: ConversationId;
```

##### kind

```ts
readonly kind: "measurement";
```

##### name

```ts
readonly name: string;
```

Such as `client.ttft.ms`.

##### runId?

```ts
readonly runId?: RunId;
```

##### severity

```ts
readonly severity: Severity;
```

###### Inherited from

`RecordBase.severity`

##### source

```ts
readonly source: "host" | "client";
```

Who measured it. Always set, because a number's meaning depends on where it was taken.

##### traceId?

```ts
readonly traceId?: TraceId;
```

##### value

```ts
readonly value: number;
```

***

### MeasurementReporter

**`Stable`**

Sends measurements to the diagnostics sink, marked with where they came from.

#### Methods

##### fromClient()

```ts
fromClient(measurement): void;
```

Records a number a client reported about itself.

###### Parameters

###### measurement

[`Measurement`](#measurement)

###### Returns

`void`

##### fromHost()

```ts
fromHost(measurement): void;
```

Records a number the host measured.

###### Parameters

###### measurement

[`Measurement`](#measurement)

###### Returns

`void`

***

### MeasurementReporterConfig

**`Stable`**

The sink a [MeasurementReporter](#measurementreporter) sends to.

#### Properties

##### now?

```ts
readonly now?: () => number;
```

Injectable so a test gets fixed timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### sink

```ts
readonly sink: DiagnosticSink;
```

***

### StalledRun

**`Stable`**

A run stream that ends on an event that should have been followed by more.

#### Properties

##### lastSeq

```ts
readonly lastSeq: number;
```

##### lastTs

```ts
readonly lastTs: number;
```

The last event's own timestamp, so a caller can see how long it has been like this.

##### lastType

```ts
readonly lastType: string;
```

The type its stream ends on.

##### stream

```ts
readonly stream: StreamId;
```

***

### StalledRunQuery

**`Stable`**

Which conversation to look in, and which last event types count as stalled.

#### Properties

##### driver

```ts
readonly driver: StorageDriver;
```

##### openSpanTypes?

```ts
readonly openSpanTypes?: readonly string[];
```

Types that count as stalled when a stream ends on one. Defaults to
`model.request.started` alone.

A host with its own long-running seam adds to this rather than editing it,
because what counts as a span that should have closed is its judgement.

##### scope

```ts
readonly scope: ConversationScope;
```

***

### TeeOptions

**`Stable`**

Where to report a sink that throws.

#### Properties

##### diagnostics?

```ts
readonly diagnostics?: DiagnosticSink;
```

Told when one of the sinks throws. Defaults to dropping it, as the run writer does.

***

### TraceRecord

**`Stable`**

One durable event from a sampled trace.

#### Extends

- `RecordBase`

#### Properties

##### at

```ts
readonly at: number;
```

When diagnostics saw this, which is not when the thing happened.

###### Inherited from

`RecordBase.at`

##### causedBy?

```ts
readonly causedBy?: EventId;
```

##### content

```ts
readonly content: readonly ContentShape[];
```

Every piece of content the payload mentioned, as shapes. Often empty.

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### eventId

```ts
readonly eventId: EventId;
```

##### failure?

```ts
readonly failure?: FailureDetail;
```

Present on a `*.failed`, absent everywhere else.

##### initiator

```ts
readonly initiator: Initiator;
```

##### kind

```ts
readonly kind: "trace";
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

##### principal

```ts
readonly principal: PrincipalId;
```

##### runId?

```ts
readonly runId?: RunId;
```

##### seq

```ts
readonly seq: number;
```

##### severity

```ts
readonly severity: Severity;
```

###### Inherited from

`RecordBase.severity`

##### stepId?

```ts
readonly stepId?: StepId;
```

##### stream

```ts
readonly stream: StreamId;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### toolCallId?

```ts
readonly toolCallId?: ToolCallId;
```

##### traceId

```ts
readonly traceId: TraceId;
```

##### ts

```ts
readonly ts: number;
```

The event's own timestamp. Subtract two from one stream and you get latency.

##### type

```ts
readonly type: string;
```

## Type Aliases

### DiagnosticRecord

```ts
type DiagnosticRecord = 
  | TraceRecord
  | DeltaRecord
  | FaultRecord
  | MeasurementRecord;
```

**`Stable`**

Any record diagnostics hands to a sink.

***

### FaultDetail

```ts
type FaultDetail = 
  | {
  attemptedEpoch: number;
  currentEpoch: number;
  kind: "stale-epoch";
  streamKey: string;
}
  | {
  kind: "stream-destroyed";
  streamKey: string;
}
  | {
  issues: readonly string[];
  kind: "unreadable-record";
  reader: string;
  seq: number;
}
  | {
  kind: "write-failed";
  message: string;
}
  | {
  kind: "sink-threw";
  message: string;
}
  | {
  checkpointSeq: number;
  kind: "reader-lag";
  lag: number;
  reader: string;
  tailSeq: number;
}
  | {
  kind: "other";
  message: string;
};
```

**`Stable`**

What went wrong, for each kind of fault diagnostics reports.

#### Union Members

##### Type Literal

```ts
{
  attemptedEpoch: number;
  currentEpoch: number;
  kind: "stale-epoch";
  streamKey: string;
}
```

A write arrived under an epoch that has been superseded. The writer is a zombie and must halt.

***

##### Type Literal

```ts
{
  kind: "stream-destroyed";
  streamKey: string;
}
```

A write arrived for a conversation that was destroyed.

***

##### Type Literal

```ts
{
  issues: readonly string[];
  kind: "unreadable-record";
  reader: string;
  seq: number;
}
```

A reader stopped at a record it could not decode, and will not pass it.

***

##### Type Literal

```ts
{
  kind: "write-failed";
  message: string;
}
```

A flush failed, so the writer refuses everything after it.

***

##### Type Literal

```ts
{
  kind: "sink-threw";
  message: string;
}
```

A transient sink threw and was swallowed, so the run could keep going.

***

##### Type Literal

```ts
{
  checkpointSeq: number;
  kind: "reader-lag";
  lag: number;
  reader: string;
  tailSeq: number;
}
```

A reader is further behind than the threshold allows. Two-phase deletion
waits for every registered reader, so this is what stands between a stalled
projection and a deletion that never completes.

***

##### Type Literal

```ts
{
  kind: "other";
  message: string;
}
```

Anything a host wants to report through the same channel.

***

### Sampler

```ts
type Sampler = (traceId) => boolean;
```

**`Stable`**

Whether this trace is kept.

#### Parameters

##### traceId

[`TraceId`](events.md#traceid)

#### Returns

`boolean`

***

### Severity

```ts
type Severity = "error" | "warn" | "info";
```

**`Stable`**

`error` is something broke, `warn` is something nobody answered, `info` is everything else.

## Variables

### MODEL\_REQUEST\_STARTED

```ts
const MODEL_REQUEST_STARTED: "model.request.started" = 'model.request.started';
```

**`Stable`**

The event a stalled run's stream ends on.

***

### NO\_DIAGNOSTICS

```ts
const NO_DIAGNOSTICS: DiagnosticSink;
```

**`Stable`**

Discards everything. The default wherever a sink is optional.

## Functions

### callbackSink()

```ts
function callbackSink(write): DiagnosticSink;
```

**`Stable`**

Sends everything to a callback, which is usually a host's logger.

This is the line between diagnostics and logging: faults are diagnostics'
input, and a logger is one possible destination. The framework still does not
own a logger, because it never writes to one.

#### Parameters

##### write

(`record`) => `void`

#### Returns

[`DiagnosticSink`](#diagnosticsink)

***

### classifyWriteFault()

```ts
function classifyWriteFault(error): FaultDetail;
```

**`Stable`**

Turns a caught error into a fault, for the places the framework hands one
back rather than reporting it itself.

A stale epoch and a destroyed stream both come out of `driver.append`, which
means they surface at whichever call awaited the flush. That call site is the
host's, so the classifier is here and the catch is theirs.

#### Parameters

##### error

`unknown`

#### Returns

[`FaultDetail`](#faultdetail)

***

### contentShape()

```ts
function contentShape(part): ContentShape;
```

**`Stable`**

The four metadata fields, copied off a part by name.

#### Parameters

##### part

[`ContentPart`](events.md#contentpart)

#### Returns

[`ContentShape`](#contentshape)

***

### createDiagnosticsReader()

```ts
function createDiagnosticsReader(config): DiagnosticsReader;
```

**`Stable`**

Creates the diagnostics reader. It keeps no store and saves no position, so a
host must never list it as a reader a deletion waits for.

#### Parameters

##### config

[`DiagnosticsReaderConfig`](#diagnosticsreaderconfig)

#### Returns

[`DiagnosticsReader`](#diagnosticsreader)

***

### deltaSink()

```ts
function deltaSink(options): TransientSink;
```

**`Stable`**

A transient sink that reports deltas and tool progress to diagnostics.

The text never comes through — a delta's value here is that it arrived and
when, and the durable event that follows restates what it said. Keeping every
token would make deltas the largest thing diagnostics produces by a wide
margin, for the part of them that is already written down elsewhere.

#### Parameters

##### options

[`DeltaSinkOptions`](#deltasinkoptions)

#### Returns

[`TransientSink`](run.md#transientsink)

***

### findStalledRuns()

```ts
function findStalledRuns(query): Promise<readonly StalledRun[]>;
```

**`Stable`**

Every run stream under one conversation whose last record leaves a span open.

A conversation's own stream is skipped: it has no spans, and it is the one
stream that is meant to sit idle between turns.

#### Parameters

##### query

[`StalledRunQuery`](#stalledrunquery)

#### Returns

`Promise`\<readonly [`StalledRun`](#stalledrun)[]\>

***

### measurementReporter()

```ts
function measurementReporter(config): MeasurementReporter;
```

**`Stable`**

Creates a [MeasurementReporter](#measurementreporter). A value that is not a finite number is dropped.

#### Parameters

##### config

[`MeasurementReporterConfig`](#measurementreporterconfig)

#### Returns

[`MeasurementReporter`](#measurementreporter)

***

### readJsonlTail()

```ts
function readJsonlTail(path, limit?): Promise<readonly DiagnosticRecord[]>;
```

**`Stable`**

The last `limit` records in a file, oldest first.

Reads the whole file, which is bounded by rotation. That is fine for showing
someone what just happened and is not a query surface — a host wanting to ask
questions of these records points the sink at something that answers
questions.

**Only the file named, never the rotated ones beside it.** So just after a
rotation this returns almost nothing while `.1` holds what was written a
moment ago. That is the right trade for a debugging aid — reading across
files to paper over it would make an easy function into a merge — and it is
why the size to rotate at wants to be large enough that rotation is rare.
Pass the rotated path to read one.

A line that will not parse is skipped rather than thrown on. The last line of
a file being written to may be half there, and refusing to show any of the
others because of it would be the wrong trade for a debugging aid.

#### Parameters

##### path

`string`

##### limit?

`number` = `50`

#### Returns

`Promise`\<readonly [`DiagnosticRecord`](#diagnosticrecord)[]\>

***

### safeSink()

```ts
function safeSink(sink): DiagnosticSink;
```

**`Stable`**

Wraps a sink so a throw cannot escape into whatever was reporting.

Every caller in this package is somewhere a throw would do real damage: a
hub delivery callback, a transient sink, a fault report that is itself
running inside a catch. The wrapper is applied once at the edge rather than
asking each of them to remember.

A sink that throws while reporting a fault has nowhere left to report to, so
the error is dropped rather than chased.

#### Parameters

##### sink

[`DiagnosticSink`](#diagnosticsink)

#### Returns

[`DiagnosticSink`](#diagnosticsink)

***

### severityOf()

```ts
function severityOf(type): Severity;
```

**`Stable`**

The severity of one event type, such as `model.response.failed`.

#### Parameters

##### type

`string`

#### Returns

[`Severity`](#severity-4)

***

### tee()

```ts
function tee(sinks, options?): TransientSink;
```

**`Stable`**

One sink that feeds several.

Every sink is called even when an earlier one threw, which is the answer a
list on the writer would have had to pick. A sink that throws does not stop
its siblings, and does not stop the run.

#### Parameters

##### sinks

readonly [`TransientSink`](run.md#transientsink)[]

##### options?

[`TeeOptions`](#teeoptions) = `{}`

#### Returns

[`TransientSink`](run.md#transientsink)

***

### watchReaderLag()

```ts
function watchReaderLag(config): LagWatch;
```

**`Stable`**

Starts sweeping on an interval. Call `sweep` directly to do one by hand,
which is what a test and a health endpoint both want.

#### Parameters

##### config

[`LagWatchConfig`](#lagwatchconfig)

#### Returns

[`LagWatch`](#lagwatch)
