# @rrharvey/whorl-sqlite-stores

Durable audit, metrics, eval, dataset and host record stores on the
reference SQLite file.

`@rrharvey/whorl-audit`, `@rrharvey/whorl-metrics`, and `@rrharvey/whorl-eval`
each ship a store that keeps everything in a Map, which is durable for exactly
as long as the process is. These keep the same records in the database the log
already lives in, so one file holds a local host's whole state — the log, the
checkpoints, the audit trail, the meter, and the scores.

Its own package because of what a store like this has to know. Writing records
and the checkpoint in one transaction means writing the driver's `checkpoints`
row directly, so the code needs both the record shapes from the projection
packages and the table shapes from the driver. `@rrharvey/whorl-audit` must not
know about a driver, and `@rrharvey/whorl-sqlite` must not depend on the
projections above it, so the one place that can hold both is a package that
sits over all three.

The dataset, experiment and execution stores are the odd ones out and
deliberately so. None is a projection and none keeps a checkpoint. The dataset
store holds a suite's own copies of content, taken at capture under a basis the
host asserted, and erases them by its own decision rather than by folding a
log. The experiment store holds configuration a person wrote before anything
ran, and the execution store holds what happened when it did — including which
variants were given up on, which is a fact no log carries. None of them is
ever registered with the deletion gate.

The host record store is not a projection either. A host recorder writes it
from inside a tool handler, and the host erases a conversation's rows itself.

Scope, the same as the driver underneath it: single-user development and test.

## Classes

### SqliteAuditStore

Keeps audit records in a SQLite database.

#### Implements

- [`AuditStore`](whorl-audit.md#auditstore)

#### Constructors

##### Constructor

```ts
new SqliteAuditStore(driver): SqliteAuditStore;
```

Takes the driver rather than a connection, so this shares the one the driver
already holds. SQLite allows a single writer per file, and a second
connection opened on the same path would sit behind the driver's write lock
with no busy timeout to wait it out.

Writing through the driver's connection skips the epoch check, which is why
the driver warns against it. Nothing written here needs the check: these are
this package's own tables, plus the `checkpoints` row, and a reader does not
own the stream its position is on.

###### Parameters

###### driver

[`SqliteDriver`](whorl-sqlite.md#sqlitedriver)

###### Returns

[`SqliteAuditStore`](#sqliteauditstore)

#### Properties

##### savesCheckpoint

```ts
readonly savesCheckpoint: true = true;
```

Set, because [SqliteAuditStore.append](#append) writes the checkpoint row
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

[`AuditBatch`](whorl-audit.md#auditbatch)

###### Returns

`Promise`\<`void`\>

###### Implementation of

`AuditStore.append`

##### count()

```ts
count(query?): Promise<number>;
```

How many records the query selects, without reading any of them.

Worth having on this store in particular. The trail is the table meant to
outlive everything else in the file, so it is the one a caller should ask
the size of before deciding how much of it to pull back. `limit` is ignored.

###### Parameters

###### query?

[`AuditQuery`](#auditquery) = `{}`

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

`Promise`\<[`AuditRecord`](whorl-audit.md#auditrecord) \| `undefined`\>

##### records()

```ts
records(query?): Promise<readonly AuditRecord[]>;
```

The trail, grouped by reader, then conversation, then run, and within a run
by position in its stream. A conversation's own records sort before its
runs', because they carry no run at all.

Stated rather than left as whatever order the rows went in, because that
one depends on which streams were folded when — two hosts with the same
trail would read it back differently, and a rebuild would reorder it.

###### Parameters

###### query?

[`AuditQuery`](#auditquery) = `{}`

###### Returns

`Promise`\<readonly [`AuditRecord`](whorl-audit.md#auditrecord)[]\>

***

### SqliteDatasetStore

Where datasets, their cases and the cases' copied content are kept.

#### Implements

- [`DatasetStore`](whorl-eval.md#datasetstore)

#### Constructors

##### Constructor

```ts
new SqliteDatasetStore(driver): SqliteDatasetStore;
```

Takes the driver rather than a connection, so this shares the one the
driver already holds. SQLite allows a single writer per file, and a second
connection on the same path would sit behind the driver's write lock with
no busy timeout to wait it out.

###### Parameters

###### driver

[`SqliteDriver`](whorl-sqlite.md#sqlitedriver)

###### Returns

[`SqliteDatasetStore`](#sqlitedatasetstore)

#### Methods

##### addCase()

```ts
addCase(evalCase): Promise<AddCaseOutcome>;
```

Every check, the version bump, and every write in one transaction.

`node:sqlite` is synchronous, so a transaction body runs to the end with
nothing else in this process in between. Reading the version outside one
and writing it inside is what would break: two captures into the same
dataset would both read version N, both write N+1, and the dataset would
end up one version on from two membership changes — leaving a score that
names N+1 claiming a membership no run ever saw.

###### Parameters

###### evalCase

[`EvalCase`](whorl-eval.md#evalcase)

###### Returns

`Promise`\<[`AddCaseOutcome`](whorl-eval.md#addcaseoutcome)\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`addCase`](whorl-eval.md#addcase-1)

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

[`RunId`](whorl-events.md#runid)

###### sourceEntryNodeId

[`NodeId`](whorl-events.md#nodeid)

###### Returns

`Promise`\<[`EvalCase`](whorl-eval.md#evalcase) \| `undefined`\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`capturedFrom`](whorl-eval.md#capturedfrom-1)

##### case()

```ts
case(caseId): Promise<EvalCase | undefined>;
```

###### Parameters

###### caseId

`string`

###### Returns

`Promise`\<[`EvalCase`](whorl-eval.md#evalcase) \| `undefined`\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`case`](whorl-eval.md#case-1)

##### casesFromSource()

```ts
casesFromSource(tenantId, conversationId): Promise<readonly EvalCase[]>;
```

Every case copied from one conversation, across every dataset.

This is the query a sweep looking for erased sources runs, which is why the
store indexes on it. It answers from recorded ids alone and opens nothing.

###### Parameters

###### tenantId

[`TenantId`](whorl-events.md#tenantid)

###### conversationId

[`ConversationId`](whorl-events.md#conversationid)

###### Returns

`Promise`\<readonly [`EvalCase`](whorl-eval.md#evalcase)[]\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`casesFromSource`](whorl-eval.md#casesfromsource-1)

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

[`DatasetInput`](whorl-eval.md#datasetinput)

###### Returns

`Promise`\<[`Dataset`](whorl-eval.md#dataset-1)\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`createDataset`](whorl-eval.md#createdataset-1)

##### dataset()

```ts
dataset(datasetId): Promise<Dataset | undefined>;
```

###### Parameters

###### datasetId

`string`

###### Returns

`Promise`\<[`Dataset`](whorl-eval.md#dataset-1) \| `undefined`\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`dataset`](whorl-eval.md#dataset-2)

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

[`DatasetStore`](whorl-eval.md#datasetstore).[`members`](whorl-eval.md#members-1)

##### recordSourceErased()

```ts
recordSourceErased(caseId, at): Promise<boolean>;
```

The read and the write in one transaction, so a tombstone cannot commit
between them. Reading the whole case outside one and writing it whole back
inside would put the row back as it was read — copies and all — over a
tombstone that landed in the gap.

###### Parameters

###### caseId

`string`

###### at

`number`

###### Returns

`Promise`\<`boolean`\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`recordSourceErased`](whorl-eval.md#recordsourceerased-1)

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

[`TenantId`](whorl-events.md#tenantid)

###### Returns

`Promise`\<readonly [`ConversationId`](whorl-events.md#conversationid)[]\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`sources`](whorl-eval.md#sources-1)

##### tombstoneCase()

```ts
tombstoneCase(caseId, tombstone): Promise<boolean>;
```

Destroys a case's copies and takes it out of its dataset, bumping the
version. The row, the provenance, the basis, and every score naming the
case survive.

###### Parameters

###### caseId

`string`

###### tombstone

[`CaseTombstone`](whorl-eval.md#casetombstone)

###### Returns

`Promise`\<`boolean`\>

###### Implementation of

[`DatasetStore`](whorl-eval.md#datasetstore).[`tombstoneCase`](whorl-eval.md#tombstonecase-1)

***

### SqliteEvalStore

Keeps eval scores in a SQLite database.

#### Implements

- [`EvalStore`](whorl-eval.md#evalstore)

#### Constructors

##### Constructor

```ts
new SqliteEvalStore(driver): SqliteEvalStore;
```

Takes the driver rather than a connection, so this shares the one the driver
already holds. SQLite allows a single writer per file, and a second
connection opened on the same path would sit behind the driver's write lock
with no busy timeout to wait it out.

Writing through the driver's connection skips the epoch check, which is why
the driver warns against it. Nothing written here needs the check: these are
this package's own tables, plus the `checkpoints` row, and a reader does not
own the stream its position is on.

###### Parameters

###### driver

[`SqliteDriver`](whorl-sqlite.md#sqlitedriver)

###### Returns

[`SqliteEvalStore`](#sqliteevalstore)

#### Properties

##### savesCheckpoint

```ts
readonly savesCheckpoint: true = true;
```

Set, because [SqliteEvalStore.append](#append-1) writes the checkpoint row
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

[`ScoreBatch`](whorl-eval.md#scorebatch)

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

One execution's results, per variant and per case.

SQL narrows to the experiment and the same aggregator the memory store uses
groups what came back — for the reason [SqliteEvalStore.summarize](#summarize)
reuses one too. A variance written here in SQL would be a second answer to
"what counts as scored", and the two would drift.

###### Parameters

###### execution

[`ExperimentExecution`](whorl-eval.md#experimentexecution)

###### query?

[`DistributionQuery`](whorl-eval.md#distributionquery) = `{}`

###### Returns

`Promise`\<readonly [`VariantDistribution`](whorl-eval.md#variantdistribution)[]\>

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

`Promise`\<[`ScoreRecord`](whorl-eval.md#scorerecord) \| `undefined`\>

##### records()

```ts
records(query?): Promise<readonly ScoreRecord[]>;
```

Every row the query selects, ordered by reader, then conversation, then run,
then scorer and its version. Two versions of one scorer over one run sit
next to each other and the older one comes first.

Stated rather than left as whatever order the rows went in, because that one
depends on which streams were folded when — two hosts holding the same
scores would read them back differently, and a rebuild would reorder them.

Sub-runs are included. A compaction that failed is a real fact, and it is
[SqliteEvalStore.summarize](#summarize) that leaves them out by default.

###### Parameters

###### query?

[`EvalQuery`](#evalquery) = `{}`

###### Returns

`Promise`\<readonly [`ScoreRecord`](whorl-eval.md#scorerecord)[]\>

##### summarize()

```ts
summarize(query?): Promise<readonly ScoreSummary[]>;
```

What the query selects, grouped by scorer and version.

SQL narrows on everything except sub-runs, and then the same aggregator the
memory store uses adds up what came back. Reusing it is the point: a mean
written here in SQL would be a second answer to "what counts as scored", and
the two would drift. Sub-runs are left to it because that is where the
default lives.

###### Parameters

###### query?

[`ScoreQuery`](whorl-eval.md#scorequery) = `{}`

###### Returns

`Promise`\<readonly [`ScoreSummary`](whorl-eval.md#scoresummary)[]\>

***

### SqliteExecutionStore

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

- [`ExecutionStore`](whorl-eval.md#executionstore)

#### Constructors

##### Constructor

```ts
new SqliteExecutionStore(driver): SqliteExecutionStore;
```

Takes the driver so this shares the connection it already holds, not a second one behind its lock.

###### Parameters

###### driver

[`SqliteDriver`](whorl-sqlite.md#sqlitedriver)

###### Returns

[`SqliteExecutionStore`](#sqliteexecutionstore)

#### Methods

##### execution()

```ts
execution(experimentRef): Promise<ExperimentExecution | undefined>;
```

###### Parameters

###### experimentRef

`string`

###### Returns

`Promise`\<[`ExperimentExecution`](whorl-eval.md#experimentexecution) \| `undefined`\>

###### Implementation of

[`ExecutionStore`](whorl-eval.md#executionstore).[`execution`](whorl-eval.md#execution-1)

##### executions()

```ts
executions(experimentId): Promise<readonly ExperimentExecution[]>;
```

Every execution of one experiment, oldest first.

###### Parameters

###### experimentId

`string`

###### Returns

`Promise`\<readonly [`ExperimentExecution`](whorl-eval.md#experimentexecution)[]\>

###### Implementation of

[`ExecutionStore`](whorl-eval.md#executionstore).[`executions`](whorl-eval.md#executions-1)

##### record()

```ts
record(execution): Promise<void>;
```

###### Parameters

###### execution

[`ExperimentExecution`](whorl-eval.md#experimentexecution)

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`ExecutionStore`](whorl-eval.md#executionstore).[`record`](whorl-eval.md#record-1)

***

### SqliteExperimentStore

Where experiment declarations and their executions are kept.

#### Implements

- [`ExperimentStore`](whorl-eval.md#experimentstore)

#### Constructors

##### Constructor

```ts
new SqliteExperimentStore(driver): SqliteExperimentStore;
```

Takes the driver so this shares the connection it already holds, not a second one behind its lock.

###### Parameters

###### driver

[`SqliteDriver`](whorl-sqlite.md#sqlitedriver)

###### Returns

[`SqliteExperimentStore`](#sqliteexperimentstore)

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

[`ExperimentInput`](whorl-eval.md#experimentinput)

###### Returns

`Promise`\<[`ExperimentDeclaration`](whorl-eval.md#experimentdeclaration)\>

###### Implementation of

[`ExperimentStore`](whorl-eval.md#experimentstore).[`declare`](whorl-eval.md#declare-1)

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
  \| [`ExperimentDeclaration`](whorl-eval.md#experimentdeclaration)
  \| `undefined`\>

###### Implementation of

[`ExperimentStore`](whorl-eval.md#experimentstore).[`experiment`](whorl-eval.md#experiment-1)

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

[`ExperimentStore`](whorl-eval.md#experimentstore).[`versions`](whorl-eval.md#versions-1)

***

### SqliteHostRecordStore

Where a recorder keeps its rows.

#### Implements

- [`HostRecordStore`](whorl-metrics.md#hostrecordstore)

#### Constructors

##### Constructor

```ts
new SqliteHostRecordStore(driver): SqliteHostRecordStore;
```

Takes the driver, so this shares the one connection the driver holds. A
second connection on the same file would wait behind the driver's write
lock with no timeout to wait it out.

###### Parameters

###### driver

[`SqliteDriver`](whorl-sqlite.md#sqlitedriver)

###### Returns

[`SqliteHostRecordStore`](#sqlitehostrecordstore)

#### Methods

##### erase()

```ts
erase(scope): Promise<number>;
```

Removes every record of the conversation and answers with how many there were.

###### Parameters

###### scope

[`ConversationScope`](whorl-log.md#conversationscope)

###### Returns

`Promise`\<`number`\>

###### Implementation of

[`HostRecordStore`](whorl-metrics.md#hostrecordstore).[`erase`](whorl-metrics.md#erase-2)

##### put()

```ts
put(scope, record): Promise<void>;
```

Writes the record, replacing one with the same id in the same conversation.

###### Parameters

###### scope

[`ConversationScope`](whorl-log.md#conversationscope)

###### record

[`HostRecord`](whorl-metrics.md#hostrecord)

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`HostRecordStore`](whorl-metrics.md#hostrecordstore).[`put`](whorl-metrics.md#put-1)

##### read()

```ts
read(scope, runIds): Promise<readonly HostRecord[]>;
```

Every record of the conversation made under one of these runs, in any order.

###### Parameters

###### scope

[`ConversationScope`](whorl-log.md#conversationscope)

###### runIds

readonly [`RunId`](whorl-events.md#runid)[]

###### Returns

`Promise`\<readonly [`HostRecord`](whorl-metrics.md#hostrecord)[]\>

###### Implementation of

[`HostRecordStore`](whorl-metrics.md#hostrecordstore).[`read`](whorl-metrics.md#read-1)

***

### SqliteMetricsStore

Keeps metrics rows in a SQLite database.

#### Implements

- [`MetricsStore`](whorl-metrics.md#metricsstore)

#### Constructors

##### Constructor

```ts
new SqliteMetricsStore(driver): SqliteMetricsStore;
```

Takes the driver rather than a connection, so this shares the one the driver
already holds. SQLite allows a single writer per file, and a second
connection opened on the same path would sit behind the driver's write lock
with no busy timeout to wait it out.

Writing through the driver's connection skips the epoch check, which is why
the driver warns against it. Nothing written here needs the check: these are
this package's own tables, plus the `checkpoints` row, and a reader does not
own the stream its position is on.

###### Parameters

###### driver

[`SqliteDriver`](whorl-sqlite.md#sqlitedriver)

###### Returns

[`SqliteMetricsStore`](#sqlitemetricsstore)

#### Properties

##### savesCheckpoint

```ts
readonly savesCheckpoint: true = true;
```

Set, because [SqliteMetricsStore.append](#append-2) writes the checkpoint row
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

[`MetricsBatch`](whorl-metrics.md#metricsbatch)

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

[`MetricsQuery`](#metricsquery) = `{}`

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

`Promise`\<[`MetricsRecord`](whorl-metrics.md#metricsrecord) \| `undefined`\>

##### records()

```ts
records(query?): Promise<readonly MetricsRecord[]>;
```

Every row the query selects, ordered the same way the audit store's are:
reader, then conversation, then run, then position. Note the run and the
position come off the record rather than off the stream it was folded from —
an expired tool call is recorded from the conversation's stream but names
the run whose call it was.

###### Parameters

###### query?

[`MetricsQuery`](#metricsquery) = `{}`

###### Returns

`Promise`\<readonly [`MetricsRecord`](whorl-metrics.md#metricsrecord)[]\>

##### totals()

```ts
totals(query?): Promise<MetricsTotals>;
```

What the query selects, added up.

SQL narrows on reader and conversation and nothing else, and then the shared
aggregator applies the whole query again over what came back. The reason is
`runId`: a run's bill includes the runs beneath it, which are found by
walking `parentRunId` from row to row, so a filter applied before that walk
can cut the chain. An experiment that ran A, which spawned B with no
experiment of its own, which spawned C, would lose C the moment B's rows
were filtered out ahead of the walk. Reader and conversation are safe to push
down because no chain crosses either one.

So a query naming a run but no conversation reads every row for the reader.
That is fine for one machine's database and would not be for a real one.

###### Parameters

###### query?

[`TotalsQuery`](whorl-metrics.md#totalsquery) = `{}`

###### Returns

`Promise`\<[`MetricsTotals`](whorl-metrics.md#metricstotals)\>

## Interfaces

### AuditQuery

Filters for reading audit records back from a [SqliteAuditStore](#sqliteauditstore). Every
field is optional, and each one narrows the result.

#### Properties

##### conversationId?

```ts
readonly conversationId?: ConversationId;
```

##### limit?

```ts
readonly limit?: number;
```

No default. Left off, this reads the whole trail.

##### reader?

```ts
readonly reader?: string;
```

Defaults to every reader in the store.

##### runId?

```ts
readonly runId?: RunId;
```

Records this run wrote, and no others. Sub-runs are not followed.

##### tenantId?

```ts
readonly tenantId?: TenantId;
```

***

### EvalQuery

Filters for reading scores back from a [SqliteEvalStore](#sqliteevalstore). Every field
is optional, and each one narrows the result.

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

***

### MetricsQuery

Filters for reading metrics rows back from a [SqliteMetricsStore](#sqlitemetricsstore).
Every field is optional, and each one narrows the result.

#### Properties

##### conversationId?

```ts
readonly conversationId?: ConversationId;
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

Rows this run wrote, and no others. Sub-runs are not followed — that walk
belongs to [SqliteMetricsStore.totals](#totals), which is where a bill is
added up.

##### tenantId?

```ts
readonly tenantId?: TenantId;
```

## Variables

### STORE\_SCHEMA\_VERSION

```ts
const STORE_SCHEMA_VERSION: 1 = 1;
```

Bumped whenever the tables below change shape. Nothing is published, so there
is no migration path: delete the development database and let it rebuild.
