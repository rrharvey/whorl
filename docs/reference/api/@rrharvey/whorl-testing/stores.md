# @rrharvey/whorl-testing/stores

The kit that qualifies a family of durable stores.

A family is one store of each kind (audit, metrics, eval, dataset,
experiment, execution) keeping its rows in the same database as the log.
`runStoreConformance` takes a family and registers every case against it.
`whorl/sqlite-stores` and `whorl-postgres/stores` both run it, so the two
families share one body of tests and cannot drift apart.

`runHostRecordStoreConformance` takes one host record store and registers
its cases. The memory, SQLite and Postgres stores all run it.

It is its own package for the same reason the driver kit is: it knows the
projections and the record shapes, and nothing about any one database.

## Interfaces

### DurableAuditStore

Where audit records go. Keyed by record id and reader name, so folding the
same event twice leaves one record.

#### Extends

- [`AuditStore`](../whorl/audit.md#auditstore)

#### Properties

##### savesCheckpoint?

```ts
readonly savesCheckpoint?: boolean;
```

Set when [ProjectionStore.append](../whorl/log.md#append-2) also makes `batch.throughSeq`
durable as this reader's checkpoint, in the same write. Absent or false and
the projection saves the checkpoint itself, after the append returns.

The projection takes this at its word and never checks. A store that sets
it and does not write the row loses nothing, but never advances either, so
every restart folds the whole stream again.

###### Inherited from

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

[`ProjectionBatch`](../whorl/log.md#projectionbatch)\<[`AuditRecord`](../whorl/audit.md#auditrecord)\>

###### Returns

`Promise`\<`void`\>

###### Inherited from

`AuditStore.append`

##### count()

```ts
count(query?): Promise<number>;
```

How many records the query selects. Ignores `limit`.

###### Parameters

###### query?

[`RecordQuery`](#recordquery)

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

###### Parameters

###### query?

[`RecordQuery`](#recordquery)

###### Returns

`Promise`\<readonly [`AuditRecord`](../whorl/audit.md#auditrecord)[]\>

***

### DurableEvalStore

Keyed by record id and reader name, so folding the same event twice leaves one row.

#### Extends

- [`EvalStore`](../whorl/eval.md#evalstore)

#### Properties

##### savesCheckpoint?

```ts
readonly savesCheckpoint?: boolean;
```

Set when [ProjectionStore.append](../whorl/log.md#append-2) also makes `batch.throughSeq`
durable as this reader's checkpoint, in the same write. Absent or false and
the projection saves the checkpoint itself, after the append returns.

The projection takes this at its word and never checks. A store that sets
it and does not write the row loses nothing, but never advances either, so
every restart folds the whole stream again.

###### Inherited from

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

[`ProjectionBatch`](../whorl/log.md#projectionbatch)\<[`ScoreRecord`](../whorl/eval.md#scorerecord)\>

###### Returns

`Promise`\<`void`\>

###### Inherited from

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

###### Parameters

###### execution

[`ExperimentExecution`](../whorl/eval.md#experimentexecution)

###### query?

[`DistributionQuery`](../whorl/eval.md#distributionquery)

###### Returns

`Promise`\<readonly [`VariantDistribution`](../whorl/eval.md#variantdistribution)[]\>

##### records()

```ts
records(query?): Promise<readonly ScoreRecord[]>;
```

###### Parameters

###### query?

[`ScoreRecordQuery`](#scorerecordquery)

###### Returns

`Promise`\<readonly [`ScoreRecord`](../whorl/eval.md#scorerecord)[]\>

##### summarize()

```ts
summarize(query?): Promise<readonly ScoreSummary[]>;
```

###### Parameters

###### query?

[`ScoreQuery`](../whorl/eval.md#scorequery)

###### Returns

`Promise`\<readonly [`ScoreSummary`](../whorl/eval.md#scoresummary)[]\>

***

### DurableMetricsStore

Keyed by record id and reader name, so folding the same event twice leaves one row.

#### Extends

- [`MetricsStore`](../whorl/metrics.md#metricsstore)

#### Properties

##### savesCheckpoint?

```ts
readonly savesCheckpoint?: boolean;
```

Set when [ProjectionStore.append](../whorl/log.md#append-2) also makes `batch.throughSeq`
durable as this reader's checkpoint, in the same write. Absent or false and
the projection saves the checkpoint itself, after the append returns.

The projection takes this at its word and never checks. A store that sets
it and does not write the row loses nothing, but never advances either, so
every restart folds the whole stream again.

###### Inherited from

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

[`ProjectionBatch`](../whorl/log.md#projectionbatch)\<[`MetricsRecord`](../whorl/metrics.md#metricsrecord)\>

###### Returns

`Promise`\<`void`\>

###### Inherited from

`MetricsStore.append`

##### count()

```ts
count(): Promise<number>;
```

How many rows the store holds.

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

###### Parameters

###### query?

[`RecordQuery`](#recordquery)

###### Returns

`Promise`\<readonly [`MetricsRecord`](../whorl/metrics.md#metricsrecord)[]\>

##### totals()

```ts
totals(query?): Promise<MetricsTotals>;
```

###### Parameters

###### query?

[`TotalsQuery`](../whorl/metrics.md#totalsquery)

###### Returns

`Promise`\<[`MetricsTotals`](../whorl/metrics.md#metricstotals)\>

***

### HostRecordStoreFamily

What a host record store hands the shared tests: a way to open fresh storage
and a store on top of it.

#### Type Parameters

##### TStorage

`TStorage`

#### Methods

##### close()?

```ts
close?(storage): Promise<void>;
```

Closes what `fresh`'s function opened. Leave it out when there is nothing to close.

###### Parameters

###### storage

`TStorage`

###### Returns

`Promise`\<`void`\>

##### fresh()

```ts
fresh(): Promise<() => Promise<TStorage>>;
```

Starts a case on storage nothing else has touched, and returns a function
that opens it. The cases call that function a second time, after closing
the first, to stand in for a restart. So every call must open the same
storage.

###### Returns

`Promise`\<() => `Promise`\<`TStorage`\>\>

##### open()

```ts
open(storage): Promise<HostRecordStore>;
```

###### Parameters

###### storage

`TStorage`

###### Returns

`Promise`\<[`HostRecordStore`](../whorl/metrics.md#hostrecordstore)\>

***

### RecordQuery

The narrowing every record store's `records` takes.

#### Extended by

- [`ScoreRecordQuery`](#scorerecordquery)

#### Properties

##### conversationId?

```ts
readonly conversationId?: ConversationId;
```

##### limit?

```ts
readonly limit?: number;
```

No default. Left off, a query reads every row.

##### reader?

```ts
readonly reader?: string;
```

##### runId?

```ts
readonly runId?: RunId;
```

##### tenantId?

```ts
readonly tenantId?: TenantId;
```

***

### ScoreRecordQuery

The narrowing every record store's `records` takes.

#### Extends

- [`RecordQuery`](#recordquery)

#### Properties

##### caseRef?

```ts
readonly caseRef?: string;
```

##### conversationId?

```ts
readonly conversationId?: ConversationId;
```

###### Inherited from

[`RecordQuery`](#recordquery).[`conversationId`](#conversationid)

##### experimentRef?

```ts
readonly experimentRef?: string;
```

##### limit?

```ts
readonly limit?: number;
```

No default. Left off, a query reads every row.

###### Inherited from

[`RecordQuery`](#recordquery).[`limit`](#limit)

##### reader?

```ts
readonly reader?: string;
```

###### Inherited from

[`RecordQuery`](#recordquery).[`reader`](#reader)

##### runId?

```ts
readonly runId?: RunId;
```

###### Inherited from

[`RecordQuery`](#recordquery).[`runId`](#runid)

##### scorerId?

```ts
readonly scorerId?: string;
```

##### tenantId?

```ts
readonly tenantId?: TenantId;
```

###### Inherited from

[`RecordQuery`](#recordquery).[`tenantId`](#tenantid)

##### variantId?

```ts
readonly variantId?: string;
```

***

### StoreFamily

One family, as the kit drives it.

`TDriver` is the family's own driver type, so each method can reach what it
needs, such as a SQLite connection or a Postgres pool, without a cast.

#### Type Parameters

##### TDriver

`TDriver` *extends* [`StorageDriver`](../whorl/log.md#storagedriver)

#### Methods

##### audit()

```ts
audit(driver): Promise<DurableAuditStore>;
```

###### Parameters

###### driver

`TDriver`

###### Returns

`Promise`\<[`DurableAuditStore`](#durableauditstore)\>

##### dataset()

```ts
dataset(driver): Promise<DatasetStore>;
```

###### Parameters

###### driver

`TDriver`

###### Returns

`Promise`\<[`DatasetStore`](../whorl/eval.md#datasetstore)\>

##### eval()

```ts
eval(driver): Promise<DurableEvalStore>;
```

###### Parameters

###### driver

`TDriver`

###### Returns

`Promise`\<[`DurableEvalStore`](#durableevalstore)\>

##### execution()

```ts
execution(driver): Promise<ExecutionStore>;
```

###### Parameters

###### driver

`TDriver`

###### Returns

`Promise`\<[`ExecutionStore`](../whorl/eval.md#executionstore)\>

##### experiment()

```ts
experiment(driver): Promise<ExperimentStore>;
```

###### Parameters

###### driver

`TDriver`

###### Returns

`Promise`\<[`ExperimentStore`](../whorl/eval.md#experimentstore)\>

##### fresh()

```ts
fresh(): Promise<() => Promise<TDriver>>;
```

Starts a case on storage nothing else has touched, and returns a function
that opens a driver over it.

The kit calls that function more than once in some cases, closing the
earlier driver first. That is how it stands in for a restart, so every
call must open the same storage.

###### Returns

`Promise`\<() => `Promise`\<`TDriver`\>\>

##### metrics()

```ts
metrics(driver): Promise<DurableMetricsStore>;
```

###### Parameters

###### driver

`TDriver`

###### Returns

`Promise`\<[`DurableMetricsStore`](#durablemetricsstore)\>

##### query()

```ts
query(driver, sql): Promise<readonly Record<string, unknown>[]>;
```

Runs one read-only SQL statement against the stores' tables, named
without any schema prefix, and returns its rows.

The kit uses it for what the JSON in a row cannot show: that a failed
score left its value column empty, and that a tombstone removed a case's
bytes. The SQL it sends is plain enough to mean the same thing on SQLite
and Postgres. Numbers may come back as strings, so the kit converts them.

###### Parameters

###### driver

`TDriver`

###### sql

`string`

###### Returns

`Promise`\<readonly `Record`\<`string`, `unknown`\>[]\>

##### setDriverVersion()?

```ts
setDriverVersion?(driver, version): Promise<void>;
```

Stamps the driver's schema with another version number, so the next store
opened over it should refuse.

Optional, because only a family that writes the driver's own rows itself
needs the check. A family that saves checkpoints through a function the
driver package exports has no copy of the driver's schema to fall out of
step with, and leaves this out. The case then skips.

###### Parameters

###### driver

`TDriver`

###### version

`number`

###### Returns

`Promise`\<`void`\>

##### setStoreVersion()

```ts
setStoreVersion(driver, version): Promise<void>;
```

Stamps the stores' own tables with another version number, so the next
store opened over them should refuse.

###### Parameters

###### driver

`TDriver`

###### version

`number`

###### Returns

`Promise`\<`void`\>

## Functions

### runHostRecordStoreConformance()

```ts
function runHostRecordStoreConformance<TStorage>(name, family): void;
```

Registers the shared vitest cases that every host record store must pass.
Call it from a test file, once per store.

#### Type Parameters

##### TStorage

`TStorage`

#### Parameters

##### name

`string`

##### family

[`HostRecordStoreFamily`](#hostrecordstorefamily)\<`TStorage`\>

#### Returns

`void`

***

### runStoreConformance()

```ts
function runStoreConformance<TDriver>(name, family): void;
```

Registers the suite. Call it inside a test file.

#### Type Parameters

##### TDriver

`TDriver` *extends* [`StorageDriver`](../whorl/log.md#storagedriver)

#### Parameters

##### name

`string`

How the family should be named in test output.

##### family

[`StoreFamily`](#storefamily)\<`TDriver`\>

Builds the storage and the stores for each case.

#### Returns

`void`
