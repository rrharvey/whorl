# @rrharvey/whorl-postgres/stores

Durable audit, metrics, eval, dataset, experiment, execution and host record
stores, in the Postgres database the log already lives in.

The Postgres counterpart to `@rrharvey/whorl/sqlite-stores`. Each store keeps
its rows in the Postgres driver's own schema, so a Postgres deployment has
one store to run and back up: the log, the checkpoints, the audit trail, the
meter, the scores, and the eval suites. The record stores write their rows
and the reader's checkpoint in one transaction, and say so through
`savesCheckpoint`.

Every read returns a promise, with the same arguments as the SQLite
family's. Each store is made with an async `open(driver)`, because creating
its table talks to the server.

Both families pass `@rrharvey/whorl-testing/stores`, one body of cases, so
the two cannot drift apart.

The dataset, experiment, execution and host record stores are not
projections and keep no checkpoint. None of them is ever registered with the
deletion gate.

## Classes

### PostgresAuditStore

Keeps audit records in a Postgres database.

#### Implements

- [`AuditStore`](../whorl/audit.md#auditstore)

#### Properties

##### savesCheckpoint

```ts
readonly savesCheckpoint: true = true;
```

Set, because [PostgresAuditStore.append](#append) writes the checkpoint row
itself. The projection above then writes none.

###### Implementation of

`AuditStore.savesCheckpoint`

#### Methods

##### append()

```ts
append(batch): Promise<void>;
```

Makes `batch.records` durable, returning only once they are. Keyed so that
folding the same event twice leaves one record.

###### Parameters

###### batch

[`AuditBatch`](../whorl/audit.md#auditbatch)

###### Returns

`Promise`\<`void`\>

###### Implementation of

`AuditStore.append`

##### count()

```ts
count(query?): Promise<number>;
```

How many records the query selects, without reading any of them.

The trail is the table meant to outlive everything else, so it is the one
a caller should ask the size of before deciding how much of it to pull
back. `limit` is ignored.

###### Parameters

###### query?

`RecordQuery` = `{}`

###### Returns

`Promise`\<`number`\>

##### get()

```ts
get(reader, id): Promise<AuditRecord | undefined>;
```

###### Parameters

###### reader

`string`

###### id

`string`

###### Returns

`Promise`\<[`AuditRecord`](../whorl/audit.md#auditrecord) \| `undefined`\>

##### records()

```ts
records(query?): Promise<readonly AuditRecord[]>;
```

The trail, grouped by reader, then conversation, then run, and within a run
by position in its stream.

Stated, never left as whatever order the rows went in. That order depends
on which streams were folded when, so two hosts with the same trail would
read it back differently, and a rebuild would reorder it.

###### Parameters

###### query?

`RecordQuery` = `{}`

###### Returns

`Promise`\<readonly [`AuditRecord`](../whorl/audit.md#auditrecord)[]\>

##### open()

```ts
static open(driver): Promise<PostgresAuditStore>;
```

Creates the table if it is missing, and refuses one written by another
version.

Takes the driver, so the store shares its pool and its schema. Nothing it
writes skips the epoch check, because the epoch guards a stream's records
and this writes only its own table and a reader's position.

###### Parameters

###### driver

[`PostgresDriver`](../whorl-postgres.md#postgresdriver)

###### Returns

`Promise`\<[`PostgresAuditStore`](#postgresauditstore)\>

***

### PostgresDatasetStore

Where datasets, their cases and the cases' copied content are kept.

#### Implements

- [`DatasetStore`](../whorl/eval.md#datasetstore)

#### Methods

##### addCase()

```ts
addCase(evalCase): Promise<AddCaseOutcome>;
```

Every check, the version bump, and every write in one transaction, with
the dataset's row locked from the first read.

The lock is what makes two captures into one dataset safe. Without it both
would read version N, both write N+1, and the dataset would end one
version on from two membership changes, leaving a score that names N+1
claiming a membership no run ever saw.

###### Parameters

###### evalCase

[`EvalCase`](../whorl/eval.md#evalcase)

###### Returns

`Promise`\<[`AddCaseOutcome`](../whorl/eval.md#addcaseoutcome)\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`addCase`](../whorl/eval.md#addcase-1)

##### capturedFrom()

```ts
capturedFrom(
   datasetId, 
   sourceRunId, 
   sourceEntryNodeId
): Promise<EvalCase | undefined>;
```

The case this dataset already holds for one recorded run and entry point,
if it holds one. This is capture's dedupe key, so a retried capture
converges to one row instead of one per attempt.

###### Parameters

###### datasetId

`string`

###### sourceRunId

[`RunId`](../whorl/events.md#runid)

###### sourceEntryNodeId

[`NodeId`](../whorl/events.md#nodeid)

###### Returns

`Promise`\<[`EvalCase`](../whorl/eval.md#evalcase) \| `undefined`\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`capturedFrom`](../whorl/eval.md#capturedfrom-1)

##### case()

```ts
case(caseId): Promise<EvalCase | undefined>;
```

###### Parameters

###### caseId

`string`

###### Returns

`Promise`\<[`EvalCase`](../whorl/eval.md#evalcase) \| `undefined`\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`case`](../whorl/eval.md#case-1)

##### casesFromSource()

```ts
casesFromSource(tenantId, conversation): Promise<readonly EvalCase[]>;
```

Every case copied from one conversation, across every dataset.

This is the query a sweep looking for erased sources runs, which is why the
store indexes on it. It answers from recorded ids alone and opens nothing.

###### Parameters

###### tenantId

[`TenantId`](../whorl/events.md#tenantid)

###### conversation

[`ConversationId`](../whorl/events.md#conversationid)

###### Returns

`Promise`\<readonly [`EvalCase`](../whorl/eval.md#evalcase)[]\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`casesFromSource`](../whorl/eval.md#casesfromsource-1)

##### createDataset()

```ts
createDataset(input): Promise<Dataset>;
```

Makes a dataset, or returns the one already under that id.

Rejects when that id belongs to another tenant. A dataset id is unique
within a tenant, and handing back somebody else's dataset would both tell
the caller what another tenant holds and quietly answer "created" to a
request that created nothing.

###### Parameters

###### input

[`DatasetInput`](../whorl/eval.md#datasetinput)

###### Returns

`Promise`\<[`Dataset`](../whorl/eval.md#dataset-1)\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`createDataset`](../whorl/eval.md#createdataset-1)

##### dataset()

```ts
dataset(datasetId): Promise<Dataset | undefined>;
```

###### Parameters

###### datasetId

`string`

###### Returns

`Promise`\<[`Dataset`](../whorl/eval.md#dataset-1) \| `undefined`\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`dataset`](../whorl/eval.md#dataset-2)

##### members()

```ts
members(datasetId, version?): Promise<readonly string[]>;
```

The case ids in a dataset at a given version, or at its current one.

A tombstoned case is not a member: its copies are gone, so a run over that
membership could not include it.

###### Parameters

###### datasetId

`string`

###### version?

`number`

###### Returns

`Promise`\<readonly `string`[]\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`members`](../whorl/eval.md#members-1)

##### recordSourceErased()

```ts
recordSourceErased(caseId, at): Promise<boolean>;
```

The read and the write in one transaction, with the case's row locked from
the read. Reading the whole case outside one and writing it whole back
would put the row back as it was read, copies and all, over a tombstone
that landed in the gap.

###### Parameters

###### caseId

`string`

###### at

`number`

###### Returns

`Promise`\<`boolean`\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`recordSourceErased`](../whorl/eval.md#recordsourceerased-1)

##### sources()

```ts
sources(tenantId): Promise<readonly ConversationId[]>;
```

Every conversation in a tenant this store still holds copies from, each
named once.

This is the list a sweep for erased sources walks, and it is deliberately
the store's own list rather than the log's. A conversation that was
destroyed is no longer in the log at all, so a walk of the log would never
reach it — and that is precisely the case where a copy would otherwise
outlive an erasure forever.

A tombstoned case is not counted: its copies are already gone, so nothing
about its source can change what this store holds. The list therefore
shrinks as erasure works through, rather than growing without end.

In no particular order — a store is free to answer in whatever one is
cheapest for it, and the sweep reads every entry either way.

###### Parameters

###### tenantId

[`TenantId`](../whorl/events.md#tenantid)

###### Returns

`Promise`\<readonly [`ConversationId`](../whorl/events.md#conversationid)[]\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`sources`](../whorl/eval.md#sources-1)

##### tombstoneCase()

```ts
tombstoneCase(caseId, tombstone): Promise<boolean>;
```

The read, the version bump, the row, its membership interval, and its
bytes in one step. Anything that erased only some of these would leave a
case half-erased. The case's row is locked from the read, so two sweeps
over one case take turns and the second finds the tombstone.

###### Parameters

###### caseId

`string`

###### tombstone

[`CaseTombstone`](../whorl/eval.md#casetombstone)

###### Returns

`Promise`\<`boolean`\>

###### Implementation of

[`DatasetStore`](../whorl/eval.md#datasetstore).[`tombstoneCase`](../whorl/eval.md#tombstonecase-1)

##### open()

```ts
static open(driver): Promise<PostgresDatasetStore>;
```

Creates the tables if they are missing, and refuses ones written by another version.

###### Parameters

###### driver

[`PostgresDriver`](../whorl-postgres.md#postgresdriver)

###### Returns

`Promise`\<[`PostgresDatasetStore`](#postgresdatasetstore)\>

***

### PostgresEvalStore

The eval store on Postgres. It writes score rows and the reader's position in
one transaction.

#### Implements

- [`EvalStore`](../whorl/eval.md#evalstore)

#### Properties

##### savesCheckpoint

```ts
readonly savesCheckpoint: true = true;
```

Set, because [PostgresEvalStore.append](#append-1) writes the checkpoint row
itself. The projection above then writes none.

###### Implementation of

`EvalStore.savesCheckpoint`

#### Methods

##### append()

```ts
append(batch): Promise<void>;
```

Makes `batch.records` durable, returning only once they are. Keyed so that
folding the same event twice leaves one record.

###### Parameters

###### batch

[`ScoreBatch`](../whorl/eval.md#scorebatch)

###### Returns

`Promise`\<`void`\>

###### Implementation of

`EvalStore.append`

##### count()

```ts
count(): Promise<number>;
```

How many rows the store holds.

###### Returns

`Promise`\<`number`\>

##### distributions()

```ts
distributions(execution, query?): Promise<readonly VariantDistribution[]>;
```

One execution's results, per variant and per case, grouped by the same
aggregator the memory store uses, for the reason
[PostgresEvalStore.summarize](#summarize) gives.

###### Parameters

###### execution

[`ExperimentExecution`](../whorl/eval.md#experimentexecution)

###### query?

[`DistributionQuery`](../whorl/eval.md#distributionquery) = `{}`

###### Returns

`Promise`\<readonly [`VariantDistribution`](../whorl/eval.md#variantdistribution)[]\>

##### get()

```ts
get(reader, id): Promise<ScoreRecord | undefined>;
```

###### Parameters

###### reader

`string`

###### id

`string`

###### Returns

`Promise`\<[`ScoreRecord`](../whorl/eval.md#scorerecord) \| `undefined`\>

##### records()

```ts
records(query?): Promise<readonly ScoreRecord[]>;
```

Every row the query selects, ordered by reader, then conversation, then
run, then scorer and its version. Two versions of one scorer over one run
sit next to each other and the older one comes first.

Sub-runs are included. It is [PostgresEvalStore.summarize](#summarize) that
leaves them out by default.

###### Parameters

###### query?

[`EvalQuery`](#evalquery) = `{}`

###### Returns

`Promise`\<readonly [`ScoreRecord`](../whorl/eval.md#scorerecord)[]\>

##### summarize()

```ts
summarize(query?): Promise<readonly ScoreSummary[]>;
```

What the query selects, grouped by scorer and version.

SQL narrows on everything except sub-runs, and then the same aggregator the
memory store uses adds up what came back. A mean written here in SQL would
be a second answer to "what counts as scored", and the two would drift.

###### Parameters

###### query?

[`ScoreQuery`](../whorl/eval.md#scorequery) = `{}`

###### Returns

`Promise`\<readonly [`ScoreSummary`](../whorl/eval.md#scoresummary)[]\>

##### open()

```ts
static open(driver): Promise<PostgresEvalStore>;
```

Creates the table if it is missing, and refuses one written by another version.

###### Parameters

###### driver

[`PostgresDriver`](../whorl-postgres.md#postgresdriver)

###### Returns

`Promise`\<[`PostgresEvalStore`](#postgresevalstore)\>

***

### PostgresExecutionStore

Where executions go.

Separate from the declaration store because the two rows have opposite rules:
a declaration is written once and never changed, and an execution is written
when it starts and again when it stops. Keyed on `experimentRef`, so writing
one twice leaves one row.

Not a projection, and never registered with the deletion gate — for the same
reason the dataset and declaration stores are not. A reader that holds a
person's erasure until it has caught up should be a reader that keeps what it
read, and this store's rows are configuration and bookkeeping.

#### Implements

- [`ExecutionStore`](../whorl/eval.md#executionstore)

#### Methods

##### execution()

```ts
execution(experimentRef): Promise<
  | ExperimentExecution
| undefined>;
```

###### Parameters

###### experimentRef

`string`

###### Returns

`Promise`\<
  \| [`ExperimentExecution`](../whorl/eval.md#experimentexecution)
  \| `undefined`\>

###### Implementation of

[`ExecutionStore`](../whorl/eval.md#executionstore).[`execution`](../whorl/eval.md#execution-1)

##### executions()

```ts
executions(experimentId): Promise<readonly ExperimentExecution[]>;
```

Every execution of one experiment, oldest first.

###### Parameters

###### experimentId

`string`

###### Returns

`Promise`\<readonly [`ExperimentExecution`](../whorl/eval.md#experimentexecution)[]\>

###### Implementation of

[`ExecutionStore`](../whorl/eval.md#executionstore).[`executions`](../whorl/eval.md#executions-1)

##### record()

```ts
record(execution): Promise<void>;
```

###### Parameters

###### execution

[`ExperimentExecution`](../whorl/eval.md#experimentexecution)

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`ExecutionStore`](../whorl/eval.md#executionstore).[`record`](../whorl/eval.md#record-1)

##### open()

```ts
static open(driver): Promise<PostgresExecutionStore>;
```

Creates the table if it is missing, and refuses one written by another version.

###### Parameters

###### driver

[`PostgresDriver`](../whorl-postgres.md#postgresdriver)

###### Returns

`Promise`\<[`PostgresExecutionStore`](#postgresexecutionstore)\>

***

### PostgresExperimentStore

Where experiment declarations and their executions are kept.

#### Implements

- [`ExperimentStore`](../whorl/eval.md#experimentstore)

#### Methods

##### declare()

```ts
declare(input): Promise<ExperimentDeclaration>;
```

Checks a declaration and stores it, as version 1 or as the next version of
one already here.

Rejects a declaration this build cannot run, and rejects an id another
tenant holds — handing that one over would both say what somebody else has
and answer "declared" to a request that declared nothing.

###### Parameters

###### input

[`ExperimentInput`](../whorl/eval.md#experimentinput)

###### Returns

`Promise`\<[`ExperimentDeclaration`](../whorl/eval.md#experimentdeclaration)\>

###### Implementation of

[`ExperimentStore`](../whorl/eval.md#experimentstore).[`declare`](../whorl/eval.md#declare-1)

##### experiment()

```ts
experiment(experimentId, version?): Promise<
  | ExperimentDeclaration
| undefined>;
```

One version, or the newest when none is named.

###### Parameters

###### experimentId

`string`

###### version?

`number`

###### Returns

`Promise`\<
  \| [`ExperimentDeclaration`](../whorl/eval.md#experimentdeclaration)
  \| `undefined`\>

###### Implementation of

[`ExperimentStore`](../whorl/eval.md#experimentstore).[`experiment`](../whorl/eval.md#experiment-1)

##### versions()

```ts
versions(experimentId): Promise<readonly number[]>;
```

Every version of one experiment, oldest first. Empty when there is no such experiment.

###### Parameters

###### experimentId

`string`

###### Returns

`Promise`\<readonly `number`[]\>

###### Implementation of

[`ExperimentStore`](../whorl/eval.md#experimentstore).[`versions`](../whorl/eval.md#versions-1)

##### open()

```ts
static open(driver): Promise<PostgresExperimentStore>;
```

Creates the table if it is missing, and refuses one written by another version.

###### Parameters

###### driver

[`PostgresDriver`](../whorl-postgres.md#postgresdriver)

###### Returns

`Promise`\<[`PostgresExperimentStore`](#postgresexperimentstore)\>

***

### PostgresHostRecordStore

Where a recorder keeps its rows.

#### Implements

- [`HostRecordStore`](../whorl/metrics.md#hostrecordstore)

#### Methods

##### erase()

```ts
erase(scope): Promise<number>;
```

Removes every record of the conversation and answers with how many there were.

###### Parameters

###### scope

[`ConversationScope`](../whorl/log.md#conversationscope)

###### Returns

`Promise`\<`number`\>

###### Implementation of

[`HostRecordStore`](../whorl/metrics.md#hostrecordstore).[`erase`](../whorl/metrics.md#erase-2)

##### put()

```ts
put(scope, record): Promise<void>;
```

Writes the record, replacing one with the same id in the same conversation.

###### Parameters

###### scope

[`ConversationScope`](../whorl/log.md#conversationscope)

###### record

[`HostRecord`](../whorl/metrics.md#hostrecord)

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`HostRecordStore`](../whorl/metrics.md#hostrecordstore).[`put`](../whorl/metrics.md#put-1)

##### read()

```ts
read(scope, runIds): Promise<readonly HostRecord[]>;
```

Every record of the conversation made under one of these runs, in any order.

###### Parameters

###### scope

[`ConversationScope`](../whorl/log.md#conversationscope)

###### runIds

readonly [`RunId`](../whorl/events.md#runid)[]

###### Returns

`Promise`\<readonly [`HostRecord`](../whorl/metrics.md#hostrecord)[]\>

###### Implementation of

[`HostRecordStore`](../whorl/metrics.md#hostrecordstore).[`read`](../whorl/metrics.md#read-1)

##### open()

```ts
static open(driver): Promise<PostgresHostRecordStore>;
```

Creates the table if it is missing, and refuses one written by another version.

###### Parameters

###### driver

[`PostgresDriver`](../whorl-postgres.md#postgresdriver)

###### Returns

`Promise`\<[`PostgresHostRecordStore`](#postgreshostrecordstore)\>

***

### PostgresMetricsStore

The metrics store on Postgres. It writes metrics rows and the reader's
position in one transaction.

#### Implements

- [`MetricsStore`](../whorl/metrics.md#metricsstore)

#### Properties

##### savesCheckpoint

```ts
readonly savesCheckpoint: true = true;
```

Set, because [PostgresMetricsStore.append](#append-2) writes the checkpoint row
itself. The projection above then writes none.

###### Implementation of

`MetricsStore.savesCheckpoint`

#### Methods

##### append()

```ts
append(batch): Promise<void>;
```

Makes `batch.records` durable, returning only once they are. Keyed so that
folding the same event twice leaves one record.

###### Parameters

###### batch

[`MetricsBatch`](../whorl/metrics.md#metricsbatch)

###### Returns

`Promise`\<`void`\>

###### Implementation of

`MetricsStore.append`

##### count()

```ts
count(query?): Promise<number>;
```

How many rows the query selects, reading none of them. `limit` is ignored.

###### Parameters

###### query?

`RecordQuery` = `{}`

###### Returns

`Promise`\<`number`\>

##### get()

```ts
get(reader, id): Promise<MetricsRecord | undefined>;
```

###### Parameters

###### reader

`string`

###### id

`string`

###### Returns

`Promise`\<[`MetricsRecord`](../whorl/metrics.md#metricsrecord) \| `undefined`\>

##### records()

```ts
records(query?): Promise<readonly MetricsRecord[]>;
```

Every row the query selects, ordered by reader, then conversation, then
run, then position. The run and the position come off the record, which
can differ from the stream it was folded from: an expired tool call is
recorded from the conversation's stream but names the run whose call it
was.

###### Parameters

###### query?

`RecordQuery` = `{}`

###### Returns

`Promise`\<readonly [`MetricsRecord`](../whorl/metrics.md#metricsrecord)[]\>

##### totals()

```ts
totals(query?): Promise<MetricsTotals>;
```

What the query selects, added up.

SQL narrows on reader and conversation and nothing else, and then the
shared aggregator applies the whole query again over what came back. The
reason is `runId`: a run's bill includes the runs beneath it, found by
walking `parentRunId` from row to row, so a filter applied before that walk
can cut the chain. Reader and conversation are safe to push down because no
chain crosses either one.

So a query naming a run but no conversation reads every row for the
reader. That cost grows with the table, and it is the first thing to fix
when a deployment's meter gets large.

###### Parameters

###### query?

[`TotalsQuery`](../whorl/metrics.md#totalsquery) = `{}`

###### Returns

`Promise`\<[`MetricsTotals`](../whorl/metrics.md#metricstotals)\>

##### open()

```ts
static open(driver): Promise<PostgresMetricsStore>;
```

Creates the table if it is missing, and refuses one written by another version.

###### Parameters

###### driver

[`PostgresDriver`](../whorl-postgres.md#postgresdriver)

###### Returns

`Promise`\<[`PostgresMetricsStore`](#postgresmetricsstore)\>

## Interfaces

### EvalQuery

Which score rows to read from the Postgres eval store.

#### Properties

##### caseRef?

```ts
readonly caseRef?: string;
```

One case's rows, across however many trials ran it.

##### conversationId?

```ts
readonly conversationId?: ConversationId;
```

##### experimentRef?

```ts
readonly experimentRef?: string;
```

##### limit?

```ts
readonly limit?: number;
```

No default. Left off, this reads every row.

##### reader?

```ts
readonly reader?: string;
```

Defaults to every reader in the store.

##### runId?

```ts
readonly runId?: RunId;
```

Scores of this run, and no others. A sub-run's scores are its own.

##### runKind?

```ts
readonly runKind?: RunKind;
```

##### scorerId?

```ts
readonly scorerId?: string;
```

##### tenantId?

```ts
readonly tenantId?: TenantId;
```

##### variantId?

```ts
readonly variantId?: string;
```

One variant's rows. The baseline's are under its own reserved id, never under none.

## Type Aliases

### AuditQuery

```ts
type AuditQuery = RecordQuery;
```

Filters for reading audit records back from a [PostgresAuditStore](#postgresauditstore).

***

### MetricsQuery

```ts
type MetricsQuery = RecordQuery;
```

Which metrics rows to read from the Postgres metrics store.

## Variables

### STORE\_SCHEMA\_VERSION

```ts
const STORE_SCHEMA_VERSION: 1 = 1;
```

Bumped whenever the tables below change shape. Nothing is published, so there
is no migration path: drop the tables and let the stores rebuild them.
