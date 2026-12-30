# @rharvey/whorl/events/advanced

The advanced exports that go with `@rharvey/whorl/events`: the parts a provider, a store
driver or a custom tool runner builds on. They may change in any minor release,
so a host that imports them pins its Whorl version.

## Interfaces

### Actor

**`Advanced`**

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

## Type Aliases

### EventStream

```ts
type EventStream = "run" | "conversation" | "either";
```

**`Advanced`**

Which stream an event goes on: its run's, its conversation's, or either.

***

### EventType

```ts
type EventType = typeof EVENT_TYPES[number]["type"];
```

**`Advanced`**

The name of any event type in [EVENT\_TYPES](../events.md#event_types).

## Functions

### decodeEvent()

```ts
function decodeEvent(bytes): ParseResult<WhorlEvent>;
```

**`Advanced`**

Reads bytes back into an event, or reports why it could not. A stored
event whose payload has an older version number comes back in the current
shape, so a caller handles one shape per type.

Never throws. A projection reads through the whole log in order to build up
its state, and one bad record must not crash that process partway through.
So malformed bytes and malformed JSON come back as issues instead of a
thrown error, in the same `{ ok: false, issues }` shape a failed envelope
check uses.

#### Parameters

##### bytes

`Uint8Array`

#### Returns

[`ParseResult`](../events.md#parseresult)\<[`WhorlEvent`](../events.md#whorlevent)\>

***

### encodeEvent()

```ts
function encodeEvent(event): Uint8Array;
```

**`Advanced`**

Turns an event into the bytes the log stores.

#### Parameters

##### event

[`WhorlEvent`](../events.md#whorlevent)

#### Returns

`Uint8Array`

***

### eventId()

```ts
function eventId(value): EventId;
```

**`Advanced`**

Checks a string and returns it as an event id.

#### Parameters

##### value

`string`

#### Returns

[`EventId`](../events.md#eventid)

***

### isEventType()

```ts
function isEventType(type): type is "run.started" | "run.completed" | "run.failed" | "run.cancelled" | "run.paused" | "run.recovered" | "run.status.changed" | "step.started" | "step.completed" | "step.failed" | "context.assembled" | "context.compacted" | "context.state.appended" | "context.state.denied" | "model.request.started" | "model.request.retried" | "model.request.abandoned" | "model.response.completed" | "model.response.failed" | "model.output.delta" | "model.reasoning.delta" | "message.appended" | "branch.created" | "path.moved" | "conversation.agent.bound" | "conversation.archived" | "conversation.unarchived" | "conversation.deletion.marked" | "tool.call.requested" | "tool.call.authorized" | "tool.call.denied" | "tool.call.started" | "tool.call.completed" | "tool.call.failed" | "tool.call.expired" | "tool.arguments.delta" | "tool.progress" | "guardrail.evaluated";
```

**`Advanced`**

Whether this build knows the type. A log can hold types a newer build
wrote, so a reader keeps an event of an unknown type and shows it plainly.

#### Parameters

##### type

`string`

#### Returns

type is "run.started" \| "run.completed" \| "run.failed" \| "run.cancelled" \| "run.paused" \| "run.recovered" \| "run.status.changed" \| "step.started" \| "step.completed" \| "step.failed" \| "context.assembled" \| "context.compacted" \| "context.state.appended" \| "context.state.denied" \| "model.request.started" \| "model.request.retried" \| "model.request.abandoned" \| "model.response.completed" \| "model.response.failed" \| "model.output.delta" \| "model.reasoning.delta" \| "message.appended" \| "branch.created" \| "path.moved" \| "conversation.agent.bound" \| "conversation.archived" \| "conversation.unarchived" \| "conversation.deletion.marked" \| "tool.call.requested" \| "tool.call.authorized" \| "tool.call.denied" \| "tool.call.started" \| "tool.call.completed" \| "tool.call.failed" \| "tool.call.expired" \| "tool.arguments.delta" \| "tool.progress" \| "guardrail.evaluated"
