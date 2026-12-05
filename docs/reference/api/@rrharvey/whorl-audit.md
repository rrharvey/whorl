# @rrharvey/whorl-audit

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

[`DurableEvent`](whorl-events.md#durableevent)

###### Returns

`boolean`

***

### AuditFilterSpec

The settings `createAuditFilter` builds an [AuditFilter](#auditfilter) from.

#### Properties

##### typePrefixes?

```ts
readonly typePrefixes?: Iterable<string, any, any>;
```

Type prefixes in scope, for a family whose members are not all named yet.

##### types?

```ts
readonly types?: Iterable<string, any, any>;
```

Exact event types in scope.

##### version

```ts
readonly version: number;
```

***

### AuditProjectionConfig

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

Defaults to [DEFAULT\_AUDIT\_FILTER](#default_audit_filter).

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

[`StreamId`](whorl-log.md#streamid)

###### Returns

`void`

##### reader?

```ts
readonly reader?: string;
```

Defaults to [DEFAULT\_AUDIT\_READER](#default_audit_reader). Give a rebuild its own name.

##### store

```ts
readonly store: AuditStore;
```

***

### AuditRecord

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

### AuditRecordOptions

Which reader name and filter to use when turning events into audit records.

#### Properties

##### filter?

```ts
readonly filter?: AuditFilter;
```

Defaults to [DEFAULT\_AUDIT\_FILTER](#default_audit_filter).

##### reader?

```ts
readonly reader?: string;
```

Defaults to [DEFAULT\_AUDIT\_READER](#default_audit_reader).

***

### ConversationDeletionMarkedDetails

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

What a `*.failed` payload carries, everywhere.

`run.failed`, `step.failed`, and `model.response.failed` all use this one
shape. One shape means a
diagnostics reader has one thing to render, and `retriable` is optional
because "we do not know" is a real answer and is not the same as "no".

#### Extends

- [`Failure`](whorl-run.md#failure)

#### Properties

##### code

```ts
readonly code: string;
```

Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`.

###### Inherited from

[`Failure`](whorl-run.md#failure).[`code`](whorl-run.md#code-2)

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

[`Failure`](whorl-run.md#failure).[`message`](whorl-run.md#message-2)

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](whorl-run.md#failure).[`retriable`](whorl-run.md#retriable-1)

***

### ToolCallExpiredDetails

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

What a `*.failed` payload carries, everywhere.

`run.failed`, `step.failed`, and `model.response.failed` all use this one
shape. One shape means a
diagnostics reader has one thing to render, and `retriable` is optional
because "we do not know" is a real answer and is not the same as "no".

#### Extends

- [`Failure`](whorl-run.md#failure)

#### Properties

##### code

```ts
readonly code: string;
```

Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`.

###### Inherited from

[`Failure`](whorl-run.md#failure).[`code`](whorl-run.md#code-2)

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

[`Failure`](whorl-run.md#failure).[`message`](whorl-run.md#message-2)

##### name

```ts
readonly name: string;
```

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](whorl-run.md#failure).[`retriable`](whorl-run.md#retriable-1)

***

### ToolCallRequestedDetails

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

What audit pulled out of the payload, or `undefined` when it has no reader
for this type yet.

The discriminant is the event type itself rather than a separate audit verb.
A second vocabulary for the same facts is a thing to maintain and a thing to
get out of step.

***

### AuditProjection

```ts
type AuditProjection = Projection;
```

The audit reader: it follows the log and writes audit records to a store.

***

### AuditStore

```ts
type AuditStore = ProjectionStore<AuditRecord>;
```

Where audit records go. Keyed by record id and reader name, so folding the
same event twice leaves one record.

## Variables

### APPROVAL\_PREFIX

```ts
const APPROVAL_PREFIX: "approval." = 'approval.';
```

Every approval event starts with this. The rest of the name is not settled yet.

***

### AUDIT\_FILTER\_VERSION

```ts
const AUDIT_FILTER_VERSION: 2 = 2;
```

The version of the filter this build ships. Bump it whenever the default
scope changes.

Version 2 added `conversation.deletion.marked`. Records stamped 1 were
written by a build whose scope did not include it, which is exactly what the
number is for — "why is this missing from audit" stays answerable.

***

### CONFIG\_CHANGED

```ts
const CONFIG_CHANGED: "config.changed" = 'config.changed';
```

The type a configuration change will be written under, once something writes one.

***

### DEFAULT\_AUDIT\_FILTER

```ts
const DEFAULT_AUDIT_FILTER: AuditFilter;
```

The audit filter a host gets when it names none.

***

### DEFAULT\_AUDIT\_READER

```ts
const DEFAULT_AUDIT_READER: "audit" = 'audit';
```

The name a projection saves its checkpoints under when nothing says otherwise.

***

### DEFAULT\_AUDIT\_TYPES

```ts
const DEFAULT_AUDIT_TYPES: readonly string[];
```

The default scope, in one place so a host can read it before deciding to widen it.

## Functions

### contentRef()

```ts
function contentRef(part): AuditContentRef;
```

Strips a `ContentPart` down to proof. Every variant loses its data the same way.

#### Parameters

##### part

[`ContentPart`](whorl-events.md#contentpart)

#### Returns

[`AuditContentRef`](#auditcontentref)

***

### createAuditFilter()

```ts
function createAuditFilter(spec): AuditFilter;
```

Builds a filter from a list of types and prefixes.

#### Parameters

##### spec

[`AuditFilterSpec`](#auditfilterspec)

#### Returns

[`AuditFilter`](#auditfilter)

***

### createAuditProjection()

```ts
function createAuditProjection(config): Projection;
```

Creates the audit reader. It follows each conversation's streams, keeps the
events the filter admits, and writes one record per event to the store.

#### Parameters

##### config

[`AuditProjectionConfig`](#auditprojectionconfig)

#### Returns

[`Projection`](whorl-log.md#projection)

***

### toAuditRecord()

```ts
function toAuditRecord(event, options?): AuditRecord | undefined;
```

Turns one durable event into an audit record, or `undefined` when the filter
leaves it out.

#### Parameters

##### event

[`DurableEvent`](whorl-events.md#durableevent)

##### options?

[`AuditRecordOptions`](#auditrecordoptions) = `{}`

#### Returns

[`AuditRecord`](#auditrecord) \| `undefined`

## References

### AuditStoppedError

Renames and re-exports [ProjectionStoppedError](whorl-log.md#projectionstoppederror)

***

### readerLag

Re-exports [readerLag](whorl-log.md#readerlag-1)

***

### ReaderLag

Re-exports [ReaderLag](whorl-log.md#readerlag)

***

### ReaderLagOptions

Re-exports [ReaderLagOptions](whorl-log.md#readerlagoptions)

***

### UnreadableRecordError

Re-exports [UnreadableRecordError](whorl-log.md#unreadablerecorderror)
