# @rharvey/whorl/audit

The audit projection: what happened, and on whose authority.

Audit is a reader of the log like any other, not a second place events are
written to. What belongs in the trail is a versioned filter over the fold
(`filter.ts`), so scope can be widened later and re-run over the log — a
choice an emit-time decision can never take back.

It is also the first reader here that saves its place. `projection.ts` folds
a stream, makes its records durable, and only then moves the checkpoint;
`lag.ts` says how far behind a reader is, which is what keeps a dead one from
quietly holding up every deletion behind it.

Diagnostics is a different system with different retention and different
failure behaviour. Audit answers "what did it do"; diagnostics answers "why
is it broken". Collapsing them is a mistake people make often.

## Classes

### MemoryAuditStore

**`Stable`**

An audit store that keeps everything in a Map. For tests and for reading a
short-lived process's trail — it is durable for exactly as long as the
process is.

#### Implements

- [`AuditStore`](#auditstore)

#### Constructors

##### Constructor

```ts
new MemoryAuditStore(): MemoryAuditStore;
```

###### Returns

[`MemoryAuditStore`](#memoryauditstore)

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

[`AuditBatch`](#auditbatch)

###### Returns

`Promise`\<`void`\>

###### Implementation of

`AuditStore.append`

##### get()

```ts
get(reader, id): AuditRecord | undefined;
```

###### Parameters

###### reader

`string`

###### id

`string`

###### Returns

[`AuditRecord`](#auditrecord) \| `undefined`

##### records()

```ts
records(): readonly AuditRecord[];
```

Every record held, oldest first within a stream. Insertion order otherwise.

###### Returns

readonly [`AuditRecord`](#auditrecord)[]

## Interfaces

### AuditActor

**`Stable`**

Who resolved a call that was waiting on someone.

#### Properties

##### kind

```ts
readonly kind: Initiator;
```

##### principal

```ts
readonly principal: PrincipalId;
```

***

### AuditContentRef

**`Stable`**

Proof that a piece of content was what it was, holding none of it.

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

### AuditFilter

**`Stable`**

Decides which events become audit records.

#### Properties

##### version

```ts
readonly version: number;
```

Stamped on every record this filter admits.

Required rather than defaulted, so a caller who widens the scope has to say
which version their records were written under. A widened filter still
stamping the shipped number makes the trail permanently unreadable — every
record would claim a scope it was not written with.

#### Methods

##### includes()

```ts
includes(event): boolean;
```

###### Parameters

###### event

[`DurableEvent`](events.md#durableevent)

###### Returns

`boolean`

***

### AuditProjectionConfig

**`Stable`**

What the audit reader needs: the driver, the shared stream hub, and the store it writes to.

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

##### filter?

```ts
readonly filter?: AuditFilter;
```

Defaults to DEFAULT\_AUDIT\_FILTER.

##### hub

```ts
readonly hub: StreamHub;
```

##### onError?

```ts
readonly onError?: (error, stream?) => void;
```

Called when a stream stops advancing. A failure also rejects whatever
`follow` or `waitFor` promise is outstanding, so this is how a caller hears
about one that arrives after everything has been awaited.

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

Defaults to DEFAULT\_AUDIT\_READER. Give a rebuild its own name.

##### store

```ts
readonly store: AuditStore;
```

***

### AuditRecord

**`Stable`**

One audit record: who did what, and when, for one event the filter kept.

#### Properties

##### auditFilterVersion

```ts
readonly auditFilterVersion: number;
```

The filter version that let this event through. See `filter.ts`.

##### causedBy?

```ts
readonly causedBy?: EventId;
```

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### details?

```ts
readonly details?: AuditDetails;
```

##### fulfilledBy?

```ts
readonly fulfilledBy?: AuditActor;
```

##### id

```ts
readonly id: EventId;
```

The id of the event this came from.

The same id on purpose. A crash between writing a record and moving the
checkpoint makes a restart fold the same events again, so a store keys on
this and overwrites rather than appending a second copy. Key on
[AuditRecord.reader](#reader-1) too — a rebuild under a second reader name is
meant to produce its own records for the same events.

##### initiator

```ts
readonly initiator: Initiator;
```

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-agent run. This is the link that makes "acting on behalf of" readable.

##### principal

```ts
readonly principal: PrincipalId;
```

Always a stand-in id the host issued. The mapping to a person lives outside the log.

##### reader

```ts
readonly reader: string;
```

Which projection wrote this. `audit` unless a rebuild is running beside it.

##### runId?

```ts
readonly runId?: RunId;
```

##### seq

```ts
readonly seq: number;
```

Position in this record's own stream: the run's when `runId` is set, the conversation's when not.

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

##### v

```ts
readonly v: number;
```

The payload version [AuditRecord.details](#details) was read from.

***

### ConversationDeletionMarkedDetails

**`Stable`**

A conversation was deleted.

This record outlives the conversation it names, and after destruction it is
the only thing that does. Who asked is the record's `principal`, so the
payload adds only why. There is no matching "and then it was destroyed"
record: that step destroys the stream such an event would have to live on.

#### Properties

##### kind

```ts
readonly kind: "conversation.deletion.marked";
```

##### reason

```ts
readonly reason: string;
```

`user-request`, `retention`, or `admin` when this build wrote it. Kept as
a plain string because a newer producer may have a reason this build has
never heard of, and dropping it would lose the only thing that tells three
very different deletions apart.

***

### ToolCallAuthorizedDetails

**`Stable`**

What an audit record keeps from `tool.call.authorized`.

#### Properties

##### decidedBy

```ts
readonly decidedBy: "policy" | "human";
```

##### kind

```ts
readonly kind: "tool.call.authorized";
```

***

### ToolCallCompletedDetails

**`Stable`**

What an audit record keeps from `tool.call.completed`.

#### Properties

##### durationMs

```ts
readonly durationMs: number;
```

##### endTurn?

```ts
readonly endTurn?: AuditContentRef;
```

The answer the result offered to end the turn with, when it offered one.

##### fulfilledBy

```ts
readonly fulfilledBy: "system" | "tool" | "client";
```

##### isError

```ts
readonly isError: boolean;
```

The tool answered "no". Still a completion, not a failure.

##### kind

```ts
readonly kind: "tool.call.completed";
```

##### name

```ts
readonly name: string;
```

##### result

```ts
readonly result: AuditContentRef;
```

***

### ToolCallDeniedDetails

**`Stable`**

Why a tool call was denied, as the audit record keeps it.

#### Extends

- [`Failure`](run.md#failure)

#### Properties

##### code

```ts
readonly code: string;
```

Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`.

###### Inherited from

[`Failure`](run.md#failure).[`code`](run.md#code)

##### kind

```ts
readonly kind: "tool.call.denied";
```

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

###### Inherited from

[`Failure`](run.md#failure).[`message`](run.md#message-1)

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](run.md#failure).[`retriable`](run.md#retriable)

***

### ToolCallExpiredDetails

**`Stable`**

What an audit record keeps from `tool.call.expired`.

#### Properties

##### kind

```ts
readonly kind: "tool.call.expired";
```

##### name

```ts
readonly name: string;
```

##### runId

```ts
readonly runId: RunId;
```

The run that started it. A suspension can outlive its run, so this is not on the envelope.

##### timeoutMs

```ts
readonly timeoutMs: number;
```

##### waitedMs

```ts
readonly waitedMs: number;
```

***

### ToolCallFailedDetails

**`Stable`**

Why a tool call failed, as the audit record keeps it.

#### Extends

- [`Failure`](run.md#failure)

#### Properties

##### code

```ts
readonly code: string;
```

Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`.

###### Inherited from

[`Failure`](run.md#failure).[`code`](run.md#code)

##### durationMs

```ts
readonly durationMs: number;
```

##### kind

```ts
readonly kind: "tool.call.failed";
```

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

###### Inherited from

[`Failure`](run.md#failure).[`message`](run.md#message-1)

##### name

```ts
readonly name: string;
```

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](run.md#failure).[`retriable`](run.md#retriable)

***

### ToolCallRequestedDetails

**`Stable`**

What an audit record keeps from `tool.call.requested`.

#### Properties

##### arguments

```ts
readonly arguments: AuditContentRef;
```

##### candidateIds?

```ts
readonly candidateIds?: readonly string[];
```

##### kind

```ts
readonly kind: "tool.call.requested";
```

##### name

```ts
readonly name: string;
```

***

### ToolCallStartedDetails

**`Stable`**

What an audit record keeps from `tool.call.started`.

#### Properties

##### effectful

```ts
readonly effectful: boolean;
```

True on a tool that changes something outside the conversation.

##### honorsIdempotencyKey

```ts
readonly honorsIdempotencyKey: boolean;
```

##### idempotencyKey

```ts
readonly idempotencyKey: string;
```

##### kind

```ts
readonly kind: "tool.call.started";
```

##### name

```ts
readonly name: string;
```

## Type Aliases

### AuditBatch

```ts
type AuditBatch = ProjectionBatch<AuditRecord>;
```

**`Stable`**

The audit records one batch of events produced, written to the store together
with the reader's new position.

***

### AuditDetails

```ts
type AuditDetails = 
  | ToolCallRequestedDetails
  | ToolCallAuthorizedDetails
  | ToolCallDeniedDetails
  | ToolCallStartedDetails
  | ToolCallCompletedDetails
  | ToolCallFailedDetails
  | ToolCallExpiredDetails
  | ConversationDeletionMarkedDetails;
```

**`Stable`**

What audit pulled out of the payload, or `undefined` when it has no reader
for this type yet.

The discriminant is the event type itself rather than a separate audit verb.
A second vocabulary for the same facts is a thing to maintain and a thing to
get out of step.

***

### AuditStore

```ts
type AuditStore = ProjectionStore<AuditRecord>;
```

**`Stable`**

Where audit records go. Keyed by record id and reader name, so folding the
same event twice leaves one record.

## Variables

### AUDIT\_FILTER\_VERSION

```ts
const AUDIT_FILTER_VERSION: 2 = 2;
```

**`Stable`**

The version of the filter this build ships. Bump it whenever the default
scope changes.

Version 2 added `conversation.deletion.marked`. Records stamped 1 were
written by a build whose scope did not include it, which is exactly what the
number is for — "why is this missing from audit" stays answerable.

## Functions

### createAuditProjection()

```ts
function createAuditProjection(config): Projection;
```

**`Stable`**

Creates the audit reader. It follows each conversation's streams, keeps the
events the filter admits, and writes one record per event to the store.

#### Parameters

##### config

[`AuditProjectionConfig`](#auditprojectionconfig)

#### Returns

[`Projection`](log.md#projection)

## References

### AuditStoppedError

Renames and re-exports [ProjectionStoppedError](log.md#projectionstoppederror)

***

### readerLag

Re-exports [readerLag](log.md#readerlag-1)

***

### ReaderLag

Re-exports [ReaderLag](log.md#readerlag)

***

### ReaderLagOptions

Re-exports [ReaderLagOptions](log.md#readerlagoptions)
