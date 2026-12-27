# @rharvey/whorl/eval

The eval harness, as far as it goes: score runs the log already recorded.

The harness is one reader and one writer of things that already exist, not a
subsystem. A scorer is a projection over a durable log, the same kind of
thing audit is.

Three things are here. Scoring, which reads a run the log already recorded
and writes a row per scorer. Replay: the fixtures read out of a recorded run,
the matcher that picks which recorded call answers a live one, the shim the
loop consults instead of running a tool, and the driver that copies the
recorded transcript into a conversation of its own and runs a fresh turn over
it. A replayed run is a run, with its own stream and its own events, so
nothing downstream has to learn a new shape. And divergence taint, which
compares a replay to its recording afterwards and says where the two parted.

And datasets: the case shape, a store to hold cases and version a dataset's
membership, capture that promotes one recorded exchange into a case with its
own copy of everything it needs, a sampling rule for doing that in bulk, and
the case-driven replay that can run a prompt a bare replay refuses because it
has the slot members to seed. And the sweep that carries a deletion of the
source into the copies, tombstoning every case whose asserted basis does not
outlive it — by reading the log rather than by registering with it, so a
dataset can never hold up an erasure.

And experiments: a variant as a declared change to the configuration in the
same terms the recipe records, an experiment declaration that names a
dataset, a baseline, its variants and what it may spend, and a store to
version and hold those. Then the runner that walks one — a dataset times
variants times trials, one replay at a time, stopping at the declared spend
ceiling and giving up on a variant whose first runs all fail — and the query
that reads back what it produced as distributions rather than as a verdict.

## Classes

### MemoryDatasetStore

**`Stable`**

A dataset store that keeps everything in memory.

For tests, and for nothing else. It holds the **only** copy of the content it
captured — the whole point of capture is that the copy outlives the log, and
this one does not outlive the process. Use the SQLite store in
`@rharvey/whorl/sqlite-stores` for anything a suite is meant to run against
twice.

#### Implements

- [`DatasetStore`](#datasetstore)

#### Constructors

##### Constructor

```ts
new MemoryDatasetStore(): MemoryDatasetStore;
```

###### Returns

[`MemoryDatasetStore`](#memorydatasetstore)

#### Methods

##### addCase()

```ts
addCase(evalCase): Promise<AddCaseOutcome>;
```

Adds a case and bumps the dataset's version. Cases are immutable, so this never overwrites one.

###### Parameters

###### evalCase

[`EvalCase`](#evalcase)

###### Returns

`Promise`\<[`AddCaseOutcome`](#addcaseoutcome)\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`addCase`](#addcase-1)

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

[`RunId`](events.md#runid)

###### sourceEntryNodeId

[`NodeId`](events.md#nodeid)

###### Returns

`Promise`\<[`EvalCase`](#evalcase) \| `undefined`\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`capturedFrom`](#capturedfrom-1)

##### case()

```ts
case(caseId): Promise<EvalCase | undefined>;
```

###### Parameters

###### caseId

`string`

###### Returns

`Promise`\<[`EvalCase`](#evalcase) \| `undefined`\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`case`](#case-1)

##### casesFromSource()

```ts
casesFromSource(tenantId, conversationId): Promise<readonly EvalCase[]>;
```

Every case copied from one conversation, across every dataset.

This is the query a sweep looking for erased sources runs, which is why the
store indexes on it. It answers from recorded ids alone and opens nothing.

###### Parameters

###### tenantId

[`TenantId`](events.md#tenantid)

###### conversationId

[`ConversationId`](events.md#conversationid)

###### Returns

`Promise`\<readonly [`EvalCase`](#evalcase)[]\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`casesFromSource`](#casesfromsource-1)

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

[`DatasetInput`](#datasetinput)

###### Returns

`Promise`\<[`Dataset`](#dataset-1)\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`createDataset`](#createdataset-1)

##### dataset()

```ts
dataset(datasetId): Promise<Dataset | undefined>;
```

###### Parameters

###### datasetId

`string`

###### Returns

`Promise`\<[`Dataset`](#dataset-1) \| `undefined`\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`dataset`](#dataset-2)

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

[`DatasetStore`](#datasetstore).[`members`](#members-1)

##### recordSourceErased()

```ts
recordSourceErased(caseId, at): Promise<boolean>;
```

Records that the content this case was copied from has been erased.

Dumb on purpose. It writes the date and decides nothing: whether the case
survives that erasure is read off the basis it recorded at capture, by
whatever runs the sweep.

The first date written is the one that stays. A sweep that runs every hour
would otherwise push the date forward every hour, and the fact worth
keeping is when the erasure was first seen, not when it was last confirmed.
That makes a repeated call do nothing, which is what a sweep needs.

This does not bump the dataset's version. The case is still in the dataset
with the same copies, so nothing a score ran over has changed — the version
tracks membership and only membership.

###### Parameters

###### caseId

`string`

###### at

`number`

###### Returns

`Promise`\<`boolean`\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`recordSourceErased`](#recordsourceerased-1)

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

[`TenantId`](events.md#tenantid)

###### Returns

`Promise`\<readonly [`ConversationId`](events.md#conversationid)[]\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`sources`](#sources-1)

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

[`CaseTombstone`](#casetombstone)

###### Returns

`Promise`\<`boolean`\>

###### Implementation of

[`DatasetStore`](#datasetstore).[`tombstoneCase`](#tombstonecase-1)

***

### MemoryEvalStore

**`Stable`**

A score store that keeps everything in a Map. For tests and for reading a
short-lived process's scores — it is durable for exactly as long as the
process is. See the warning at the top of this file before pairing one with a
durable checkpoint.

#### Implements

- [`EvalStore`](#evalstore)

#### Constructors

##### Constructor

```ts
new MemoryEvalStore(): MemoryEvalStore;
```

###### Returns

[`MemoryEvalStore`](#memoryevalstore)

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

[`ScoreBatch`](#scorebatch)

###### Returns

`Promise`\<`void`\>

###### Implementation of

`EvalStore.append`

##### get()

```ts
get(reader, id): ScoreRecord | undefined;
```

###### Parameters

###### reader

`string`

###### id

`string`

###### Returns

[`ScoreRecord`](#scorerecord) \| `undefined`

##### records()

```ts
records(): readonly ScoreRecord[];
```

Every row held, in insertion order.

###### Returns

readonly [`ScoreRecord`](#scorerecord)[]

##### summarize()

```ts
summarize(query?): readonly ScoreSummary[];
```

###### Parameters

###### query?

[`ScoreQuery`](#scorequery) = `{}`

###### Returns

readonly [`ScoreSummary`](#scoresummary)[]

***

### MemoryExecutionStore

**`Stable`**

An execution store that keeps everything in memory.

For tests. A row here says which variants were abandoned, and that is exactly
the fact nothing else can reconstruct — so a real suite wants a store that
survives the process.

#### Implements

- [`ExecutionStore`](#executionstore)

#### Constructors

##### Constructor

```ts
new MemoryExecutionStore(): MemoryExecutionStore;
```

###### Returns

[`MemoryExecutionStore`](#memoryexecutionstore)

#### Methods

##### execution()

```ts
execution(experimentRef): Promise<ExperimentExecution | undefined>;
```

###### Parameters

###### experimentRef

`string`

###### Returns

`Promise`\<[`ExperimentExecution`](#experimentexecution) \| `undefined`\>

###### Implementation of

[`ExecutionStore`](#executionstore).[`execution`](#execution-1)

##### executions()

```ts
executions(experimentId): Promise<readonly ExperimentExecution[]>;
```

Every execution of one experiment, oldest first.

###### Parameters

###### experimentId

`string`

###### Returns

`Promise`\<readonly [`ExperimentExecution`](#experimentexecution)[]\>

###### Implementation of

[`ExecutionStore`](#executionstore).[`executions`](#executions-1)

##### record()

```ts
record(execution): Promise<void>;
```

###### Parameters

###### execution

[`ExperimentExecution`](#experimentexecution)

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`ExecutionStore`](#executionstore).[`record`](#record-1)

***

### MemoryExperimentStore

**`Stable`**

An experiment store that keeps everything in memory. For tests, and for
nothing else — a declaration a suite is meant to run twice has to survive a
restart.

#### Implements

- [`ExperimentStore`](#experimentstore)

#### Constructors

##### Constructor

```ts
new MemoryExperimentStore(): MemoryExperimentStore;
```

###### Returns

[`MemoryExperimentStore`](#memoryexperimentstore)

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

[`ExperimentInput`](#experimentinput)

###### Returns

`Promise`\<[`ExperimentDeclaration`](#experimentdeclaration)\>

###### Implementation of

[`ExperimentStore`](#experimentstore).[`declare`](#declare-1)

##### experiment()

```ts
experiment(experimentId, version?): Promise<ExperimentDeclaration | undefined>;
```

One version, or the newest when none is named.

###### Parameters

###### experimentId

`string`

###### version?

`number`

###### Returns

`Promise`\<[`ExperimentDeclaration`](#experimentdeclaration) \| `undefined`\>

###### Implementation of

[`ExperimentStore`](#experimentstore).[`experiment`](#experiment-1)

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

[`ExperimentStore`](#experimentstore).[`versions`](#versions-1)

## Interfaces

### AssemblyConfigDelta

**`Stable`**

The assembly knobs a declaration can hold.

`estimator` is not here. It is code, so it is named by `estimatorId` on the
delta instead.

#### Properties

##### budgetLimit?

```ts
readonly budgetLimit?: number;
```

##### dataNotice?

```ts
readonly dataNotice?: boolean;
```

Whether the system region ends with the notice on how to read slot content and tool results.

##### defaultSuspensionTimeoutMs?

```ts
readonly defaultSuspensionTimeoutMs?: number;
```

##### headroom?

```ts
readonly headroom?: number;
```

##### includeDate?

```ts
readonly includeDate?: boolean;
```

##### includeInterrupted?

```ts
readonly includeInterrupted?: boolean;
```

##### maxSteps?

```ts
readonly maxSteps?: number;
```

##### placementPolicy?

```ts
readonly placementPolicy?: PlacementPolicy;
```

##### restatementSteps?

```ts
readonly restatementSteps?: RestatementSteps;
```

Replaced whole, so a variant naming this states the cadence of every
restated field.

Not a partial one, and the difference is bytes: a key left out does not fall
back to the baseline's number, it falls back to the framework's — so a
variant meaning to move one cadence would move all three and the report
would credit the change to the one it named.

##### slotBlockPosition?

```ts
readonly slotBlockPosition?: SlotBlockPosition;
```

##### systemPrompt?

```ts
readonly systemPrompt?: SystemPrompt;
```

##### tools?

```ts
readonly tools?: readonly ToolDeclaration[];
```

***

### CaptureRequest

**`Stable`**

What capturing a recorded run as a case needs: the run, the dataset, and the
basis for keeping its content.

#### Properties

##### basis

```ts
readonly basis: RetentionBasis;
```

The host's claim that it has a reason to keep this copy. Required: there is
no capture without one, and no default that could stand in for a host that
has not decided.

##### capturedBy

```ts
readonly capturedBy: PrincipalId;
```

Who ran the capture. Recorded on the case beside when.

##### caseId?

```ts
readonly caseId?: string;
```

Minted when left out. Callers pass one only to make a test's ids readable.

##### datasetId

```ts
readonly datasetId: string;
```

##### driver

```ts
readonly driver: StorageDriver;
```

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### source

```ts
readonly source: RunAddress;
```

The recorded run to promote, and the conversation whose streams and blobs hold it.

##### store

```ts
readonly store: DatasetStore;
```

***

### CaseContent

**`Stable`**

The half of a case that is a copy of somebody's content, and the half a
tombstone destroys.

`blobs` is why this is worth copying at all. A `ContentPart` that points at a
blob carries a `blob:<hash>` address with no conversation in it, so the same
part resolves in any namespace holding those bytes under that hash. The parts
are therefore copied untouched and the bytes travel beside them.

#### Properties

##### blobs

```ts
readonly blobs: readonly BlobRecord[];
```

The bytes behind every blob-backed part in any of the above, by content hash.

##### fixtures

```ts
readonly fixtures: readonly Fixture[];
```

Every recorded tool call a replay of this case may answer from.

##### reference

```ts
readonly reference: CaseReference;
```

##### slots

```ts
readonly slots: readonly RenderedSlot[];
```

The slot members the recorded prompt held at the entry point, in render
order. Post-budget: this is what the prompt held, which can be fewer
members than the slot did.

##### slotsChangedMidRun

```ts
readonly slotsChangedMidRun: boolean;
```

The recorded run's slot block changed after its first step — a hook wrote
one mid-run, or something else did.

A case can carry the state the prompt had at the entry point and nothing
else: the writes that came later went to a stream the case does not hold.
So this says the case cannot reproduce the recording past the step it
moved at, and a replay refuses rather than sending a prompt that is quietly
wrong. Recorded at capture, because the run's own stream is the only place
the answer is, and it may be gone by the time anyone asks.

##### transcript

```ts
readonly transcript: readonly MessageDraft[];
```

The transcript up to the entry point, oldest first. This is what the recorded prompt was built from.

***

### CaseDistribution

**`Stable`**

One case's trials under one variant and one scorer.

#### Properties

##### caseRef

```ts
readonly caseRef: string;
```

##### errored

```ts
readonly errored: number;
```

Rows where the scorer itself threw. Not zeros, and not part of the mean.

##### judged

```ts
readonly judged: number;
```

##### max?

```ts
readonly max?: number;
```

##### mean?

```ts
readonly mean?: number;
```

##### min?

```ts
readonly min?: number;
```

##### passed

```ts
readonly passed: number;
```

##### scored

```ts
readonly scored: number;
```

##### trials

```ts
readonly trials: number;
```

Rows for this case under this variant and scorer.

##### variance?

```ts
readonly variance?: number;
```

Population variance over this case's scored trials. Absent below two of them.

***

### CaseProvenance

**`Stable`**

Which source content this case was copied from, and who copied it.

Every field is a recorded id and nothing more. An id holds no bytes in place,
makes no deletion wait, and stays readable after what it names is destroyed —
which is exactly what "fixtures copy, they do not pin" has to mean for a
dataset that outlives its source.

This is the block a sweep looking for erased sources reads: one case is one
run in one conversation, so a store indexes on the tenant and conversation
here to answer "which cases came from this conversation" without opening any.

#### Properties

##### capturedAt

```ts
readonly capturedAt: number;
```

##### capturedBy

```ts
readonly capturedBy: PrincipalId;
```

##### sourceConversationId

```ts
readonly sourceConversationId: ConversationId;
```

##### sourceEntryNodeId

```ts
readonly sourceEntryNodeId: NodeId;
```

The head the recorded run assembled its first step against — where the exchange was cut.

##### sourceRunId

```ts
readonly sourceRunId: RunId;
```

##### sourceTenantId

```ts
readonly sourceTenantId: TenantId;
```

***

### CaseReference

**`Stable`**

What the recorded run produced, kept so a scorer has something to compare a
replay against.

These are reference outputs, not instructions. Nothing replays them; a case
that reproduces them exactly and a case that departs are both valid runs, and
which of those matters is a scorer's decision.

#### Properties

##### outputs

```ts
readonly outputs: readonly MessageDraft[];
```

Every message the recorded run appended, oldest first — the model's and the tools' alike.

##### terminal

```ts
readonly terminal: CaseTerminal;
```

***

### CaseTerminal

**`Stable`**

How the recorded run ended, and what the model said as it went.

#### Properties

##### failure?

```ts
readonly failure?: Failure;
```

Present when the run failed, exactly as the recording wrote it.

##### stepCount?

```ts
readonly stepCount?: number;
```

##### stopReasons

```ts
readonly stopReasons: readonly string[];
```

Why each model response stopped, in step order.

##### type?

```ts
readonly type?: string;
```

`run.completed`, `run.failed`, or `run.cancelled`. Absent for a run whose stream has no ending.

***

### CaseTombstone

**`Stable`**

When a case was taken out of use, and why.

#### Properties

##### reason

```ts
readonly reason: TombstoneReason;
```

##### tombstonedAt

```ts
readonly tombstonedAt: number;
```

***

### Dataset

**`Stable`**

A named, versioned set of cases in one tenant.

#### Properties

##### createdAt

```ts
readonly createdAt: number;
```

##### datasetId

```ts
readonly datasetId: string;
```

##### name?

```ts
readonly name?: string;
```

For a human. Never parsed, never unique.

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### version

```ts
readonly version: number;
```

Starts at 1 for an empty dataset and goes up by one on every membership change.

***

### DatasetInput

**`Stable`**

What creating a dataset needs.

#### Properties

##### createdAt

```ts
readonly createdAt: number;
```

##### datasetId

```ts
readonly datasetId: string;
```

##### name?

```ts
readonly name?: string;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

***

### DatasetStore

**`Stable`**

Where datasets, their cases and the cases' copied content are kept.

#### Methods

##### addCase()

```ts
addCase(evalCase): Promise<AddCaseOutcome>;
```

Adds a case and bumps the dataset's version. Cases are immutable, so this never overwrites one.

###### Parameters

###### evalCase

[`EvalCase`](#evalcase)

###### Returns

`Promise`\<[`AddCaseOutcome`](#addcaseoutcome)\>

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

[`RunId`](events.md#runid)

###### sourceEntryNodeId

[`NodeId`](events.md#nodeid)

###### Returns

`Promise`\<[`EvalCase`](#evalcase) \| `undefined`\>

##### case()

```ts
case(caseId): Promise<EvalCase | undefined>;
```

###### Parameters

###### caseId

`string`

###### Returns

`Promise`\<[`EvalCase`](#evalcase) \| `undefined`\>

##### casesFromSource()

```ts
casesFromSource(tenantId, conversationId): Promise<readonly EvalCase[]>;
```

Every case copied from one conversation, across every dataset.

This is the query a sweep looking for erased sources runs, which is why the
store indexes on it. It answers from recorded ids alone and opens nothing.

###### Parameters

###### tenantId

[`TenantId`](events.md#tenantid)

###### conversationId

[`ConversationId`](events.md#conversationid)

###### Returns

`Promise`\<readonly [`EvalCase`](#evalcase)[]\>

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

[`DatasetInput`](#datasetinput)

###### Returns

`Promise`\<[`Dataset`](#dataset-1)\>

##### dataset()

```ts
dataset(datasetId): Promise<Dataset | undefined>;
```

###### Parameters

###### datasetId

`string`

###### Returns

`Promise`\<[`Dataset`](#dataset-1) \| `undefined`\>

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

##### recordSourceErased()

```ts
recordSourceErased(caseId, at): Promise<boolean>;
```

Records that the content this case was copied from has been erased.

Dumb on purpose. It writes the date and decides nothing: whether the case
survives that erasure is read off the basis it recorded at capture, by
whatever runs the sweep.

The first date written is the one that stays. A sweep that runs every hour
would otherwise push the date forward every hour, and the fact worth
keeping is when the erasure was first seen, not when it was last confirmed.
That makes a repeated call do nothing, which is what a sweep needs.

This does not bump the dataset's version. The case is still in the dataset
with the same copies, so nothing a score ran over has changed — the version
tracks membership and only membership.

###### Parameters

###### caseId

`string`

###### at

`number`

###### Returns

`Promise`\<`boolean`\>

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

[`TenantId`](events.md#tenantid)

###### Returns

`Promise`\<readonly [`ConversationId`](events.md#conversationid)[]\>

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

[`CaseTombstone`](#casetombstone)

###### Returns

`Promise`\<`boolean`\>

***

### DistributionQuery

**`Stable`**

Which scores to summarize: by reader, scorer and variant.

#### Properties

##### includeSubRuns?

```ts
readonly includeSubRuns?: boolean;
```

Defaults to false, matching the score query. A compaction inside an eval run
scores as itself, and its score is not the run's.

##### reader?

```ts
readonly reader?: string;
```

Defaults to every reader in the store.

##### scorerId?

```ts
readonly scorerId?: string;
```

##### variantId?

```ts
readonly variantId?: string;
```

***

### ErasedSource

**`Stable`**

One source conversation the sweep found erased.

#### Properties

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### erasedAt

```ts
readonly erasedAt: number;
```

When the mark was written, or — for a conversation already destroyed — when the sweep found it gone.

##### state

```ts
readonly state: "marked" | "destroyed";
```

***

### ErasureSweep

**`Stable`**

What an erasure sweep found: the conversations it read and the cases it took out of use.

#### Properties

##### cases

```ts
readonly cases: readonly SweptCase[];
```

Every case the sweep decided about, in the order it did.

##### checked

```ts
readonly checked: readonly ConversationId[];
```

The source conversations the sweep read the log for.

A conversation whose cases have all been tombstoned already is not read and
so is not here, even when a caller named it. There is nothing left for an
erasure to reach, and nothing to prove the stream ever held anything.

##### erased

```ts
readonly erased: readonly ErasedSource[];
```

***

### ErasureSweepRequest

**`Stable`**

What an erasure sweep needs: the driver, the dataset store, the tenant, and
optionally which source conversations to check.

#### Properties

##### driver

```ts
readonly driver: StorageDriver;
```

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get fixed timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### sources?

```ts
readonly sources?: readonly ConversationId[];
```

Which source conversations to ask about. Left out means every one the store
still holds copies from, which is the sweep proper.

Naming them is for a host that has just marked a conversation and wants the
copies of it gone now rather than at the next sweep. It is a shortcut to
the same answer and never a substitute: a host that only ever names
conversations it knows about misses the ones it crashed halfway through.

##### store

```ts
readonly store: DatasetStore;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

***

### EvalCase

**`Stable`**

One case in a dataset: a recorded exchange with copies of the content it
needs, so it can be replayed after its source is gone.

#### Properties

##### basis

```ts
readonly basis: RetentionBasis;
```

##### caseId

```ts
readonly caseId: string;
```

##### content?

```ts
readonly content?: CaseContent;
```

The copies. Absent once the case is tombstoned — the row, the provenance,
the basis and every score computed from it survive, and the content does
not.

##### datasetId

```ts
readonly datasetId: string;
```

##### provenance

```ts
readonly provenance: CaseProvenance;
```

##### sourceErasedAt?

```ts
readonly sourceErasedAt?: number;
```

When the content this case was copied from was found erased.

Written whichever way the case then went. Without it, "kept because the
basis said it survives erasure" and "never had an erased source" would be
the same row, and that is exactly the population a later legal answer needs
to be able to select.

##### tenantId

```ts
readonly tenantId: TenantId;
```

The tenant. A case never crosses one: capture refuses a dataset in a
different tenant from the source, the same outright refusal a replay makes.

##### tombstone?

```ts
readonly tombstone?: CaseTombstone;
```

***

### ExecutionSpend

**`Stable`**

What the meter said the last time the runner asked.

Read from the metrics projection through the existing `experimentRef` query.
There is no second cost accounting here and there must not be one: every eval
model call is already a run's own metered event.

It is harness spend only. What host code spent on outside services during
the experiment never reaches the log, so it is not in these figures.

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

Absent when nothing could be priced. A host with no price sheet gets no cost at all.

###### amount

```ts
readonly amount: number;
```

###### currency

```ts
readonly currency: string;
```

##### inputTokens

```ts
readonly inputTokens: number;
```

##### outputTokens

```ts
readonly outputTokens: number;
```

##### totalTokens

```ts
readonly totalTokens: number;
```

The four above added up, which is what a token ceiling is compared against.

##### unmetered?

```ts
readonly unmetered?: number;
```

Requests whose process died, closed by recovery, that nobody could put a
number on. Above zero and no ceiling can be enforced. Absent means none.

##### unpriced

```ts
readonly unpriced: number;
```

Rows carrying spend nobody could price. Above zero and a money ceiling cannot be enforced.

***

### ExecutionStore

**`Stable`**

Where executions go.

Separate from the declaration store because the two rows have opposite rules:
a declaration is written once and never changed, and an execution is written
when it starts and again when it stops. Keyed on `experimentRef`, so writing
one twice leaves one row.

Not a projection, and never registered with the deletion gate — for the same
reason the dataset and declaration stores are not. A reader that holds a
person's erasure until it has caught up should be a reader that keeps what it
read, and this store's rows are configuration and bookkeeping.

#### Methods

##### execution()

```ts
execution(experimentRef): Promise<ExperimentExecution | undefined>;
```

###### Parameters

###### experimentRef

`string`

###### Returns

`Promise`\<[`ExperimentExecution`](#experimentexecution) \| `undefined`\>

##### executions()

```ts
executions(experimentId): Promise<readonly ExperimentExecution[]>;
```

Every execution of one experiment, oldest first.

###### Parameters

###### experimentId

`string`

###### Returns

`Promise`\<readonly [`ExperimentExecution`](#experimentexecution)[]\>

##### record()

```ts
record(execution): Promise<void>;
```

###### Parameters

###### execution

[`ExperimentExecution`](#experimentexecution)

###### Returns

`Promise`\<`void`\>

***

### ExperimentDeclaration

**`Stable`**

A stored declaration: the input with the two defaults resolved and a version
on it.

`trials` and `failFastAfter` are numbers here rather than optional, so the
runner never has to know what the default was. The row says what it ran.

#### Properties

##### baseline

```ts
readonly baseline: VariantDelta;
```

##### ceiling

```ts
readonly ceiling: SpendCeiling;
```

##### datasetId

```ts
readonly datasetId: string;
```

##### datasetVersion

```ts
readonly datasetVersion: number;
```

##### declaredAt

```ts
readonly declaredAt: number;
```

##### declaredBy

```ts
readonly declaredBy: PrincipalId;
```

##### experimentId

```ts
readonly experimentId: string;
```

##### failFastAfter

```ts
readonly failFastAfter: number;
```

##### label?

```ts
readonly label?: string;
```

##### scorers

```ts
readonly scorers: readonly string[];
```

##### specs?

```ts
readonly specs?: Readonly<Record<string, ToolEvalSpec>>;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### trials

```ts
readonly trials: number;
```

##### variants

```ts
readonly variants: readonly Variant[];
```

##### version

```ts
readonly version: number;
```

Starts at 1 and goes up by one on every edit. Never rewritten.

***

### ExperimentExecution

**`Stable`**

One run of an experiment: which declaration it ran, how far it got, and each
variant's outcome.

#### Properties

##### cases

```ts
readonly cases: readonly string[];
```

The cases every variant ran, in order. The same set for all of them.

##### datasetId

```ts
readonly datasetId: string;
```

##### datasetVersion

```ts
readonly datasetVersion: number;
```

##### declarationVersion

```ts
readonly declarationVersion: number;
```

Which version of the declaration this ran. Declarations are immutable, so this pins it exactly.

##### endedAt?

```ts
readonly endedAt?: number;
```

##### experimentId

```ts
readonly experimentId: string;
```

##### experimentRef

```ts
readonly experimentRef: string;
```

Minted here, and what lands on every one of this execution's runs as `experimentRef`.

##### reason?

```ts
readonly reason?: object;
```

Why it ended the way it did. Absent on `completed`.

###### code

```ts
readonly code: string;
```

###### message

```ts
readonly message: string;
```

##### scorers

```ts
readonly scorers: readonly string[];
```

The scorer ids the declaration named.

Here so a reader comparing this against the scorer ids in the results can
see that a declared scorer produced nothing, rather than reading its absence
as a scorer that had nothing to say.

##### skippedCases

```ts
readonly skippedCases: readonly SkippedCase[];
```

Cases in the pinned membership that no variant could run, and why.

##### spend?

```ts
readonly spend?: ExecutionSpend;
```

The last reading taken. Absent when nothing was ever read.

##### startedAt

```ts
readonly startedAt: number;
```

##### state

```ts
readonly state: ExecutionState;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### trialRecords

```ts
readonly trialRecords: readonly TrialRecord[];
```

##### trials

```ts
readonly trials: number;
```

##### variants

```ts
readonly variants: readonly VariantOutcome[];
```

***

### ExperimentInput

**`Stable`**

What a person writes. [ExperimentStore.declare](#declare-1) fills in the rest.

#### Properties

##### baseline?

```ts
readonly baseline?: VariantDelta;
```

The configuration every variant starts from, over the runner's own defaults.

##### ceiling

```ts
readonly ceiling: SpendCeiling;
```

Required, and there is no default.

##### datasetId

```ts
readonly datasetId: string;
```

##### datasetVersion

```ts
readonly datasetVersion: number;
```

The membership every variant runs over. Pinned, so a later capture cannot change the run set.

##### declaredAt

```ts
readonly declaredAt: number;
```

##### declaredBy

```ts
readonly declaredBy: PrincipalId;
```

##### experimentId

```ts
readonly experimentId: string;
```

##### failFastAfter?

```ts
readonly failFastAfter?: number;
```

Give up on a variant after this many failed runs in a row from its start.
Defaults to 3. Zero runs every variant to the end.

##### label?

```ts
readonly label?: string;
```

For a human. Never parsed, never unique.

##### scorers

```ts
readonly scorers: readonly string[];
```

Scorer ids, looked up in the runner's own scorer set at start. At least one.

##### specs?

```ts
readonly specs?: Readonly<Record<string, ToolEvalSpec>>;
```

Miss-policy overrides by tool name, under every variant. A variant may override these again.

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### trials?

```ts
readonly trials?: number;
```

Runs per case per variant. Defaults to 1, so the expensive part of the multiplication is opt-in.

##### variants?

```ts
readonly variants?: readonly Variant[];
```

Each one a delta over the baseline. The baseline itself always runs and is not listed here.

***

### ExperimentRunRequest

**`Stable`**

What running an experiment needs: the stores, the declaration, the baseline
configuration and the spend ceiling.

#### Properties

##### base

```ts
readonly base: VariantConfig;
```

The configuration every variant is a delta over: the runner's own defaults.

##### catalog?

```ts
readonly catalog?: VariantCatalog;
```

The code a variant may name by id: adapters, renderers, policies,
estimators, resolvers and per-step settings functions.

##### context

```ts
readonly context: Omit<CommandContext, "causedBy">;
```

Who the trials run as. `causedBy` is set per run by the driver.

##### conversationFor?

```ts
readonly conversationFor?: (trial) => string;
```

Where one trial's eval conversation goes. Defaults to a name built from the trial's coordinates.

###### Parameters

###### trial

[`TrialAddress`](#trialaddress)

###### Returns

`string`

##### datasets

```ts
readonly datasets: DatasetStore;
```

##### declaration

```ts
readonly declaration: ExperimentDeclaration;
```

##### driver

```ts
readonly driver: StorageDriver;
```

##### executions

```ts
readonly executions: ExecutionStore;
```

Where the execution row goes. Written when it starts and again when it stops.

##### experimentRef?

```ts
readonly experimentRef?: string;
```

Injectable so a test can pin it. Defaults to a fresh minted id.

##### notifier?

```ts
readonly notifier?: LogNotifier;
```

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### onTrial?

```ts
readonly onTrial?: (trial) => void;
```

Called as each trial lands, for a host that wants progress.

###### Parameters

###### trial

[`TrialRecord`](#trialrecord)

###### Returns

`void`

##### scorers

```ts
readonly scorers: readonly AnyScorer[];
```

The scorers the host's scoring projection is running.

Every id the declaration names has to be in here, or the experiment is
refused before anything runs. Nothing here scores anything: scoring is a
projection over the log, and this is the check that the ids in a declaration
mean something in this build.

##### scoring?

```ts
readonly scoring?: WaitingProjection;
```

The scoring projection, waited on after every trial when it is given.

Optional, and what it buys is that a results query run the moment this
returns sees every row. Without it the scores arrive when they arrive.

##### secretHashKey

```ts
readonly secretHashKey: SecretHashKey;
```

##### seedFor?

```ts
readonly seedFor?: (trial) => string;
```

Injectable so a test gets predictable seeds. Defaults to a fresh minted id per trial.

###### Parameters

###### trial

[`TrialAddress`](#trialaddress)

###### Returns

`string`

##### signal?

```ts
readonly signal?: AbortSignal;
```

Stops the experiment, and reaches the run in flight as well.

So a trial can be cut part way through, and the run it leaves behind is
billed for and scores as noise. That is the price of an abort that takes
effect while a model call is outstanding, and it is why a trial cut this way
is never counted towards giving up on a variant.

##### sink?

```ts
readonly sink?: TransientSink;
```

##### spend

```ts
readonly spend: object;
```

How the ceiling is read: a metrics store to total, and the projection
filling it.

Point the projection at a reader name of its own rather than at the one
production metrics uses. A reader the runner waits on should be one nothing
else is holding up, and a reader over eval conversations has no business in
the register that gates deletion.

###### beforeTrial?

```ts
readonly beforeTrial?: (question) => 
  | HostSpendAnswer
| Promise<HostSpendAnswer>;
```

Asked before every trial whether the experiment may go on.

Optional. A host passes it when code running inside a trial spends money
whorl cannot see, such as a tool that calls its own model or a scorer that
calls a paid service. The host adds that spend from its own records to the
harness spend it is handed and decides. A `proceed: false` answer stops
the experiment as `ceiling-reached`. A throw or a rejected promise stops
it as `ceiling-unenforceable`, because a ceiling nobody can read cannot be
enforced.

###### Parameters

###### question

[`HostSpendQuestion`](#hostspendquestion)

###### Returns

  \| [`HostSpendAnswer`](#hostspendanswer)
  \| `Promise`\<[`HostSpendAnswer`](#hostspendanswer)\>

###### metrics

```ts
readonly metrics: WaitingProjection;
```

###### totals

```ts
readonly totals: SpendReader;
```

***

### ExperimentStore

**`Stable`**

Where experiment declarations and their executions are kept.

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

[`ExperimentInput`](#experimentinput)

###### Returns

`Promise`\<[`ExperimentDeclaration`](#experimentdeclaration)\>

##### experiment()

```ts
experiment(experimentId, version?): Promise<ExperimentDeclaration | undefined>;
```

One version, or the newest when none is named.

###### Parameters

###### experimentId

`string`

###### version?

`number`

###### Returns

`Promise`\<[`ExperimentDeclaration`](#experimentdeclaration) \| `undefined`\>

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

***

### Fixture

**`Stable`**

One recorded call, and what answered it.

#### Properties

##### arguments

```ts
readonly arguments: ToolArguments;
```

The recorded arguments, parsed once here so the matcher never parses JSON.

##### name

```ts
readonly name: string;
```

##### outcome

```ts
readonly outcome: FixtureOutcome;
```

##### sourceRunId

```ts
readonly sourceRunId: RunId;
```

The run whose stream this was read from — the source run or one of its sub-runs.

##### sourceToolCallId

```ts
readonly sourceToolCallId: ToolCallId;
```

***

### FixtureSet

**`Stable`**

Every fixture one replay may answer from, and where its blobs live.

#### Properties

##### fixtures

```ts
readonly fixtures: readonly Fixture[];
```

##### scope

```ts
readonly scope: ConversationScope;
```

The source conversation, which is where a referenced blob is read from.

##### sourceRunId

```ts
readonly sourceRunId: RunId;
```

The run being replayed. Sub-runs contribute fixtures but are not this.

***

### HostSpendQuestion

**`Stable`**

What the runner tells the host before each trial.

`spend` is the last harness reading, the same total the ceiling is checked
against. It is absent before the first trial, because nothing has been read
yet.

#### Properties

##### declaration

```ts
readonly declaration: ExperimentDeclaration;
```

##### experimentRef

```ts
readonly experimentRef: string;
```

##### spend?

```ts
readonly spend?: ExecutionSpend;
```

##### trial

```ts
readonly trial: TrialAddress;
```

The trial about to run.

***

### RecipeSummary

**`Stable`**

The recipe fields off the run's last `context.assembled`.

The last one rather than every one, because a recipe check asks "was this run
configured the way the experiment declared", and the answer that matters is
the one that was still in force at the end. The restated values —
`systemPrompt`, `tools`, `slots` — are not here, being content. The prompt's
hash is, because it shows a changed prompt without showing the text.

#### Properties

##### assemblyPolicyId

```ts
readonly assemblyPolicyId: string;
```

##### assemblyPolicyVersion

```ts
readonly assemblyPolicyVersion: number;
```

##### budgetEstimatorVersion

```ts
readonly budgetEstimatorVersion: string;
```

##### cacheBreakpoint?

```ts
readonly cacheBreakpoint?: CacheBreakpoint;
```

Where the policy ended the cacheable front of the payload. A request with
the cut in a different place is a different request. Absent when there was
nothing stable to cache.

##### contextIntegrity

```ts
readonly contextIntegrity: ContextIntegrity;
```

##### dataNotice?

```ts
readonly dataNotice?: false;
```

Present only as `false`, on a step whose host turned off the notice that
tells the model how to read slot content and tool results. Two runs that
disagree here did not send the same system region.

##### includeDate

```ts
readonly includeDate: boolean;
```

##### includeInterrupted

```ts
readonly includeInterrupted: boolean;
```

##### memberRendererVersions?

```ts
readonly memberRendererVersions?: readonly string[];
```

`id@version` for every member renderer a slot used — host code that turns
one slot member into the text the model sees.

Absent when the record carried none, which covers both a run where no slot
declares a renderer and a record written before the field existed. This
keeps what the record said rather than reading either as an empty list.

##### model

```ts
readonly model: string;
```

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

Temperature, top-p, the output ceiling, the stop sequences, the effort
level. Every one of them changes the bytes sent, so two runs that disagree
here did not make the same request — and without this a variant that moved
only the temperature looks identically configured to a recipe check.

##### placementPolicy

```ts
readonly placementPolicy: PlacementPolicy;
```

##### proposalHookVersions?

```ts
readonly proposalHookVersions?: readonly ProposalHookVersion[];
```

Which pre-assembly hooks ran, and what they emitted. Absent when the record
named none, which covers both a run that declares no hooks and a record
written before the field existed.

##### providerId

```ts
readonly providerId: string;
```

##### reducerVersion

```ts
readonly reducerVersion: string;
```

##### rendererVersion

```ts
readonly rendererVersion: string;
```

##### resolverVersions

```ts
readonly resolverVersions: readonly string[];
```

##### restatementSteps

```ts
readonly restatementSteps: RestatementSteps;
```

How often each restated field is stated in full on a step where it did not
change. Past the cadence this changes what is in the payload, so it is
configuration and not bookkeeping.

##### rngSeed?

```ts
readonly rngSeed?: string;
```

##### slotBlockPosition?

```ts
readonly slotBlockPosition?: SlotBlockPosition;
```

Where the slot block went: after the transcript, or in front of it. Moving
it moves bytes, so two runs that disagree here did not send the same
request. Absent when the record was written by a policy with no such
setting.

##### slotOrderingVersions

```ts
readonly slotOrderingVersions: readonly string[];
```

##### systemPromptHash?

```ts
readonly systemPromptHash?: `${string}:${string}`;
```

The hash of the prompt's text. Two runs that disagree here had different
prompts, even when a hand-written version was never bumped. Absent when the
run had no system prompt.

##### systemPromptVersion?

```ts
readonly systemPromptVersion?: string;
```

##### toolChoice?

```ts
readonly toolChoice?: ToolChoice;
```

What the last step allowed the model to do with the tools. It changes the
bytes sent, so two runs that disagree here did not make the same request.
Absent when the step set none, and on a record written before the field
existed.

##### toolSchemaVersions

```ts
readonly toolSchemaVersions: readonly string[];
```

***

### RecordedRun

**`Stable`**

A run in the log, with how it ended and its parent run if it has one.

#### Extended by

- [`RunListing`](../whorl-devtools.md#runlisting)

#### Properties

##### outcome

```ts
readonly outcome: RunOutcome;
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-run — a compaction's summarization, a judge. Absent for a conversation's own run.

##### runId

```ts
readonly runId: RunId;
```

***

### ReplayCaseRequest

**`Stable`**

What replaying a case needs: the case, where the new run goes, and the
configuration under test.

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

##### assembly

```ts
readonly assembly: AssemblyConfig;
```

##### blobStatementsOver?

```ts
readonly blobStatementsOver?: number;
```

##### caseId

```ts
readonly caseId: string;
```

##### context

```ts
readonly context: Omit<CommandContext, "causedBy">;
```

Who the replay runs as, and under which trace. `causedBy` is set by the driver.

##### driver

```ts
readonly driver: StorageDriver;
```

##### eval?

```ts
readonly eval?: object;
```

The experiment, variant, or trial this replay belongs to. The case is named by the driver.

###### experimentRef?

```ts
readonly experimentRef?: string;
```

###### trialIndex?

```ts
readonly trialIndex?: number;
```

###### variantId?

```ts
readonly variantId?: string;
```

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

The host's guardrails, which run on every replayed step the way they ran
live, in the same order. They are host code that reads only what it is
handed, so a replay checks the new model text with the same rules, and its
`guardrail.evaluated` events say what this run's checks decided.

##### into

```ts
readonly into: ConversationScope;
```

Where the replayed run goes: a conversation of its own, in the case's tenant.

##### model

```ts
readonly model: string;
```

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

##### notifier?

```ts
readonly notifier?: LogNotifier;
```

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

##### renderer

```ts
readonly renderer: Renderer;
```

##### runId?

```ts
readonly runId?: RunId;
```

##### secretHashKey

```ts
readonly secretHashKey: SecretHashKey;
```

##### signal?

```ts
readonly signal?: AbortSignal;
```

##### sink?

```ts
readonly sink?: TransientSink;
```

##### slots?

```ts
readonly slots?: object;
```

The slots this run declares, and the resolvers their `ref` members need.

Every declaration the case holds members for has to be here and has to be
conversation-scope, or the run gets a prompt short by whatever is missing.

###### declarations

```ts
readonly declarations: readonly SlotDeclaration[];
```

###### resolvers?

```ts
readonly resolvers?: ResolverRegistry;
```

##### specs?

```ts
readonly specs?: ReadonlyMap<string, ToolEvalSpec>;
```

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice per step, the same way
it does on a live turn. A replay of a fixed-shape turn passes the function
the recording ran with, or a different one to test a different shape.

##### store

```ts
readonly store: DatasetStore;
```

##### tools?

```ts
readonly tools?: ToolRegistry;
```

***

### ReplayCaseResult

**`Stable`**

What replaying a case produced: the turn's result, where the new run is, and
the case it came from.

#### Properties

##### case

```ts
readonly case: EvalCase;
```

##### entryNodeId

```ts
readonly entryNodeId: NodeId;
```

The leaf of the copied transcript, and the head the run assembled against.

##### fixtures

```ts
readonly fixtures: FixtureSet;
```

##### replay

```ts
readonly replay: RunAddress;
```

##### result

```ts
readonly result: TurnResult;
```

What the turn did, exactly as a live turn reports it.

##### seededMessages

```ts
readonly seededMessages: number;
```

##### seededSlotMembers

```ts
readonly seededSlotMembers: number;
```

How many slot members were written into the eval conversation before the turn.

***

### ReplayRequest

**`Stable`**

What replaying a recorded run needs: the run, where the new run goes, and the
configuration under test.

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

##### agent?

```ts
readonly agent?: string;
```

The agent the replay runs as. The new conversation is bound to it, and the
run records it. Omit it and the replay names no agent.

##### assembly

```ts
readonly assembly: AssemblyConfig;
```

##### blobStatementsOver?

```ts
readonly blobStatementsOver?: number;
```

##### context

```ts
readonly context: Omit<CommandContext, "causedBy">;
```

Who the replay runs as, and under which trace. `causedBy` is set by the driver.

##### driver

```ts
readonly driver: StorageDriver;
```

##### eval?

```ts
readonly eval?: EvalFields;
```

The experiment, variant, trial, or case this replay belongs to, when it belongs to one.

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

The host's guardrails, which run on every replayed step the way they ran
live, in the same order. They are host code that reads only what it is
handed, so a replay checks the new model text with the same rules, and its
`guardrail.evaluated` events say what this run's checks decided.

##### into

```ts
readonly into: ConversationScope;
```

Where the replayed run goes: a conversation of its own, in the same tenant
as the source.

The caller names it rather than the driver minting one, because whoever
names it is the one who can later mark it deleted. The copied transcript is
someone's content, and a copy nothing can reach is worse than no copy.

##### model

```ts
readonly model: string;
```

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

##### notifier?

```ts
readonly notifier?: LogNotifier;
```

##### now?

```ts
readonly now?: () => number;
```

Injectable so tests get deterministic timestamps. Defaults to `Date.now`.

###### Returns

`number`

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

##### renderer

```ts
readonly renderer: Renderer;
```

##### runId?

```ts
readonly runId?: RunId;
```

##### secretHashKey

```ts
readonly secretHashKey: SecretHashKey;
```

Keys the hash left where a secret is dropped, the same as any conversation needs.

##### signal?

```ts
readonly signal?: AbortSignal;
```

##### sink?

```ts
readonly sink?: TransientSink;
```

##### source

```ts
readonly source: RunAddress;
```

The recorded run, and the conversation whose streams and blobs hold it.

##### specs?

```ts
readonly specs?: ReadonlyMap<string, ToolEvalSpec>;
```

How each tool matches its recorded calls, by tool name.

These win over the spec a tool was registered with, so one replay can match
a tool differently without the host rewriting its registry. A tool with an
entry in neither place gets the strictest settings: every argument must
agree, and a miss fails the step.

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice per step, the same way
it does on a live turn. A replay of a fixed-shape turn passes the function
the recording ran with, or a different one to test a different shape.

##### tools?

```ts
readonly tools?: ToolRegistry;
```

Read for two things, and never for the handlers themselves: the
declarations, when `assembly.tools` is left out, and the eval spec each
tool was registered with.

The registry is not passed on to the loop, and not passed to the shim
either. Under a replay the shim answers every call, so a handler is never
looked up and never runs.

***

### ReplayResult

**`Stable`**

What a replay produced: the turn's result, where the replayed run is, and the
recorded calls it answered from.

#### Properties

##### entryNodeId

```ts
readonly entryNodeId: NodeId;
```

The recorded run's starting head, and the leaf of the copied transcript.

##### fixtures

```ts
readonly fixtures: FixtureSet;
```

Every recorded call this replay could have answered from.

##### replay

```ts
readonly replay: RunAddress;
```

The replayed run, and where to read it. Hand this and [source](#source-2) to `taintOf`.

##### result

```ts
readonly result: TurnResult;
```

What the turn did, exactly as a live turn reports it.

##### seededMessages

```ts
readonly seededMessages: number;
```

How many messages were copied to build the starting transcript.

##### source

```ts
readonly source: RunAddress;
```

***

### RetentionBasis

**`Stable`**

The host's claim that it has a reason to keep this copy.

**Capture refuses without one.** What counts as a valid basis — consent, a
contract term, synthetic derivation — is a legal question this framework does
not answer and should not pretend to. What it can refuse is to hold a copy of
someone's content that nothing claims a reason to hold. Recording the claim
at capture time means whichever answer legal eventually gives is a filter
over rows rather than a rebuild.

Nothing here is validated. A basis is compared against exactly one fact —
whether the content it was copied from has since been erased — and that
comparison reads [survivesSourceErasure](#survivessourceerasure) and nothing else.

#### Properties

##### assertedAt

```ts
readonly assertedAt: number;
```

##### assertedBy

```ts
readonly assertedBy: PrincipalId;
```

##### expiresAt?

```ts
readonly expiresAt?: number;
```

When the claim lapses, if it does. Nothing here acts on it; it is recorded so a sweep can.

##### kind

```ts
readonly kind: string;
```

The host's own vocabulary: `consent`, `contract`, `synthetic`, whatever it
uses. Never enumerated here — a fixed list would be this framework
answering the legal question.

##### reference?

```ts
readonly reference?: string;
```

Whatever the host points at: a consent record, a contract clause, a ticket.

##### statement?

```ts
readonly statement?: string;
```

For a human. Never parsed.

##### survivesSourceErasure

```ts
readonly survivesSourceErasure: boolean;
```

Whether this basis outlives erasure of the content the case was copied
from. Required and with no default: a host that decided and a host that
forgot must not produce the same row.

***

### RunAddress

**`Stable`**

A run and the conversation to read it from. Both halves are needed: a run stream is addressed by conversation.

#### Properties

##### runId

```ts
readonly runId: RunId;
```

##### scope

```ts
readonly scope: ConversationScope;
```

***

### RunSummary

**`Stable`**

One finished run, as everything in this package sees it.

#### Properties

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### deviations

```ts
readonly deviations: number;
```

Everything assembly did that the transcript does not imply, summed over the steps.

##### durationMs?

```ts
readonly durationMs?: number;
```

Absent when `run.started` fell outside the read window.

##### endedAt

```ts
readonly endedAt: number;
```

##### endedBy?

```ts
readonly endedBy?: ToolCallId;
```

From `run.completed`: the tool call whose result ended the run with text
the host wrote, so no model step followed it. Absent when a model's answer
ended the run.

##### failedModelCalls

```ts
readonly failedModelCalls: number;
```

##### failedSteps

```ts
readonly failedSteps: number;
```

##### failureCode?

```ts
readonly failureCode?: string;
```

##### modelCalls

```ts
readonly modelCalls: number;
```

##### outcome

```ts
readonly outcome: "failed" | "completed" | "cancelled";
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

##### pauses

```ts
readonly pauses: number;
```

How many times the run suspended waiting on a client-side call.

##### principal

```ts
readonly principal: PrincipalId;
```

##### recipe?

```ts
readonly recipe?: RecipeSummary;
```

##### runId

```ts
readonly runId: RunId;
```

##### runKind

```ts
readonly runKind: RunKind;
```

##### startedAt?

```ts
readonly startedAt?: number;
```

##### statedStepCount?

```ts
readonly statedStepCount?: number;
```

From `run.completed`, which states it. Absent on a failure or a cancellation.

##### steps

```ts
readonly steps: number;
```

Steps that closed, either way. A step still open when the run ended is in neither count.

##### stopReasons

```ts
readonly stopReasons: readonly StopReason[];
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### toolCalls

```ts
readonly toolCalls: readonly ToolCallSummary[];
```

##### traceId

```ts
readonly traceId: TraceId;
```

##### usage

```ts
readonly usage: SummaryUsage;
```

##### usageReported

```ts
readonly usageReported: boolean;
```

False when no response reported usage, so a zero total is not read as free.

***

### RunTaint

**`Stable`**

Where a replay departed from the run it replayed, step by step.

#### Properties

##### firstTaintedStep?

```ts
readonly firstTaintedStep?: number;
```

Where it first departed, absent when it never did.

A step number, so `0` is a real answer and means the very first step
departed. Read [tainted](#tainted), or compare this against `undefined` — a
plain truthiness check calls the worst case clean.

##### replayRunId

```ts
readonly replayRunId: RunId;
```

##### sourceRunId

```ts
readonly sourceRunId: RunId;
```

##### steps

```ts
readonly steps: readonly StepTaint[];
```

One entry per step the replay started, in order.

##### tainted

```ts
readonly tainted: boolean;
```

Whether the replay departed anywhere. Here so nothing has to test a step number for truth.

##### version

```ts
readonly version: number;
```

Which rules produced this. See TAINT\_VERSION.

***

### SamplingRule

**`Stable`**

Which finished runs to capture as cases: one in every so many successes, and
optionally every failure.

#### Properties

##### captureFailures?

```ts
readonly captureFailures?: boolean;
```

Capture every run that did not complete. Defaults to true: a run that
failed is usually the case somebody wanted, and there are far fewer of them.

##### everyNthSuccess

```ts
readonly everyNthSuccess: number;
```

Capture one in every this many successful runs — the first of each group of
that many, in the order the driver lists them. 1 takes every one; anything
below 1 takes none, which is how "only the failures" is said.

##### includeSubRuns?

```ts
readonly includeSubRuns?: boolean;
```

Include sub-runs. Defaults to false — a compaction is part of its parent's
exchange rather than an exchange of its own, and capturing one would make a
case whose transcript is somebody else's working notes.

***

### ScoreQuery

**`Stable`**

Which score rows to read: by reader, scorer, conversation, run kind or experiment.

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

##### includeSubRuns?

```ts
readonly includeSubRuns?: boolean;
```

Defaults to false, which is the opposite of the metrics query's default and
deliberately so. A sub-run's spend is part of its parent's bill; a
sub-run's score is its own. Counting a compaction's score among a cohort of
conversations would answer a question nobody asked.

##### reader?

```ts
readonly reader?: string;
```

Defaults to every reader in the store.

##### runKind?

```ts
readonly runKind?: RunKind;
```

##### scorerId?

```ts
readonly scorerId?: string;
```

##### variantId?

```ts
readonly variantId?: string;
```

One variant's rows. The baseline's are under its own reserved id, never under none.

***

### Scorer

**`Stable`**

A scorer with no content to read. It gets the summary and nothing else.

#### Properties

##### id

```ts
readonly id: string;
```

Stable, and namespaced by whoever wrote it. Reports pin this with the version.

##### version

```ts
readonly version: number;
```

Moves whenever the same run would come out as a different number. Scores
from two versions stand side by side and are never compared.

#### Methods

##### score()

```ts
score(run): ScoreResult | undefined;
```

Undefined when this scorer has nothing to say about this run. No row is written.

###### Parameters

###### run

[`RunSummary`](#runsummary)

###### Returns

[`ScoreResult`](#scoreresult) \| `undefined`

***

### ScoreRecord

**`Stable`**

One score: which scorer gave it, to which run, its value and whether it passed.

#### Properties

##### caseRef?

```ts
readonly caseRef?: string;
```

From the scored run's own `run.started`, and absent on production traffic,
which is what mode 0 scores. A case is a thing a replay was launched from,
so there is nothing to synthesize one out of here.

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### experimentRef?

```ts
readonly experimentRef?: string;
```

##### id

```ts
readonly id: string;
```

The dedupe key, within a reader.

It is the closing event's id, the scorer, and the scorer's version, because
one run yields one row per scorer rather than one row. The version is in
the key because re-scoring is append: a new version of a scorer writes
beside the old score, never over it.

##### outcome

```ts
readonly outcome: ScoreOutcome;
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-run. A compaction and a judge each score as themselves, so a report can filter.

##### principal

```ts
readonly principal: PrincipalId;
```

##### reader

```ts
readonly reader: string;
```

Which projection wrote this. `scores` unless a rebuild is running beside it.

##### runId

```ts
readonly runId: RunId;
```

##### runKind

```ts
readonly runKind: RunKind;
```

##### scorerId

```ts
readonly scorerId: string;
```

##### scorerVersion

```ts
readonly scorerVersion: number;
```

##### seq

```ts
readonly seq: number;
```

That event's position in the run's stream.

##### sourceConversationId?

```ts
readonly sourceConversationId?: ConversationId;
```

##### sourceEventId

```ts
readonly sourceEventId: EventId;
```

The `run.completed`, `run.failed`, or `run.cancelled` that triggered scoring.

##### sourceRunId?

```ts
readonly sourceRunId?: RunId;
```

The recorded run this one re-ran, and the conversation holding it. Both
absent unless the scored run was a replay.

Here so a row can say what it is a score *of*. Without them a replay's row
says only that it was an eval, and finding out which run it re-ran means
going back to that run's own `run.started`.

##### summaryVersion

```ts
readonly summaryVersion: number;
```

The summary derivation these numbers came out of. See SUMMARY\_VERSION.

##### tenantId

```ts
readonly tenantId: TenantId;
```

##### traceId

```ts
readonly traceId: TraceId;
```

##### trialIndex?

```ts
readonly trialIndex?: number;
```

##### ts

```ts
readonly ts: number;
```

That event's timestamp, not the time the score was computed.

##### variantId?

```ts
readonly variantId?: string;
```

***

### ScoreResult

**`Stable`**

What a scorer says about a run.

#### Properties

##### passed?

```ts
readonly passed?: boolean;
```

Omit unless this scorer makes a pass/fail claim. A number alone makes none.

##### value

```ts
readonly value: number;
```

***

### ScoreSummary

**`Stable`**

One scorer's results over whatever the query selected.

Grouped by scorer **and version**, and never merged across versions.
Comparing scores from two versions of a scorer is a category error, and the
cheapest way to make it impossible is to never produce the merged number.

#### Properties

##### errored

```ts
readonly errored: number;
```

Rows where the scorer itself threw. Not zeros, and not part of the mean.

##### judged

```ts
readonly judged: number;
```

Of the scored rows, how many carried a pass/fail verdict at all.

##### max?

```ts
readonly max?: number;
```

##### mean?

```ts
readonly mean?: number;
```

Over the scored rows. All three are here or none of them is, so a reader
that found one needs no guard for the other two.

##### min?

```ts
readonly min?: number;
```

##### passed

```ts
readonly passed: number;
```

Of the judged rows, how many passed.

##### scored

```ts
readonly scored: number;
```

Rows where the scorer produced a number.

##### scorerId

```ts
readonly scorerId: string;
```

##### scorerVersion

```ts
readonly scorerVersion: number;
```

***

### ScoringProjectionConfig

**`Stable`**

What the scoring reader needs: the driver, the shared hub, the eval store,
and the scorers to run.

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

##### onError?

```ts
readonly onError?: (error, stream?) => void;
```

Called when a stream stops advancing, and when a record below the
checkpoint could not be read. A scorer that throws never arrives here — it
becomes a row saying so.

###### Parameters

###### error

`unknown`

###### stream?

[`StreamId`](log.md#streamid)

###### Returns

`void`

##### reader?

```ts
readonly reader?: string;
```

Defaults to [DEFAULT\_SCORING\_READER](eval/advanced.md#default_scoring_reader). Give a rebuild its own name.

Any change to [ScoringProjectionConfig.scorers](#scorers-4) needs one too — a new
version of a scorer, or simply another scorer in the list. A checkpoint
otherwise says the stream has been read already, and the runs that ended
before the change are never scored under it.

##### scorers?

```ts
readonly scorers?: readonly AnyScorer[];
```

Defaults to [DEFAULT\_SCORERS](#default_scorers). An empty list scores nothing and still checkpoints.

##### store

```ts
readonly store: EvalStore;
```

***

### SkippedCase

**`Stable`**

A case in the pinned membership that no variant could run.

#### Properties

##### caseRef

```ts
readonly caseRef: string;
```

##### code

```ts
readonly code: string;
```

##### message

```ts
readonly message: string;
```

***

### SpendReader

**`Stable`**

What the runner needs from a metrics store: the totals query that already
exists, narrowed to the two fields it passes.

Narrow on purpose. `MemoryMetricsStore`, `SqliteMetricsStore` and
`PostgresMetricsStore` all satisfy this as they stand, and the eval package
takes no dependency on the metrics one to ask a question metrics already
answers. The answer may come back as a promise, because a store over a
network database cannot answer any other way.

#### Methods

##### totals()

```ts
totals(query): 
  | SpendTotals
| Promise<SpendTotals>;
```

###### Parameters

###### query

###### experimentRef?

`string`

###### reader?

`string`

###### Returns

  \| [`SpendTotals`](#spendtotals)
  \| `Promise`\<[`SpendTotals`](#spendtotals)\>

***

### SpendTotals

**`Stable`**

The fields of a metrics total a ceiling is read from.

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

###### amount

```ts
readonly amount: number;
```

###### currency

```ts
readonly currency: string;
```

##### inputTokens

```ts
readonly inputTokens: number;
```

##### outputTokens

```ts
readonly outputTokens: number;
```

##### unmetered?

```ts
readonly unmetered?: number;
```

Optional, so a store written before it existed still fits. Absent means none.

##### unpriced

```ts
readonly unpriced: number;
```

***

### StepTaint

**`Stable`**

Whether one step of a replay departed from the recording, and what departed.

#### Properties

##### causes

```ts
readonly causes: readonly TaintCause[];
```

What departed here. Empty on a step that carries the mark from an earlier one.

##### stepIndex

```ts
readonly stepIndex: number;
```

##### tainted

```ts
readonly tainted: boolean;
```

True at the first step that departed and at every step after it.

***

### SummaryUsage

**`Stable`**

Token counts added up over the run's responses. Zero where nothing was reported.

#### Properties

##### cacheReadTokens

```ts
readonly cacheReadTokens: number;
```

##### cacheWriteTokens

```ts
readonly cacheWriteTokens: number;
```

##### inputTokens

```ts
readonly inputTokens: number;
```

##### outputTokens

```ts
readonly outputTokens: number;
```

***

### SweptCase

**`Stable`**

What the sweep did about one case.

#### Properties

##### caseId

```ts
readonly caseId: string;
```

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### datasetId

```ts
readonly datasetId: string;
```

##### outcome

```ts
readonly outcome: "tombstoned" | "kept";
```

`kept` is a case whose host asserted a basis that outlives erasure of what
it was copied from. It keeps its copies, and it records the date the source
went — which is the only thing separating it from a case that never had an
erased source at all.

***

### ToolCallContent

**`Stable`**

One call to a tool a scorer declared, in the order the run requested them.

#### Properties

##### arguments?

```ts
readonly arguments?: ToolContent;
```

Absent when the request fell outside the read window.

##### isError?

```ts
readonly isError?: boolean;
```

The tool answered "no". Still a completion.

##### name

```ts
readonly name: string;
```

##### outcome

```ts
readonly outcome: "failed" | "completed" | "denied" | "unfinished";
```

The summary's outcomes, plus `unfinished` for a call the run requested and
never closed. A run cancelled mid-call leaves one, and the summary does not
list it. Its arguments are still what the model asked for.

##### result?

```ts
readonly result?: ToolContent;
```

Only a completed call has one.

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

Joins to [RunSummary.toolCalls](#toolcalls), which holds the timing and the failure code.

***

### ToolCallSummary

**`Stable`**

One tool call the run made, stripped of its arguments and its result.

#### Properties

##### durationMs?

```ts
readonly durationMs?: number;
```

##### failureCode?

```ts
readonly failureCode?: string;
```

##### fulfilledBy?

```ts
readonly fulfilledBy?: "system" | "tool" | "client";
```

##### isError?

```ts
readonly isError?: boolean;
```

The tool answered "no". Still a completion.

##### matchTier?

```ts
readonly matchTier?: string;
```

Set when the result was replayed from a recording. Absent on a live call.

##### name?

```ts
readonly name?: string;
```

From `tool.call.requested`. A denial carries no name of its own, so this is
the one join the fold does — and it is why a denied call whose request fell
outside the read window has no name rather than a guessed one.

##### outcome

```ts
readonly outcome: "failed" | "completed" | "denied";
```

`denied` means the framework refused. `failed` means the tool broke.

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### ToolContentMetadata

**`Stable`**

What the record says about a part, whether or not the scorer gets to read it.

#### Properties

##### bytes

```ts
readonly bytes: number;
```

##### hash

```ts
readonly hash: `${string}:${string}`;
```

##### mediaType

```ts
readonly mediaType: string;
```

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

***

### ToolContentPolicy

**`Stable`**

The tools a scorer reads, and the content tags it may read them under.

`revealTags` has no default, because what a scorer may see is the host's call
and a default would make it nobody's. A part is revealed when at least one of
its tags is in the list, the same rule the client stream applies. Untagged
content and a tag this list does not name both come out withheld. Tool
arguments and results carry `tool-io` when the framework writes them.

#### Properties

##### revealTags

```ts
readonly revealTags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

##### tools

```ts
readonly tools: readonly string[];
```

Tool names. A call to any other tool never reaches the scorer.

***

### ToolContentScorer

**`Stable`**

A scorer that reads the arguments and results of the tools it names.

#### Properties

##### id

```ts
readonly id: string;
```

##### toolContent

```ts
readonly toolContent: ToolContentPolicy;
```

##### version

```ts
readonly version: number;
```

Moves whenever the same run would come out as a different number. That
includes a change to [ToolContentScorer.toolContent](#toolcontent), since reading
different content can change the number.

#### Methods

##### score()

```ts
score(run, toolCalls): ScoreResult | undefined;
```

Undefined when this scorer has nothing to say about this run. No row is
written. A throw writes a row carrying the error's type and not its message,
because a message can quote the content, and `JSON.parse` does.

###### Parameters

###### run

[`RunSummary`](#runsummary)

###### toolCalls

readonly [`ToolCallContent`](#toolcallcontent)[]

###### Returns

[`ScoreResult`](#scoreresult) \| `undefined`

***

### TrialAddress

**`Stable`**

One trial's coordinates. Unique within an execution, and what makes a trial re-runnable.

#### Extended by

- [`TrialRecord`](#trialrecord)

#### Properties

##### caseRef

```ts
readonly caseRef: string;
```

##### experimentRef

```ts
readonly experimentRef: string;
```

##### trialIndex

```ts
readonly trialIndex: number;
```

Counts from 0. Already on `run.started`, so a score row carries it too.

##### variantId

```ts
readonly variantId: string;
```

***

### TrialRecord

**`Stable`**

One trial, after it ran.

**Nothing in this build reads `rngSeed`.** No assembly policy samples, no
renderer or adapter takes a seed, and the one provider adapter here sends none
— so two trials with different seeds differ in nothing but the model's own
unseeded sampling. It is recorded because a trial is a sample and a sample
wants a name, and because the day something does read entropy the trials
already have one. It is deliberately not written onto the run's recipe: an
entropy field on a permanent record that no entropy source reads would tell
every future reader these runs were seeded and reproducible, and they are not.

What a recorded trial does buy is re-execution: the coordinates plus the
declaration they were resolved from are enough to run this exact trial again.
That draws a fresh sample under the same declared configuration. It is not
reproduction, and nothing here can offer that while the model is live.

#### Extends

- [`TrialAddress`](#trialaddress)

#### Properties

##### caseRef

```ts
readonly caseRef: string;
```

###### Inherited from

[`TrialAddress`](#trialaddress).[`caseRef`](#caseref-4)

##### conversationId

```ts
readonly conversationId: ConversationId;
```

The eval conversation this trial ran in. One per trial, never shared.

##### endedAt

```ts
readonly endedAt: number;
```

##### experimentRef

```ts
readonly experimentRef: string;
```

###### Inherited from

[`TrialAddress`](#trialaddress).[`experimentRef`](#experimentref-5)

##### failure?

```ts
readonly failure?: object;
```

###### code

```ts
readonly code: string;
```

###### message

```ts
readonly message: string;
```

##### rngSeed

```ts
readonly rngSeed: string;
```

##### runId

```ts
readonly runId: RunId;
```

The run this trial launched.

Named before the run starts, so it is here even when the trial threw and
nothing was ever written under it. That is what lets the meter be pointed at
the stream: a trial that spent money and then threw would otherwise leave
spend nothing ever reads.

##### startedAt

```ts
readonly startedAt: number;
```

##### state

```ts
readonly state: "failed" | "completed" | "suspended";
```

`completed` is the only one fail-fast does not count against the variant.

##### trialIndex

```ts
readonly trialIndex: number;
```

Counts from 0. Already on `run.started`, so a score row carries it too.

###### Inherited from

[`TrialAddress`](#trialaddress).[`trialIndex`](#trialindex-1)

##### variantId

```ts
readonly variantId: string;
```

###### Inherited from

[`TrialAddress`](#trialaddress).[`variantId`](#variantid-3)

***

### Variant

**`Stable`**

One change to test in an experiment, written as a change over the baseline configuration.

#### Properties

##### delta

```ts
readonly delta: VariantDelta;
```

##### label?

```ts
readonly label?: string;
```

For a human. Never parsed.

##### variantId

```ts
readonly variantId: string;
```

Unique within an experiment, and written onto every run this variant produces.

***

### VariantCatalog

**`Stable`**

The code a variant can pick between, by id.

Handed to the runner at start by the host, never stored. A delta naming an id
that is not here is refused before anything runs, because the alternative is
a variant that reads as "policy v3" and ran as whatever the baseline had.

#### Properties

##### adapters?

```ts
readonly adapters?: Readonly<Record<string, ModelAdapter>>;
```

##### estimators?

```ts
readonly estimators?: Readonly<Record<string, Estimator>>;
```

##### policies?

```ts
readonly policies?: Readonly<Record<string, AssemblyPolicy>>;
```

##### renderers?

```ts
readonly renderers?: Readonly<Record<string, Renderer>>;
```

##### resolvers?

```ts
readonly resolvers?: Readonly<Record<string, ResolverRegistry>>;
```

##### stepSettings?

```ts
readonly stepSettings?: Readonly<Record<string, StepSettingsFunction>>;
```

***

### VariantDelta

**`Stable`**

A change over the baseline, in the same terms the recipe records.

Every field left out means "whatever the baseline said". The six `*Id`
fields name something in the runner's catalog rather than carrying it,
because they are code and a stored row holds none.

#### Properties

##### adapterId?

```ts
readonly adapterId?: string;
```

Picks the model adapter, and with it the provider the recipe records.

##### assembly?

```ts
readonly assembly?: AssemblyConfigDelta;
```

##### estimatorId?

```ts
readonly estimatorId?: string;
```

##### model?

```ts
readonly model?: string;
```

##### modelSettings?

```ts
readonly modelSettings?: ModelSettings;
```

Replaced whole, not merged. Half a settings block is not a settings block.

##### policyId?

```ts
readonly policyId?: string;
```

##### rendererId?

```ts
readonly rendererId?: string;
```

##### resolversId?

```ts
readonly resolversId?: string;
```

Picks the whole resolver registry the `ref` slot members are read through.

##### slotDeclarations?

```ts
readonly slotDeclarations?: readonly SlotDeclaration[];
```

Replaced whole. These are what the run declares, not what the case holds.

##### specs?

```ts
readonly specs?: Readonly<Record<string, ToolEvalSpec>>;
```

Miss-policy overrides by tool name. Layered per name over whatever was under them.

##### stepSettingsId?

```ts
readonly stepSettingsId?: string;
```

Picks the function that chooses each step's model, its settings and tool
choice, so two variants can compare two turn shapes.

A function and not a table of steps, because a turn's shape can depend on
what earlier steps did. "Answer with no tools once the search tool has run"
is a rule about the calls so far, and a table keyed by step number cannot
say it. Whatever the function picks is still recorded per step on
`context.assembled`, so the record shows each step's values even though the
declaration only holds a name.

***

### VariantDistribution

**`Stable`**

One variant's results under one scorer.

Grouped by scorer **and version**, and never merged across versions, for the
reason a score summary is not: two versions of a scorer are two different
measurements.

#### Properties

##### cases

```ts
readonly cases: number;
```

Distinct cases with at least one row here.

##### errored

```ts
readonly errored: number;
```

##### judged

```ts
readonly judged: number;
```

Of the scored rows, how many carried a pass/fail verdict at all.

##### max?

```ts
readonly max?: number;
```

##### mean?

```ts
readonly mean?: number;
```

##### min?

```ts
readonly min?: number;
```

##### passed

```ts
readonly passed: number;
```

Of the judged rows, how many passed. Both are here so a pass rate is never read off a mean.

##### perCase

```ts
readonly perCase: readonly CaseDistribution[];
```

##### scored

```ts
readonly scored: number;
```

##### scorerId

```ts
readonly scorerId: string;
```

##### scorerVersion

```ts
readonly scorerVersion: number;
```

##### state

```ts
readonly state: VariantState;
```

From the execution. Anything but `completed` is not a fair thing to put beside another variant.

##### stdDev?

```ts
readonly stdDev?: number;
```

Population standard deviation over every scored row here. Absent below two of them.

##### trials

```ts
readonly trials: number;
```

Rows under this variant and scorer, which is not the same as executions. A
scorer that declined wrote no row, so the number of runs a variant actually
launched is `attemptedExecutions` on the execution.

##### variantId

```ts
readonly variantId: string;
```

***

### VariantOutcome

**`Stable`**

How one variant of an experiment ended, with its planned and finished runs.

#### Properties

##### attemptedExecutions

```ts
readonly attemptedExecutions: number;
```

##### casesTouched

```ts
readonly casesTouched: number;
```

Distinct cases that got at least one execution.

##### completedExecutions

```ts
readonly completedExecutions: number;
```

##### label?

```ts
readonly label?: string;
```

From the declaration. For a human.

##### plannedExecutions

```ts
readonly plannedExecutions: number;
```

Cases times trials, over the cases that survived the pre-pass.

##### reason?

```ts
readonly reason?: object;
```

On `abandoned` and `refused`: the code, and what went wrong.

###### code

```ts
readonly code: string;
```

###### message

```ts
readonly message: string;
```

##### state

```ts
readonly state: VariantState;
```

##### variantId

```ts
readonly variantId: string;
```

***

### WaitingProjection

**`Stable`**

A projection the runner waits on, satisfied by any `Projection`.

`waitFor` is the whole reason this is here: it resolves once the projection
has folded *and checkpointed* the stream through a position, which is what
lets a reading be exact instead of optimistic.

#### Properties

##### reader

```ts
readonly reader: string;
```

#### Methods

##### waitFor()

```ts
waitFor(stream, seq): Promise<void>;
```

###### Parameters

###### stream

[`StreamId`](log.md#streamid)

###### seq

`number`

###### Returns

`Promise`\<`void`\>

## Type Aliases

### AddCaseOutcome

```ts
type AddCaseOutcome = 
  | {
  case: EvalCase;
  ok: true;
  version: number;
}
  | {
  case: EvalCase;
  ok: false;
  reason: "duplicate";
}
  | {
  ok: false;
  reason: "unknown-dataset" | "case-exists" | "wrong-tenant";
};
```

**`Stable`**

What [DatasetStore.addCase](#addcase-1) did.

#### Union Members

##### Type Literal

```ts
{
  case: EvalCase;
  ok: true;
  version: number;
}
```

***

##### Type Literal

```ts
{
  case: EvalCase;
  ok: false;
  reason: "duplicate";
}
```

A case captured from the same run and entry point is already here. Nothing was written.

***

##### Type Literal

```ts
{
  ok: false;
  reason: "unknown-dataset" | "case-exists" | "wrong-tenant";
}
```

***

### AnyScorer

```ts
type AnyScorer = Scorer | ToolContentScorer;
```

**`Stable`**

Anything the fold can run.

***

### CaptureOutcome

```ts
type CaptureOutcome = 
  | {
  case: EvalCase;
  datasetVersion: number;
  ok: true;
  written: boolean;
}
  | {
  code: CaptureRefusal;
  message: string;
  ok: false;
};
```

**`Stable`**

Whether a run was captured as a case, and if not, why.

#### Union Members

##### Type Literal

```ts
{
  case: EvalCase;
  datasetVersion: number;
  ok: true;
  written: boolean;
}
```

###### case

```ts
readonly case: EvalCase;
```

###### datasetVersion

```ts
readonly datasetVersion: number;
```

The dataset's version now. It went up by one exactly when `written` is true.

###### ok

```ts
readonly ok: true;
```

###### written

```ts
readonly written: boolean;
```

False when this exchange had already been captured into this dataset
and the case already there is what came back. A retried capture
converges to one row rather than churning the version.

***

##### Type Literal

```ts
{
  code: CaptureRefusal;
  message: string;
  ok: false;
}
```

***

### CaptureRefusal

```ts
type CaptureRefusal = 
  | "no-retention-basis"
  | "unknown-dataset"
  | "cross-tenant-capture"
  | "nothing-assembled"
  | "entry-not-in-tree"
  | "source-deleted"
  | "case-tombstoned"
  | "missing-blob"
  | "unreadable-slots"
  | "store-refused";
```

**`Stable`**

Why a capture was refused.

Nothing was written in any of these but the last kind of `source-deleted`:
a mark that landed while the capture was reading leaves a case that was
written and then destroyed again, which is two membership changes.

***

### EvalStore

```ts
type EvalStore = ProjectionStore<ScoreRecord>;
```

**`Stable`**

Keyed by record id and reader name, so folding the same event twice leaves one row.

***

### ExecutionState

```ts
type ExecutionState = 
  | "running"
  | "completed"
  | "ceiling-reached"
  | "ceiling-unenforceable"
  | "stopped";
```

**`Stable`**

Where an experiment's run stands.

***

### FixtureOutcome

```ts
type FixtureOutcome = 
  | {
  endTurn?: ContentPart;
  isError: boolean;
  kind: "result";
  result: ContentPart;
  slots?: readonly ToolSlotWrite[];
}
  | {
  failure: Failure;
  kind: "failure";
};
```

**`Stable`**

What came back when the recorded call was made.

The result is the `ContentPart` exactly as the source run wrote it, which
may be text in the event or a reference to a blob. It is turned into a
string only when it answers a call.

#### Union Members

##### Type Literal

```ts
{
  endTurn?: ContentPart;
  isError: boolean;
  kind: "result";
  result: ContentPart;
  slots?: readonly ToolSlotWrite[];
}
```

###### endTurn?

```ts
readonly endTurn?: ContentPart;
```

The answer the recorded result offered to end the turn with, when it offered one.

###### isError

```ts
readonly isError: boolean;
```

The recorded call answered "no". Still a result — the tool ran and replied.

###### kind

```ts
readonly kind: "result";
```

###### result

```ts
readonly result: ContentPart;
```

###### slots?

```ts
readonly slots?: readonly ToolSlotWrite[];
```

The slot writes the recorded result carried, when it carried any.

***

##### Type Literal

```ts
{
  failure: Failure;
  kind: "failure";
}
```

***

### HostSpendAnswer

```ts
type HostSpendAnswer = 
  | {
  proceed: true;
}
  | {
  proceed: false;
  spent: string;
};
```

**`Stable`**

The host's answer: go on, or stop and say what was spent.

`spent` is written into the execution's stop reason as it stands, so it
should read on its own, for example "4.20 USD across model and search calls
against a ceiling of 4". Whorl keeps no number of its own for it.

***

### RunOutcome

```ts
type RunOutcome = "completed" | "failed" | "cancelled" | "unfinished";
```

**`Stable`**

How a recorded run ended.

`unfinished` is a run whose stream has no ending on it: it is still going, or
the process died. Either way it is not a finished exchange, and a case cut
out of one would be cut at a point nothing chose.

***

### ScoreBatch

```ts
type ScoreBatch = ProjectionBatch<ScoreRecord>;
```

**`Stable`**

The score rows one batch of events produced, written together with the reader's new position.

***

### ScoreOutcome

```ts
type ScoreOutcome = 
  | {
  passed?: boolean;
  state: "scored";
  value: number;
}
  | {
  message: string;
  state: "failed";
};
```

**`Stable`**

What the scorer said, or that it could not say anything.

A union rather than an optional number, for the reason a cost figure is one:
an absent score and a zero score are the same thing to an average, and a
scorer that threw silently averaging in as nothing is worse than no average.

#### Union Members

##### Type Literal

```ts
{
  passed?: boolean;
  state: "scored";
  value: number;
}
```

###### passed?

```ts
readonly passed?: boolean;
```

Set only by a scorer that makes a pass/fail claim. A number alone makes none.

###### state

```ts
readonly state: "scored";
```

###### value

```ts
readonly value: number;
```

***

##### Type Literal

```ts
{
  message: string;
  state: "failed";
}
```

###### message

```ts
readonly message: string;
```

Whatever the scorer threw, as text. Host code failing is not the run failing.

###### state

```ts
readonly state: "failed";
```

***

### SpendCeiling

```ts
type SpendCeiling = 
  | {
  amount: number;
  currency: string;
  kind: "money";
}
  | {
  kind: "tokens";
  totalTokens: number;
};
```

**`Stable`**

What an experiment may spend before it stops.

Two units, because both are honest and neither covers the other. Tokens are
always countable — the meter produces them with no price sheet at all. Money
needs a sheet, which is the host's and which this framework ships none of, so
a money ceiling on a runner with no sheet is a ceiling that reads zero
forever and never fires. The runner refuses that rather than running under
it.

It is a soft ceiling either way. Spend is checked between runs, so the
overshoot is at most one run per worker: a run already in flight finishes,
because aborting it would leave a truncated run whose spend is real and whose
score is noise.

It counts harness spend only: the model calls whorl made for the experiment's
runs, as the metrics projection reports them. Host code that runs during an
experiment, such as a slot resolver or a scorer that calls a paid service,
spends where whorl cannot see, and none of that reaches the reading. The
total includes the sub-runs the projection has recorded under each trial.

#### Union Members

##### Type Literal

```ts
{
  amount: number;
  currency: string;
  kind: "money";
}
```

###### amount

```ts
readonly amount: number;
```

###### currency

```ts
readonly currency: string;
```

The host's own currency code. Never converted, only compared.

###### kind

```ts
readonly kind: "money";
```

***

##### Type Literal

```ts
{
  kind: "tokens";
  totalTokens: number;
}
```

***

### TaintCause

```ts
type TaintCause = "fixture" | "message" | "denial";
```

**`Stable`**

What departed at a step.

***

### TombstoneReason

```ts
type TombstoneReason = "source-erased" | "basis-withdrawn" | "host";
```

**`Stable`**

Why a case's copies were destroyed.

Only `source-erased` has a writer in the framework — the sweep that finds the
content a case was copied from erased. The other two are for a host to pass
to `DatasetStore.tombstoneCase` itself, because the framework cannot know
that a basis was withdrawn or that somebody simply wants a case gone.

***

### ToolContent

```ts
type ToolContent = 
  | ToolContentMetadata & object
  | ToolContentMetadata & object
  | ToolContentMetadata & object;
```

**`Stable`**

One tool argument list or result, resolved under a policy.

`withheld` means the policy said no, or the value is a secret that was thrown
away before the event was written. `unavailable` means the policy said yes and
the content could not be read. The blob is `missing` from the conversation, or
it is `unreadable`, meaning storage failed or the bytes are not UTF-8 text.

A scorer has to decide what the last two mean for its claim. It can return
undefined to write no row, or throw to write a row saying it could not score.

***

### VariantConfig

```ts
type VariantConfig = Pick<ReplayCaseRequest, 
  | "renderer"
  | "adapter"
  | "model"
  | "modelSettings"
  | "stepSettings"
  | "assembly"
  | "tools"
  | "policy"
  | "slots"
| "specs">;
```

**`Stable`**

The configuration half of a case replay: what a variant produces, and exactly
what `replayCase` takes.

Taken off `ReplayCaseRequest` rather than restated, so the two cannot drift
and the result spreads straight into a replay with nothing left to remember.
`tools` is in here because the registry is where a tool's own eval spec comes
from: drop it and every tool the variant did not name explicitly falls back
to the strictest miss policy with nothing saying so.

***

### VariantState

```ts
type VariantState = "completed" | "abandoned" | "ceiling-truncated" | "refused" | "not-run";
```

**`Stable`**

How a variant ended.

Only `completed` means every planned execution ran, and only `completed` is a
fair result to put beside another variant's.

## Variables

### contextDeviations

```ts
const contextDeviations: Scorer;
```

**`Stable`**

Steps whose assembly deviated from what the transcript implies. Zero is the healthy answer.

***

### DEFAULT\_SCORERS

```ts
const DEFAULT_SCORERS: readonly Scorer[];
```

**`Stable`**

The four that need no arguments, for a host that wants a starting set.

Sub-runs are in scope like any other run. A compaction that failed is a real
fact, and every row carries `parentRunId` so a report that wants only
top-level runs can leave them out.

***

### runCompleted

```ts
const runCompleted: Scorer;
```

**`Stable`**

The run reached `run.completed`. A cancellation is not a pass.

***

### stepCount

```ts
const stepCount: Scorer;
```

**`Stable`**

How many steps the run took. A measurement, so no verdict.

***

### tokensUsed

```ts
const tokensUsed: Scorer;
```

**`Stable`**

Input plus output tokens over the whole run.

Declines rather than reporting zero when no response carried usage. A
provider that reports nothing is a real answer, and averaging its runs in as
free would understate every cohort it appears in.

***

### toolFailures

```ts
const toolFailures: Scorer;
```

**`Stable`**

How many tool calls failed or were denied, and whether any did.

A tool answering "no" is counted too. `isError` means the tool ran and the
world said no, which is a different fact from the tool breaking — but a run
where the model kept being told no is exactly the run this is here to find.

## Functions

### captureCase()

```ts
function captureCase(request): Promise<CaptureOutcome>;
```

**`Stable`**

Promotes one recorded exchange into a case in `datasetId`.

#### Parameters

##### request

[`CaptureRequest`](#capturerequest)

#### Returns

`Promise`\<[`CaptureOutcome`](#captureoutcome)\>

***

### createScoringProjection()

```ts
function createScoringProjection(config): Projection;
```

**`Stable`**

Creates the scoring reader. It follows each conversation's streams and writes
one score row per scorer for every run that ends.

#### Parameters

##### config

[`ScoringProjectionConfig`](#scoringprojectionconfig)

#### Returns

[`Projection`](log.md#projection)

***

### replayCase()

```ts
function replayCase(request): Promise<ReplayCaseResult>;
```

**`Stable`**

Replays one case and returns the run it produced.

The eval conversation is left behind holding the copied transcript, the
seeded slot state, and everything the replay appended. The case is the
durable copy, so that conversation is derived state: mark it deleted once the
scores are durable, and run the case again when a new starting point is
wanted.

#### Parameters

##### request

[`ReplayCaseRequest`](#replaycaserequest)

#### Returns

`Promise`\<[`ReplayCaseResult`](#replaycaseresult)\>

***

### replayRun()

```ts
function replayRun(request): Promise<ReplayResult>;
```

**`Stable`**

Replays a recorded run and returns the run it produced.

The conversation named by `into` is left behind, holding the copied
transcript and everything the replay appended. Reading it is how scores and
divergence are worked out afterwards, so the caller marks it deleted once
those are durable — not before.

#### Parameters

##### request

[`ReplayRequest`](#replayrequest)

#### Returns

`Promise`\<[`ReplayResult`](#replayresult)\>

***

### runExperiment()

```ts
function runExperiment(request): Promise<ExperimentExecution>;
```

**`Stable`**

Runs one experiment and returns what it did.

Throws only for the four things that make the experiment meaningless before it
starts: a scorer id nothing answers to, a dataset this store does not hold, a
dataset version above the one it has reached, and a dataset with no runnable
case in it. All four are settled before the first row is written, so a throw
from here leaves no execution behind — nothing ran, so there is nothing to
record.

Everything else — a refused variant, an abandoned one, a ceiling reached — is
a state on the returned execution, because those all leave runs on the log
that somebody will want to read. A throw part way through is one of those too:
the row goes in before the error leaves.

#### Parameters

##### request

[`ExperimentRunRequest`](#experimentrunrequest)

#### Returns

`Promise`\<[`ExperimentExecution`](#experimentexecution)\>

***

### selectForCapture()

```ts
function selectForCapture(runs, rule): readonly RecordedRun[];
```

**`Stable`**

Which of these runs the rule says to capture, in the order they were given.

#### Parameters

##### runs

readonly [`RecordedRun`](#recordedrun)[]

##### rule

[`SamplingRule`](#samplingrule)

#### Returns

readonly [`RecordedRun`](#recordedrun)[]

***

### sweepErasedSources()

```ts
function sweepErasedSources(request): Promise<ErasureSweep>;
```

**`Stable`**

Carries every erasure of a source conversation into the cases copied from it.

Safe to run again at any time, and meant to be. It reads what the log says
now rather than a position it saved, so nothing is missed by a sweep that did
not run and nothing is done twice by one that ran already.

**What it costs**: one read of a conversation's own stream per source the
store still holds copies from. That is the same price `findMarkedConversations`
pays and it puts this on an operator's command or a slow timer, not in a
request path. A destroyed source is the cheapest read there is — the stream
is empty — and a source whose cases have all been tombstoned is not read at
all, so the work shrinks as erasure does its job.

A read that fails stops the sweep and throws, rather than being collected the
way capture collects its refusals. Capture is one exchange a caller asked
for, so its answer is an outcome; this is a walk, and a driver that will not
answer is a fault for the operator running it, not a fact about a case. Every
case it got to is already written and writing one again does nothing, so a
re-run is safe — but it starts over rather than carrying on, and a source
that fails the same way every time stops it at the same place. Nothing after
that source is ever reached, which is a fault to fix rather than to retry.

#### Parameters

##### request

[`ErasureSweepRequest`](#erasuresweeprequest)

#### Returns

`Promise`\<[`ErasureSweep`](#erasuresweep)\>

***

### taintOf()

```ts
function taintOf(
   driver, 
   replay, 
   source
): Promise<RunTaint>;
```

**`Stable`**

Compares a replayed run to the run it replayed, step by step.

Both sides are named by the caller rather than read out of the replay's own
provenance, so this also compares two runs that are not a replay and its
source — two variants of the same case, say.

#### Parameters

##### driver

[`StorageDriver`](log.md#storagedriver)

##### replay

[`RunAddress`](#runaddress)

##### source

[`RunAddress`](#runaddress)

#### Returns

`Promise`\<[`RunTaint`](#runtaint)\>
