# @rrharvey/whorl-client

The client-stream projection.

Turns a raw durable or transient event into what the least trusted
consumer — a client the framework did not author — may see, or drops it
entirely. No transport, no persistence, no checkpoint: this package decides
what a client may see, not how an event reaches one. See `project.ts` for
the reasoning.

## Interfaces

### CaughtUpData

The `data` of the `caught-up` frame: the version this connection speaks.

#### Properties

##### protocol

```ts
readonly protocol: number;
```

***

### ClientEvent

A redacted envelope. The full field list a client ever sees.

#### Properties

##### causedBy?

```ts
readonly causedBy?: EventId;
```

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### durability

```ts
readonly durability: Durability;
```

##### id

```ts
readonly id: EventId;
```

##### payload

```ts
readonly payload: unknown;
```

##### runId?

```ts
readonly runId?: RunId;
```

##### seq?

```ts
readonly seq?: number;
```

Durable events only — a transient event never took one.

##### stepId?

```ts
readonly stepId?: StepId;
```

##### toolCallId?

```ts
readonly toolCallId?: ToolCallId;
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

### ClientMessageNode

A message node as a client receives it, with content the client may not see already removed.

#### Properties

##### fromToolCall?

```ts
readonly fromToolCall?: ToolCallId;
```

The call whose result wrote this answer, when no model did. Assistant nodes only.

##### interrupted?

```ts
readonly interrupted?: boolean;
```

##### isError?

```ts
readonly isError?: boolean;
```

##### nodeId

```ts
readonly nodeId: NodeId;
```

##### parentNodeId?

```ts
readonly parentNodeId?: NodeId;
```

##### parts

```ts
readonly parts: readonly ClientContent[];
```

##### reasoning?

```ts
readonly reasoning?: ClientProviderReasoning;
```

##### role

```ts
readonly role: MessageRole;
```

##### toolCallId?

```ts
readonly toolCallId?: ToolCallId;
```

##### toolCalls?

```ts
readonly toolCalls?: readonly ClientToolCall[];
```

***

### ClientModelResponseCompletedPayload

What a client receives in `model.response.completed`.

#### Properties

##### deltaCount

```ts
readonly deltaCount: number;
```

##### firstTokenAt?

```ts
readonly firstTokenAt?: number;
```

##### lastTokenAt?

```ts
readonly lastTokenAt?: number;
```

##### stopReason

```ts
readonly stopReason: StopReason;
```

##### usage

```ts
readonly usage: NormalizedUsage;
```

***

### ClientModelResponseFailedPayload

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

##### deltaCount

```ts
readonly deltaCount: number;
```

##### firstTokenAt?

```ts
readonly firstTokenAt?: number;
```

##### lastTokenAt?

```ts
readonly lastTokenAt?: number;
```

##### message

```ts
readonly message: string;
```

For a human. Never parsed.

###### Inherited from

[`Failure`](whorl-run.md#failure).[`message`](whorl-run.md#message-2)

##### parts

```ts
readonly parts: readonly ClientContent[];
```

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](whorl-run.md#failure).[`retriable`](whorl-run.md#retriable-1)

##### usage?

```ts
readonly usage?: NormalizedUsage;
```

***

### ClientProjectionOptions

Which content tags a client may see.

#### Properties

##### revealTags?

```ts
readonly revealTags?: ReadonlySet<"user-content" | "model-output" | "internal" | "tool-io" | "secret">;
```

Defaults to [DEFAULT\_REVEAL\_TAGS](#default_reveal_tags).

***

### ClientProviderReasoning

The model's reasoning block, as a client receives it.

#### Properties

##### block

```ts
readonly block: ClientContent;
```

##### provider

```ts
readonly provider: string;
```

***

### ClientRunCancelledPayload

What a client receives in `run.cancelled`.

#### Properties

##### deltaCount

```ts
readonly deltaCount: number;
```

##### firstTokenAt?

```ts
readonly firstTokenAt?: number;
```

##### lastTokenAt?

```ts
readonly lastTokenAt?: number;
```

##### parts

```ts
readonly parts: readonly ClientContent[];
```

##### usage?

```ts
readonly usage?: NormalizedUsage;
```

***

### ClientRunStartedPayload

What a client receives in `run.started`.

#### Properties

##### runKind

```ts
readonly runKind: RunKind;
```

***

### ClientToolCall

A tool call on an assistant message, as a client receives it.

#### Properties

##### arguments

```ts
readonly arguments: ClientContent;
```

##### name

```ts
readonly name: string;
```

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

***

### ClientToolCallCompletedPayload

What a client receives in `tool.call.completed`.

#### Properties

##### durationMs

```ts
readonly durationMs: number;
```

##### endTurn?

```ts
readonly endTurn?: ClientContent;
```

The answer the result offered to end the turn with.

##### fulfilledBy

```ts
readonly fulfilledBy: object;
```

###### kind

```ts
readonly kind: "system" | "tool" | "client";
```

##### isError

```ts
readonly isError: boolean;
```

##### name

```ts
readonly name: string;
```

##### result

```ts
readonly result: ClientContent;
```

***

### ClientToolCallFailedPayload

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

##### fulfilledBy?

```ts
readonly fulfilledBy?: object;
```

###### kind

```ts
readonly kind: "system" | "tool" | "client";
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

### ClientToolCallRequestedPayload

What a client receives in `tool.call.requested`.

#### Properties

##### arguments

```ts
readonly arguments: ClientContent;
```

##### candidateIds?

```ts
readonly candidateIds?: readonly string[];
```

##### name

```ts
readonly name: string;
```

***

### ClientToolCallStartedPayload

What a client receives in `tool.call.started`.

#### Properties

##### name

```ts
readonly name: string;
```

***

### RedactedContent

Metadata only. Covers a policy-redacted part and a `secret`-tagged part
dropped at emit alike — the client never gets to tell the two apart, because
from where it sits there is nothing else to tell: no data, no reference,
proof it was there.

#### Extends

- `ClientContentBase`

#### Properties

##### bytes

```ts
readonly bytes: number;
```

###### Inherited from

`ClientContentBase.bytes`

##### hash

```ts
readonly hash: `${string}:${string}`;
```

###### Inherited from

`ClientContentBase.hash`

##### kind

```ts
readonly kind: "redacted";
```

##### mediaType

```ts
readonly mediaType: string;
```

###### Inherited from

`ClientContentBase.mediaType`

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

###### Inherited from

`ClientContentBase.tags`

***

### UnsupportedProtocolBody

The body of a 406: the refusal code and every version the host can speak.

#### Properties

##### error

```ts
readonly error: "unsupported-protocol";
```

##### supported

```ts
readonly supported: readonly number[];
```

***

### VisibleInlineContent

Inline text, revealed.

#### Extends

- `ClientContentBase`

#### Properties

##### bytes

```ts
readonly bytes: number;
```

###### Inherited from

`ClientContentBase.bytes`

##### data

```ts
readonly data: string;
```

##### hash

```ts
readonly hash: `${string}:${string}`;
```

###### Inherited from

`ClientContentBase.hash`

##### kind

```ts
readonly kind: "inline";
```

##### mediaType

```ts
readonly mediaType: string;
```

###### Inherited from

`ClientContentBase.mediaType`

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

###### Inherited from

`ClientContentBase.tags`

***

### VisibleRefContent

A reference, revealed. The client still has to resolve it itself.

#### Extends

- `ClientContentBase`

#### Properties

##### bytes

```ts
readonly bytes: number;
```

###### Inherited from

`ClientContentBase.bytes`

##### hash

```ts
readonly hash: `${string}:${string}`;
```

###### Inherited from

`ClientContentBase.hash`

##### kind

```ts
readonly kind: "ref";
```

##### mediaType

```ts
readonly mediaType: string;
```

###### Inherited from

`ClientContentBase.mediaType`

##### preview?

```ts
readonly preview?: string;
```

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

###### Inherited from

`ClientContentBase.tags`

##### uri

```ts
readonly uri: string;
```

## Type Aliases

### ClientContent

```ts
type ClientContent = 
  | VisibleInlineContent
  | VisibleRefContent
  | RedactedContent;
```

One content part as a client sees it: shown in full, shown as a reference, or redacted.

## Variables

### CLIENT\_PROTOCOL\_HEADER

```ts
const CLIENT_PROTOCOL_HEADER: "Whorl-Protocol" = 'Whorl-Protocol';
```

The request and response header that names the protocol version.

***

### CLIENT\_PROTOCOL\_VERSION

```ts
const CLIENT_PROTOCOL_VERSION: 1 = 1;
```

The version of the client protocol this code speaks.

***

### DEFAULT\_REVEAL\_TAGS

```ts
const DEFAULT_REVEAL_TAGS: ReadonlySet<ContentTag>;
```

What a client sees with no host override: the user's own words and the
model's own output. Everything else — reasoning, system prompts, tool
arguments and results, dropped secrets — is redacted by default. The client
is the least trusted reader of the log, so anything not known to be safe
for it stays hidden unless the host says otherwise.

***

### UNSUPPORTED\_PROTOCOL

```ts
const UNSUPPORTED_PROTOCOL: "unsupported-protocol" = 'unsupported-protocol';
```

The `error` code in the body of a 406 refusal.

## Functions

### parseProtocolVersion()

```ts
function parseProtocolVersion(value): number | undefined;
```

Reads a `Whorl-Protocol` header value. Returns the version, or undefined
for a missing header or anything other than a positive whole number written
in plain digits.

#### Parameters

##### value

`string` \| `null`

#### Returns

`number` \| `undefined`

***

### projectContent()

```ts
function projectContent(part, revealTags?): ClientContent;
```

Redacts one piece of content for the client sink.

A `dropped` part (a secret, thrown away before the event was even written)
is always redacted, whatever `revealTags` says — there is no data behind it
to reveal. Otherwise the part is visible when at least one of its tags is in
`revealTags`. Empty `tags` and unrecognized tags both fail that check, which
is what makes "untagged means restricted" (the taxonomy's rule for storage)
hold here too, with no separate case for it.

#### Parameters

##### part

[`ContentPart`](whorl-events.md#contentpart)

##### revealTags?

`ReadonlySet`\<`"user-content"` \| `"model-output"` \| `"internal"` \| `"tool-io"` \| `"secret"`\> = `DEFAULT_REVEAL_TAGS`

#### Returns

[`ClientContent`](#clientcontent)

***

### projectMessageNode()

```ts
function projectMessageNode(node, revealTags?): ClientMessageNode;
```

Turns a stored message node into what a client may see. Content whose tags
are not in `revealTags` arrives redacted.

#### Parameters

##### node

[`MessageNode`](whorl-conversation.md#messagenode)

##### revealTags?

`ReadonlySet`\<`"user-content"` \| `"model-output"` \| `"internal"` \| `"tool-io"` \| `"secret"`\> = `DEFAULT_REVEAL_TAGS`

#### Returns

[`ClientMessageNode`](#clientmessagenode)

***

### toClientEvent()

```ts
function toClientEvent(event, options?): ClientEvent | undefined;
```

Turns one raw event into what the client-stream sink may forward, or
`undefined` when the event is not client surface at all.

#### Parameters

##### event

[`WhorlEvent`](whorl-events.md#whorlevent)

##### options?

[`ClientProjectionOptions`](#clientprojectionoptions) = `{}`

#### Returns

[`ClientEvent`](#clientevent) \| `undefined`
