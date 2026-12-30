# @rharvey/whorl/client

The client-stream projection.

Turns a raw durable or transient event into what the least trusted
consumer — a client the framework did not author — may see, or drops it
entirely. No transport, no persistence, no checkpoint: this package decides
what a client may see, not how an event reaches one. See `project.ts` for
the reasoning.

## Interfaces

### ClientEvent

**`Stable`**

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

**`Stable`**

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

##### skill?

```ts
readonly skill?: object;
```

The skill the person called with this message, by name. The message's
text is the skill's arguments. The instructions stay on the server.

###### name

```ts
readonly name: string;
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

**`Stable`**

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

**`Stable`**

Why a model response failed, as a client sees it.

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

[`Failure`](run.md#failure).[`message`](run.md#message-1)

##### parts

```ts
readonly parts: readonly ClientContent[];
```

##### retriable?

```ts
readonly retriable?: boolean;
```

###### Inherited from

[`Failure`](run.md#failure).[`retriable`](run.md#retriable)

##### usage?

```ts
readonly usage?: NormalizedUsage;
```

***

### ClientProjectionOptions

**`Stable`**

Which content tags a client may see.

#### Properties

##### revealTags?

```ts
readonly revealTags?: ReadonlySet<"user-content" | "model-output" | "internal" | "tool-io" | "secret">;
```

Defaults to DEFAULT\_REVEAL\_TAGS.

##### showArguments?

```ts
readonly showArguments?: (toolName) => boolean;
```

Whether the client sees the arguments of calls to the tool with this name.
A yes shows the arguments of that tool's calls and nothing else tagged
`tool-io`, so its results stay hidden. Content tagged `secret` has no
bytes on the log and stays hidden either way. Left out, `revealTags` alone
decides.

###### Parameters

###### toolName

`string`

###### Returns

`boolean`

***

### ClientProviderReasoning

**`Stable`**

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

**`Stable`**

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

**`Stable`**

What a client receives in `run.started`.

#### Properties

##### runKind

```ts
readonly runKind: RunKind;
```

***

### ClientToolCall

**`Stable`**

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

**`Stable`**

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

**`Stable`**

Why a tool call failed, as a client sees it.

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

### ClientToolCallRequestedPayload

**`Stable`**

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

**`Stable`**

What a client receives in `tool.call.started`.

#### Properties

##### name

```ts
readonly name: string;
```

***

### ConversationListItem

**`Stable`**

One conversation in the list `GET /conversations` answers with.

#### Properties

##### agent?

```ts
readonly agent?: string;
```

The agent the conversation belongs to, on a host whose agents have names.

##### archived

```ts
readonly archived: boolean;
```

##### conversationId

```ts
readonly conversationId: string;
```

##### lastActivity

```ts
readonly lastActivity: number;
```

When it last changed, in milliseconds since the epoch.

##### preview?

```ts
readonly preview?: string;
```

The start of the first user message, on one line. Absent when it has no text.

##### startedAt

```ts
readonly startedAt: number;
```

When the conversation started, in milliseconds since the epoch.

***

### ConversationListPage

**`Stable`**

One page of the conversation list, most recently active first.

#### Properties

##### conversations

```ts
readonly conversations: readonly ConversationListItem[];
```

##### nextCursor?

```ts
readonly nextCursor?: string;
```

Send it back as `cursor` for the next page. Absent on the last page. A
page can be short, or empty, and still have one.

***

### MessageFile

**`Stable`**

One entry of a message's `files`: the uri the upload answered with, the
media type, and the name.

#### Properties

##### mediaType

```ts
readonly mediaType: string;
```

##### name?

```ts
readonly name?: string;
```

##### uri

```ts
readonly uri: string;
```

***

### RedactedContent

**`Stable`**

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

### SkillCall

**`Stable`**

A skill call read from typed text: the skill's name, and the rest of the
text as its arguments.

#### Properties

##### skill

```ts
readonly skill: string;
```

##### text

```ts
readonly text: string;
```

What followed the name, trimmed. Empty when nothing did.

***

### SkillListItem

**`Stable`**

One skill a person may call, in the list `GET /conversations/{id}/skills`
answers with. Pass its `name` in a message's `skills` to call it.

#### Properties

##### argumentHint?

```ts
readonly argumentHint?: string;
```

What to type after the name, such as `[issue number]`, to show beside it in a menu.

##### description

```ts
readonly description: string;
```

##### name

```ts
readonly name: string;
```

***

### UploadedFile

**`Stable`**

What `POST /conversations/{id}/blobs` answers with: the uri a message names
the file by, and what the host measured.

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

##### name?

```ts
readonly name?: string;
```

##### uri

```ts
readonly uri: string;
```

***

### VisibleInlineContent

**`Stable`**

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

##### name?

```ts
readonly name?: string;
```

The file name the content arrived with, when it was a file.

##### tags

```ts
readonly tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[];
```

###### Inherited from

`ClientContentBase.tags`

***

### VisibleRefContent

**`Stable`**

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

##### name?

```ts
readonly name?: string;
```

The file name the content arrived with, when it was a file.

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

**`Stable`**

One content part as a client sees it: shown in full, shown as a reference, or redacted.

## Variables

### CLIENT\_PROTOCOL\_HEADER

```ts
const CLIENT_PROTOCOL_HEADER: "Whorl-Protocol" = 'Whorl-Protocol';
```

**`Stable`**

The request and response header that names the protocol version.

***

### CLIENT\_PROTOCOL\_VERSION

```ts
const CLIENT_PROTOCOL_VERSION: 1 = 1;
```

**`Stable`**

The version of the client protocol this code speaks.

## Functions

### parseSkillCall()

```ts
function parseSkillCall(text, skills): SkillCall | undefined;
```

**`Stable`**

Reads `/name arguments` as a call to one of `skills`. The text has to start
with the slash, and the name has to be in the list, so `/etc/hosts is empty`
stays an ordinary message. Returns `undefined` for one.

#### Parameters

##### text

`string`

##### skills

readonly `object`[]

#### Returns

[`SkillCall`](#skillcall) \| `undefined`

***

### toClientEvent()

```ts
function toClientEvent(event, options?): ClientEvent | undefined;
```

**`Stable`**

Turns one raw event into what the client-stream sink may forward, or
`undefined` when the event is not client surface at all.

#### Parameters

##### event

[`WhorlEvent`](events.md#whorlevent)

##### options?

[`ClientProjectionOptions`](#clientprojectionoptions) = `{}`

#### Returns

[`ClientEvent`](#clientevent) \| `undefined`
