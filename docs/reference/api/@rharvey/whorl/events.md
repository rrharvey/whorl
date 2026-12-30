# @rharvey/whorl/events

The event model: the envelope, the identifiers it carries, content parts, and
content tags.

Nothing here emits or stores events. This package holds the parts that have
to be settled before the first event is written, because events are never
edited afterwards.

## Interfaces

### DroppedContent

**`Stable`**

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

### InlineContent

**`Stable`**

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

##### name?

```ts
readonly name?: string;
```

The file name the content arrived with. Absent on content that was never a file.

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

Empty means restricted — see `CONTENT_TAGS`.

###### Inherited from

`ContentPartBase.tags`

***

### ParseFailure

**`Stable`**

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

**`Stable`**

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

**`Stable`**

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

##### name?

```ts
readonly name?: string;
```

The file name the content arrived with. Absent on content that was never a file.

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

**`Stable`**

`<algorithm>:<digest>` — `sha256:9f86d081…`.

The prefix names the algorithm, so it can change without ambiguity and the
two kinds stay apart on sight.

Plain hashes address and verify content. Keyed hashes (`hmac-sha256:…`)
stand in for content tagged `secret`, whose value is dropped before the event
is written. A plain hash of short, guessable content can be undone by hashing
guesses until one matches. A keyed hash cannot be, without the key.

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

**`Stable`**

One piece of content on an event: inline bytes, a reference to a stored blob,
or a dropped secret.

***

### ConversationId

```ts
type ConversationId = Branded<"ConversationId">;
```

**`Stable`**

The conversation an event belongs to. Required on every event, in both scopes.

***

### ConversationScopedEvent

```ts
type ConversationScopedEvent<TType, TPayload> = EnvelopeCommon<TType> & ConversationRefs & Sequenced<TPayload>;
```

**`Stable`**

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

**`Stable`**

`durable` events go through the durable log. They are the only source of
state.

`transient` events skip the log and ride a channel that is allowed to drop
them. That is safe for one of two reasons. A token delta or a partial tool
argument turns up again in a later durable event. A tool's progress is
advisory: nothing repeats it, and nothing depends on it.

You could work this out from `type`, but then every subscriber would need
the whole type list just to filter.

***

### DurableEvent

```ts
type DurableEvent<TType, TPayload> = 
  | RunScopedEvent<TType, TPayload>
| ConversationScopedEvent<TType, TPayload>;
```

**`Stable`**

An event the log keeps, on a run's stream or a conversation's.

#### Type Parameters

##### TType

`TType` *extends* `string` = `string`

##### TPayload

`TPayload` = `unknown`

***

### EventId

```ts
type EventId = Branded<"EventId">;
```

**`Stable`**

Unique per event. Minted by newEventId as a ULID.

***

### Initiator

```ts
type Initiator = "model" | "user" | "system";
```

**`Stable`**

The *kind* of actor. Which one is `principal`.

***

### JsonValue

```ts
type JsonValue = 
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | {
[key: string]: JsonValue;
};
```

**`Stable`**

Any value JSON can hold.

***

### NodeId

```ts
type NodeId = Branded<"NodeId">;
```

**`Stable`**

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

**`Stable`**

The result of parsing a value: the value, or the problems found.

#### Type Parameters

##### T

`T`

***

### PrincipalId

```ts
type PrincipalId = Branded<"PrincipalId">;
```

**`Stable`**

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

**`Stable`**

A single agent run. Absent on conversation-scoped events.

***

### RunScopedEvent

```ts
type RunScopedEvent<TType, TPayload> = EnvelopeCommon<TType> & RunRefs & Sequenced<TPayload>;
```

**`Stable`**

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

**`Stable`**

One assembly, one model exchange, and the tool activity that response demanded.

***

### TenantId

```ts
type TenantId = Branded<"TenantId">;
```

**`Stable`**

The partition key. Opaque to the framework; the host defines tenancy.

***

### ToolCallId

```ts
type ToolCallId = Branded<"ToolCallId">;
```

**`Stable`**

One tool call, from request through outcome.

***

### TraceId

```ts
type TraceId = Branded<"TraceId">;
```

**`Stable`**

Spans a whole request, across runs and sub-runs.

***

### TransientEvent

```ts
type TransientEvent<TType, TPayload> = EnvelopeCommon<TType> & RunRefs & object;
```

**`Stable`**

A token delta, a partial tool argument, or a tool's progress.

These never enter the durable log and never take a sequence number. Both
halves matter. The log has no gaps, because nothing droppable ever took a
number. And a writer can recover the next `seq` by reading the durable tail,
because that tail holds every number ever issued.

Ordering is local only. A delta's payload carries its own anchor and index,
and a progress payload counts within its tool call.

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

**`Stable`**

Any event, durable or transient.

#### Type Parameters

##### TType

`TType` *extends* `string` = `string`

##### TPayload

`TPayload` = `unknown`

## Variables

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
  summary: "A run stopped to wait for a client-side tool's result or a person's approval";
  type: "run.paused";
}, {
  durability: "durable";
  entity: "Run";
  stream: "run";
  summary: "A later process found the run left open by a crash, and ended it or carried it on";
  type: "run.recovered";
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
  durability: "transient";
  entity: "Tool";
  stream: "run";
  summary: "What a tool says about a call that is still running";
  type: "tool.progress";
}, {
  durability: "durable";
  entity: "Guardrail";
  stream: "run";
  summary: "A reply check's verdict on a step's text";
  type: "guardrail.evaluated";
}];
```

**`Stable`**

Every event type, grouped by the thing it describes.

## Functions

### conversationId()

```ts
function conversationId(value): ConversationId;
```

**`Stable`**

Checks a string and returns it as a conversation id.

#### Parameters

##### value

`string`

#### Returns

[`ConversationId`](#conversationid)

***

### nodeId()

```ts
function nodeId(value): NodeId;
```

**`Stable`**

Checks a string and returns it as a message node id.

#### Parameters

##### value

`string`

#### Returns

[`NodeId`](#nodeid)

***

### principalId()

```ts
function principalId(value): PrincipalId;
```

**`Stable`**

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

**`Stable`**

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

**`Stable`**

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

**`Stable`**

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

**`Stable`**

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

**`Stable`**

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

**`Stable`**

Makes a ULID. Tests pass `atMs` to pin the timestamp; real callers leave it
alone.

#### Parameters

##### atMs?

`number` = `...`

#### Returns

`string`
