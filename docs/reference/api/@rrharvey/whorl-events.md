# @rrharvey/whorl-events

The event model: the envelope, the identifiers it carries, content parts, and
content tags.

Nothing here emits or stores events. This package holds the parts that have
to be settled before the first event is written, because events are never
edited afterwards.

## Interfaces

### Actor

Kind plus principal — used for the actor that resolved a suspended call.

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

### DroppedContent

Content thrown away before the event was written. Today the only kind is
`secret`.

The event still records honestly that something credential-shaped was here:
the size and the keyed hash survive as proof. The value never enters the log
at all, so backups, retention windows, and deletion cascades have nothing to
leak.

It gets its own variant instead of an empty `ref` so that no consumer tries
to fetch something that was never going to be there.

#### Extends

- `ContentPartBase`

#### Properties

##### bytes

```ts
readonly bytes: number;
```

Byte length of the content itself as UTF-8. Not of any wrapper it travels in.

###### Inherited from

`ContentPartBase.bytes`

##### hash

```ts
readonly hash: `${string}:${string}`;
```

###### Inherited from

`ContentPartBase.hash`

##### kind

```ts
readonly kind: "dropped";
```

##### mediaType

```ts
readonly mediaType: string;
```

###### Inherited from

`ContentPartBase.mediaType`

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

Empty means restricted — see `CONTENT_TAGS`.

###### Inherited from

`ContentPartBase.tags`

***

### EventTypeInfo

One event type and what it records.

#### Properties

##### durability

```ts
readonly durability: EventDurability;
```

##### entity

```ts
readonly entity: string;
```

The thing the event describes, used to group the list.

##### notWritten?

```ts
readonly notWritten?: true;
```

True for a type Whorl defines for readers but never writes itself. A reader
should still handle it, because a host may write one.

##### stream

```ts
readonly stream: EventStream;
```

##### summary

```ts
readonly summary: string;
```

What the event records, in a phrase.

##### type

```ts
readonly type: string;
```

The type name, such as `run.started`.

***

### InlineContent

Small text carried in the event. Binary is always a `ref`, whatever its size.

#### Extends

- `ContentPartBase`

#### Properties

##### bytes

```ts
readonly bytes: number;
```

Byte length of the content itself as UTF-8. Not of any wrapper it travels in.

###### Inherited from

`ContentPartBase.bytes`

##### data

```ts
readonly data: string;
```

##### hash

```ts
readonly hash: `${string}:${string}`;
```

###### Inherited from

`ContentPartBase.hash`

##### kind

```ts
readonly kind: "inline";
```

##### mediaType

```ts
readonly mediaType: string;
```

###### Inherited from

`ContentPartBase.mediaType`

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

Empty means restricted — see `CONTENT_TAGS`.

###### Inherited from

`ContentPartBase.tags`

***

### ParseFailure

A value that failed to parse, with every problem found.

#### Properties

##### issues

```ts
readonly issues: readonly string[];
```

Every problem found, not just the first. One at a time means another round trip.

##### ok

```ts
readonly ok: false;
```

***

### ParseSuccess

A value that parsed.

#### Type Parameters

##### T

`T`

#### Properties

##### ok

```ts
readonly ok: true;
```

##### value

```ts
readonly value: T;
```

***

### RefContent

Content stored as a blob, named by its uri.

#### Extends

- `ContentPartBase`

#### Properties

##### bytes

```ts
readonly bytes: number;
```

Byte length of the content itself as UTF-8. Not of any wrapper it travels in.

###### Inherited from

`ContentPartBase.bytes`

##### hash

```ts
readonly hash: `${string}:${string}`;
```

###### Inherited from

`ContentPartBase.hash`

##### kind

```ts
readonly kind: "ref";
```

##### mediaType

```ts
readonly mediaType: string;
```

###### Inherited from

`ContentPartBase.mediaType`

##### preview?

```ts
readonly preview?: string;
```

First N characters, for debugging. Never build state from it. It is here so
a log file stays readable while you work.

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

Empty means restricted — see `CONTENT_TAGS`.

###### Inherited from

`ContentPartBase.tags`

##### uri

```ts
readonly uri: string;
```

## Type Aliases

### ContentHash

```ts
type ContentHash = `${string}:${string}`;
```

`<algorithm>:<digest>` — `sha256:9f86d081…`.

The prefix names the algorithm, so it can change without ambiguity and the
two kinds stay apart on sight.

Plain hashes address and verify content. Keyed hashes (`hmac-sha256:…`) are
what audit keeps after the content is deleted. A plain hash of short,
guessable content can be undone by hashing guesses until one matches. Without
a key, audit's proof would turn into that guessing tool the moment the
content went away.

A keyed hash is not anonymity. Equal hashes still mean equal content to anyone
holding two records, and the key protects nothing once it leaks.

***

### ContentPart

```ts
type ContentPart = 
  | InlineContent
  | RefContent
  | DroppedContent;
```

One piece of content on an event: inline bytes, a reference to a stored blob,
or a dropped secret.

***

### ContentTag

```ts
type ContentTag = typeof CONTENT_TAGS[number];
```

The launch vocabulary. It will grow — PII subtypes, compliance categories —
and growing it breaks nothing, because consumers ignore tags they do not
recognize.

***

### ConversationId

```ts
type ConversationId = Branded<"ConversationId">;
```

The conversation an event belongs to. Required on every event, in both scopes.

***

### ConversationScopedEvent

```ts
type ConversationScopedEvent<TType, TPayload> = EnvelopeCommon<TType> & ConversationRefs & Sequenced<TPayload>;
```

A durable event belonging to a conversation, with no run in flight.

#### Type Parameters

##### TType

`TType` *extends* `string` = `string`

##### TPayload

`TPayload` = `unknown`

***

### Durability

```ts
type Durability = "durable" | "transient";
```

`durable` events go through the durable log. They are the only source of
state.

`transient` events — token deltas, partial tool arguments — skip the log and
ride a channel that is allowed to drop them. That is safe because they
repeat themselves. Whatever a transient event says turns up again in a later
durable event, so a consumer that misses one loses nothing.

You could work this out from `type`, but then every subscriber would need
the whole type list just to filter.

***

### DurableEvent

```ts
type DurableEvent<TType, TPayload> = 
  | RunScopedEvent<TType, TPayload>
| ConversationScopedEvent<TType, TPayload>;
```

An event the log keeps, on a run's stream or a conversation's.

#### Type Parameters

##### TType

`TType` *extends* `string` = `string`

##### TPayload

`TPayload` = `unknown`

***

### EventDurability

```ts
type EventDurability = "durable" | "transient";
```

Whether the log keeps the event. A transient event goes only to the clients
watching live, and the durable event after it carries the same content.

***

### EventId

```ts
type EventId = Branded<"EventId">;
```

Unique per event. Minted by [newEventId](#neweventid) as a ULID.

***

### EventStream

```ts
type EventStream = "run" | "conversation" | "either";
```

Which stream an event goes on: its run's, its conversation's, or either.

***

### EventType

```ts
type EventType = typeof EVENT_TYPES[number]["type"];
```

The name of any event type in [EVENT\_TYPES](#event_types).

***

### Initiator

```ts
type Initiator = "model" | "user" | "system";
```

The *kind* of actor. Which one is `principal`.

***

### NodeId

```ts
type NodeId = Branded<"NodeId">;
```

One node in the append-only conversation tree.

The only identifier here that no event carries. It rides inbound commands as
`expectedHeadNodeId`, naming the head the client believed it was writing to.
Every command that moves the head or appends at it carries one, so the
conversation writer can compare it to the real head before applying the
command: a match goes through, a mismatch is rejected and the real head is
sent back. That is how two clients racing to change the same conversation
avoid silently overwriting each other.

***

### ParseResult

```ts
type ParseResult<T> = ParseSuccess<T> | ParseFailure;
```

The result of parsing a value: the value, or the problems found.

#### Type Parameters

##### T

`T`

***

### PrincipalId

```ts
type PrincipalId = Branded<"PrincipalId">;
```

Which actor — a specific user, service account, or API key.

Always a stand-in id the host issued, like `usr_8f3k2`, never a raw identity. The
map from stand-in id to person lives outside the event system. So erasing
someone starts with deleting a row in that map, not editing permanent records.

It does not finish there. Payload content in retained events can identify a
person on its own, so the mapping delete covers the envelope and nothing more.

***

### RunId

```ts
type RunId = Branded<"RunId">;
```

A single agent run. Absent on conversation-scoped events.

***

### RunScopedEvent

```ts
type RunScopedEvent<TType, TPayload> = EnvelopeCommon<TType> & RunRefs & Sequenced<TPayload>;
```

A durable event belonging to a run.

#### Type Parameters

##### TType

`TType` *extends* `string` = `string`

##### TPayload

`TPayload` = `unknown`

***

### StepId

```ts
type StepId = Branded<"StepId">;
```

One assembly, one model exchange, and the tool activity that response demanded.

***

### TenantId

```ts
type TenantId = Branded<"TenantId">;
```

The partition key. Opaque to the framework; the host defines tenancy.

***

### ToolCallId

```ts
type ToolCallId = Branded<"ToolCallId">;
```

One tool call, from request through outcome.

***

### TraceId

```ts
type TraceId = Branded<"TraceId">;
```

Spans a whole request, across runs and sub-runs.

***

### TransientEvent

```ts
type TransientEvent<TType, TPayload> = EnvelopeCommon<TType> & RunRefs & object;
```

A token delta or a partial tool argument.

These never enter the durable log and never take a sequence number. Both
halves matter. The log has no gaps, because nothing droppable ever took a
number. And a writer can recover the next `seq` by reading the durable tail,
because that tail holds every number ever issued.

Ordering is local only. Delta payloads carry their own anchor and index.

#### Type Parameters

##### TType

`TType` *extends* `string` = `string`

##### TPayload

`TPayload` = `unknown`

#### Type Declaration

##### durability

```ts
readonly durability: "transient";
```

##### payload

```ts
readonly payload: TPayload;
```

##### seq?

```ts
readonly seq?: never;
```

***

### WhorlEvent

```ts
type WhorlEvent<TType, TPayload> = 
  | DurableEvent<TType, TPayload>
| TransientEvent<TType, TPayload>;
```

Any event, durable or transient.

#### Type Parameters

##### TType

`TType` *extends* `string` = `string`

##### TPayload

`TPayload` = `unknown`

## Variables

### CONTENT\_TAGS

```ts
const CONTENT_TAGS: readonly ["user-content", "model-output", "internal", "tool-io", "secret"];
```

Content tags — what a piece of content *is*, never who may see it.

Who may see it is a projection's call, and it can change next quarter. The
tag goes into a permanent event, so it must not freeze today's audience list
in place. Hence `internal`, not `hide-from-client`.

The framework applies these at emit. Hosts may make them stricter, never
looser.

**Untagged means restricted.** Every projection treats content with no tags
as sensitive until a tag says otherwise. What absent means has to be settled
now, because events written before the list grows are permanent. If untagged
meant unrestricted, adding a tag later would hand every early event to the
least trusted consumers, and nothing could take it back.

***

### ENVELOPE\_VERSION

```ts
const ENVELOPE_VERSION: 1 = 1;
```

The envelope version this build writes and can read.

Bump it only when the rules for *reading* a record change: a field's meaning
shifts, a required field goes away, or scopes stop being told apart by
`runId`. Adding an optional field never bumps it, because consumers already
ignore fields they do not recognize.

That last case is why the field exists at all. An event's scope is worked out
from whether `runId` is present. Change how that works and every consumer
misreads all of history, with no error to show for it.

***

### EVENT\_TYPES

```ts
const EVENT_TYPES: readonly [{
  durability: "durable";
  entity: "Run";
  stream: "run";
  summary: "A run began, with its kind, its agent, and its parent run if it has one";
  type: "run.started";
}, {
  durability: "durable";
  entity: "Run";
  stream: "run";
  summary: "A run finished with an answer";
  type: "run.completed";
}, {
  durability: "durable";
  entity: "Run";
  stream: "run";
  summary: "A run ended without an answer, with the reason";
  type: "run.failed";
}, {
  durability: "durable";
  entity: "Run";
  notWritten: true;
  stream: "run";
  summary: "A run was cancelled. A cancelled turn is written as `run.failed`";
  type: "run.cancelled";
}, {
  durability: "durable";
  entity: "Run";
  stream: "run";
  summary: "A run stopped to wait for a client-side tool result";
  type: "run.paused";
}, {
  durability: "durable";
  entity: "Run";
  stream: "conversation";
  summary: "A marker on the conversation that one of its runs changed state";
  type: "run.status.changed";
}, {
  durability: "durable";
  entity: "Step";
  stream: "run";
  summary: "One model call and its tool calls began";
  type: "step.started";
}, {
  durability: "durable";
  entity: "Step";
  stream: "run";
  summary: "A step finished";
  type: "step.completed";
}, {
  durability: "durable";
  entity: "Step";
  stream: "run";
  summary: "A step ended without finishing, with the reason";
  type: "step.failed";
}, {
  durability: "durable";
  entity: "Context";
  stream: "run";
  summary: "The prompt a step sent, recorded so it can be rebuilt and checked";
  type: "context.assembled";
}, {
  durability: "durable";
  entity: "Context";
  stream: "run";
  summary: "Old turns were replaced by a summary to fit the context budget";
  type: "context.compacted";
}, {
  durability: "durable";
  entity: "Context state";
  stream: "either";
  summary: "A hook, tool, or the host changed a slot";
  type: "context.state.appended";
}, {
  durability: "durable";
  entity: "Context state";
  stream: "either";
  summary: "A slot change was refused by the slot's rules";
  type: "context.state.denied";
}, {
  durability: "durable";
  entity: "Model";
  stream: "run";
  summary: "A request to the model is about to go out";
  type: "model.request.started";
}, {
  durability: "durable";
  entity: "Model";
  stream: "run";
  summary: "A request failed with a retriable error and is going out again";
  type: "model.request.retried";
}, {
  durability: "durable";
  entity: "Model";
  stream: "run";
  summary: "A request whose process died was closed by recovery";
  type: "model.request.abandoned";
}, {
  durability: "durable";
  entity: "Model";
  stream: "run";
  summary: "The model's full answer, with its usage";
  type: "model.response.completed";
}, {
  durability: "durable";
  entity: "Model";
  stream: "run";
  summary: "A request ended in an error, with any partial usage";
  type: "model.response.failed";
}, {
  durability: "transient";
  entity: "Model";
  stream: "run";
  summary: "A piece of answer text as it streams in";
  type: "model.output.delta";
}, {
  durability: "transient";
  entity: "Model";
  stream: "run";
  summary: "A piece of the model's reasoning as it streams in";
  type: "model.reasoning.delta";
}, {
  durability: "durable";
  entity: "Message";
  stream: "conversation";
  summary: "A user or assistant message joined the conversation tree";
  type: "message.appended";
}, {
  durability: "durable";
  entity: "Tree";
  stream: "conversation";
  summary: "An edit, regenerate, retry, or fork started a new branch";
  type: "branch.created";
}, {
  durability: "durable";
  entity: "Tree";
  stream: "conversation";
  summary: "The head moved to another message without adding one";
  type: "path.moved";
}, {
  durability: "durable";
  entity: "Conversation";
  stream: "conversation";
  summary: "The conversation was bound to one named agent";
  type: "conversation.agent.bound";
}, {
  durability: "durable";
  entity: "Conversation";
  stream: "conversation";
  summary: "The conversation was archived, so listings leave it out";
  type: "conversation.archived";
}, {
  durability: "durable";
  entity: "Conversation";
  stream: "conversation";
  summary: "The conversation was unarchived, so listings show it again";
  type: "conversation.unarchived";
}, {
  durability: "durable";
  entity: "Conversation";
  stream: "conversation";
  summary: "The conversation was marked for deletion";
  type: "conversation.deletion.marked";
}, {
  durability: "durable";
  entity: "Tool";
  stream: "run";
  summary: "The model asked for a tool call";
  type: "tool.call.requested";
}, {
  durability: "durable";
  entity: "Tool";
  stream: "run";
  summary: "A tool call was allowed to run";
  type: "tool.call.authorized";
}, {
  durability: "durable";
  entity: "Tool";
  stream: "run";
  summary: "A tool call was refused before it ran";
  type: "tool.call.denied";
}, {
  durability: "durable";
  entity: "Tool";
  stream: "run";
  summary: "A tool call is about to run, saved first for a tool with outside effects";
  type: "tool.call.started";
}, {
  durability: "durable";
  entity: "Tool";
  stream: "run";
  summary: "A tool call's result";
  type: "tool.call.completed";
}, {
  durability: "durable";
  entity: "Tool";
  stream: "run";
  summary: "A tool call threw or timed out";
  type: "tool.call.failed";
}, {
  durability: "durable";
  entity: "Tool";
  stream: "conversation";
  summary: "A client-side tool call got no result in time";
  type: "tool.call.expired";
}, {
  durability: "transient";
  entity: "Tool";
  stream: "run";
  summary: "A piece of a tool call's arguments as they stream in";
  type: "tool.arguments.delta";
}, {
  durability: "durable";
  entity: "Guardrail";
  stream: "run";
  summary: "A reply check's verdict on a step's text";
  type: "guardrail.evaluated";
}];
```

Every event type, grouped by the thing it describes.

***

### ULID\_LENGTH

```ts
const ULID_LENGTH: number;
```

Every ULID is exactly this long.

## Functions

### conversationId()

```ts
function conversationId(value): ConversationId;
```

Checks a string and returns it as a conversation id.

#### Parameters

##### value

`string`

#### Returns

[`ConversationId`](#conversationid)

***

### decodeEvent()

```ts
function decodeEvent(bytes): ParseResult<WhorlEvent>;
```

Reads bytes back into an event, or reports why it could not.

Never throws. A projection reads through the whole log in order to build up
its state, and one bad record must not crash that process partway through.
So malformed bytes and malformed JSON come back as issues instead of a
thrown error, in the same `{ ok: false, issues }` shape a failed envelope
check uses.

#### Parameters

##### bytes

`Uint8Array`

#### Returns

[`ParseResult`](#parseresult)\<[`WhorlEvent`](#whorlevent)\>

***

### encodeEvent()

```ts
function encodeEvent(event): Uint8Array;
```

Turns an event into the bytes the log stores.

#### Parameters

##### event

[`WhorlEvent`](#whorlevent)

#### Returns

`Uint8Array`

***

### eventId()

```ts
function eventId(value): EventId;
```

Checks a string and returns it as an event id.

#### Parameters

##### value

`string`

#### Returns

[`EventId`](#eventid)

***

### isContentTag()

```ts
function isContentTag(value): value is "user-content" | "model-output" | "internal" | "tool-io" | "secret";
```

Whether a string is one of Whorl's content tags.

#### Parameters

##### value

`string`

#### Returns

value is "user-content" \| "model-output" \| "internal" \| "tool-io" \| "secret"

***

### isEventType()

```ts
function isEventType(type): type is "run.started" | "run.completed" | "run.failed" | "run.cancelled" | "run.paused" | "run.status.changed" | "step.started" | "step.completed" | "step.failed" | "context.assembled" | "context.compacted" | "context.state.appended" | "context.state.denied" | "model.request.started" | "model.request.retried" | "model.request.abandoned" | "model.response.completed" | "model.response.failed" | "model.output.delta" | "model.reasoning.delta" | "message.appended" | "branch.created" | "path.moved" | "conversation.agent.bound" | "conversation.archived" | "conversation.unarchived" | "conversation.deletion.marked" | "tool.call.requested" | "tool.call.authorized" | "tool.call.denied" | "tool.call.started" | "tool.call.completed" | "tool.call.failed" | "tool.call.expired" | "tool.arguments.delta" | "guardrail.evaluated";
```

Whether this build knows the type. A log can hold types a newer build
wrote, so a reader keeps an event of an unknown type and shows it plainly.

#### Parameters

##### type

`string`

#### Returns

type is "run.started" \| "run.completed" \| "run.failed" \| "run.cancelled" \| "run.paused" \| "run.status.changed" \| "step.started" \| "step.completed" \| "step.failed" \| "context.assembled" \| "context.compacted" \| "context.state.appended" \| "context.state.denied" \| "model.request.started" \| "model.request.retried" \| "model.request.abandoned" \| "model.response.completed" \| "model.response.failed" \| "model.output.delta" \| "model.reasoning.delta" \| "message.appended" \| "branch.created" \| "path.moved" \| "conversation.agent.bound" \| "conversation.archived" \| "conversation.unarchived" \| "conversation.deletion.marked" \| "tool.call.requested" \| "tool.call.authorized" \| "tool.call.denied" \| "tool.call.started" \| "tool.call.completed" \| "tool.call.failed" \| "tool.call.expired" \| "tool.arguments.delta" \| "guardrail.evaluated"

***

### isUlid()

```ts
function isUlid(value): boolean;
```

Whether a string is a well-formed ULID: 26 characters of Crockford base 32.

#### Parameters

##### value

`string`

#### Returns

`boolean`

***

### newEventId()

```ts
function newEventId(atMs?): EventId;
```

Mints an event ID.

#### Parameters

##### atMs?

`number`

#### Returns

[`EventId`](#eventid)

***

### newNodeId()

```ts
function newNodeId(atMs?): NodeId;
```

Mints a conversation tree node ID.

A ULID like every other minted id here, so a raw log file still sorts nodes
into the order they were written. The tree's shape comes from `parentNodeId`,
never from comparing two of these.

#### Parameters

##### atMs?

`number`

#### Returns

[`NodeId`](#nodeid)

***

### nodeId()

```ts
function nodeId(value): NodeId;
```

Checks a string and returns it as a message node id.

#### Parameters

##### value

`string`

#### Returns

[`NodeId`](#nodeid)

***

### parseEnvelope()

```ts
function parseEnvelope(value): ParseResult<WhorlEvent>;
```

Checks the envelope. `principal` is checked for shape only. The
no-raw-identity rule lives where events are minted, because refusing to read
an old event that was minted badly helps nobody.

#### Parameters

##### value

`unknown`

#### Returns

[`ParseResult`](#parseresult)\<[`WhorlEvent`](#whorlevent)\>

***

### principalId()

```ts
function principalId(value): PrincipalId;
```

Rejects anything with an `@` in it. That catches the most common way a raw
identity reaches a permanent record: an email address. The check is crude on
purpose. Stand-in ids never contain `@`, so it costs nothing and needs no upkeep.

It catches that one mistake, not the rule. A bare username has no `@` and
passes this check too, but it still isn't a valid stand-in id — a stand-in id
has to be host-issued, like `usr_8f3k2`, not a human-recognizable name.
Passing this check is not evidence that a value is a stand-in id.

#### Parameters

##### value

`string`

#### Returns

[`PrincipalId`](#principalid)

***

### runId()

```ts
function runId(value): RunId;
```

Checks a string and returns it as a run id.

#### Parameters

##### value

`string`

#### Returns

[`RunId`](#runid)

***

### stepId()

```ts
function stepId(value): StepId;
```

Checks a string and returns it as a step id.

#### Parameters

##### value

`string`

#### Returns

[`StepId`](#stepid)

***

### tenantId()

```ts
function tenantId(value): TenantId;
```

Checks a string and returns it as a tenant id.

#### Parameters

##### value

`string`

#### Returns

[`TenantId`](#tenantid)

***

### toolCallId()

```ts
function toolCallId(value): ToolCallId;
```

Checks a string and returns it as a tool call id.

#### Parameters

##### value

`string`

#### Returns

[`ToolCallId`](#toolcallid)

***

### traceId()

```ts
function traceId(value): TraceId;
```

Checks a string and returns it as a trace id.

#### Parameters

##### value

`string`

#### Returns

[`TraceId`](#traceid)

***

### ulid()

```ts
function ulid(atMs?): string;
```

Makes a ULID. Tests pass `atMs` to pin the timestamp; real callers leave it
alone.

#### Parameters

##### atMs?

`number` = `...`

#### Returns

`string`

***

### ulidTimestamp()

```ts
function ulidTimestamp(value): number;
```

Reads back the timestamp a ULID was minted with.

#### Parameters

##### value

`string`

#### Returns

`number`
