# @rharvey/whorl-react

React hooks over the browser client in `@rharvey/whorl/browser`.

`useConversation` opens one conversation on a Whorl HTTP host and keeps the
component current with it: the messages, the text as it streams, and the
tool call that waits for the user. The same value carries the functions
that send a message and answer that call. `useConversationList` loads the
signed-in user's conversations, for the list beside the chat.

## Interfaces

### Conversation

**`Stable`**

What [useConversation](#useconversation) returns: the conversation's current state, and
the functions that act on it. The functions keep the same identity for as
long as the component shows the same conversation, so they are safe in a
dependency list.

#### Extends

- [`ClientState`](whorl/browser.md#clientstate)
- `Omit`\<[`ConversationClient`](whorl/browser.md#conversationclient), `"getState"` \| `"subscribe"` \| `"close"`\>

#### Properties

##### accessDenied

```ts
readonly accessDenied: AccessDeniedError | undefined;
```

Set when the host does not let this user read the conversation, or stopped
letting them while it was open. The stream has stopped for good and
`connectionStatus` is `closed`. A new client tries again.

###### Inherited from

[`ClientState`](whorl/browser.md#clientstate).[`accessDenied`](whorl/browser.md#accessdenied)

##### activeRun

```ts
readonly activeRun: ActiveRun | undefined;
```

###### Inherited from

[`ClientState`](whorl/browser.md#clientstate).[`activeRun`](whorl/browser.md#activerun-1)

##### connectionStatus

```ts
readonly connectionStatus: "live" | "closed" | "connecting" | "reconnecting";
```

###### Inherited from

[`ClientState`](whorl/browser.md#clientstate).[`connectionStatus`](whorl/browser.md#connectionstatus)

##### messages

```ts
readonly messages: readonly ClientMessageNode[];
```

The current path's messages — the primary view most consumers want.

###### Inherited from

[`ClientState`](whorl/browser.md#clientstate).[`messages`](whorl/browser.md#messages)

##### pausedToolCall

```ts
readonly pausedToolCall: PausedToolCall | undefined;
```

The tool call the active run waits on, or `undefined` when it waits on none.

##### pendingToolCalls

```ts
readonly pendingToolCalls: readonly ToolCallProgress[];
```

The active run's tool calls that have no result yet, including one that
waits for the user. They stay through a dropped connection.

###### Inherited from

[`ClientState`](whorl/browser.md#clientstate).[`pendingToolCalls`](whorl/browser.md#pendingtoolcalls)

##### streamingText

```ts
readonly streamingText: string | undefined;
```

The active run's answer, accumulated from deltas, until the durable message supersedes it.

###### Inherited from

[`ClientState`](whorl/browser.md#clientstate).[`streamingText`](whorl/browser.md#streamingtext)

##### tree

```ts
readonly tree: ConversationTree;
```

The full tree, for advanced/branch UI.

###### Inherited from

[`ClientState`](whorl/browser.md#clientstate).[`tree`](whorl/browser.md#tree)

##### unsupportedProtocol

```ts
readonly unsupportedProtocol: 
  | UnsupportedProtocolError
  | undefined;
```

Set when the host refused this client's protocol version. The stream has
stopped for good and `connectionStatus` is `closed`. When its `outdated`
is true, the app is older than every version the host speaks, and the
user needs to update it.

###### Inherited from

[`ClientState`](whorl/browser.md#clientstate).[`unsupportedProtocol`](whorl/browser.md#unsupportedprotocol)

#### Methods

##### answerToolCall()

```ts
answerToolCall(toolCallId, result): Promise<void>;
```

###### Parameters

###### toolCallId

[`ToolCallId`](whorl/events.md#toolcallid)

###### result

###### content

`string`

###### isError?

`boolean`

###### Returns

`Promise`\<`void`\>

###### Inherited from

[`ConversationClient`](whorl/browser.md#conversationclient).[`answerToolCall`](whorl/browser.md#answertoolcall)

##### cancelActiveRun()

```ts
cancelActiveRun(): Promise<CancelResult>;
```

Stops the active run, whether it is working or waiting for the user. A
call it waits on gets an error result, so the next message can follow.

###### Returns

`Promise`\<[`CancelResult`](whorl/browser.md#cancelresult)\>

###### Inherited from

[`ConversationClient`](whorl/browser.md#conversationclient).[`cancelActiveRun`](whorl/browser.md#cancelactiverun)

##### decideToolCall()

```ts
decideToolCall(toolCallId, decision): Promise<void>;
```

Approves or declines the call the active run waits on, when its
`pausedFor` is `approval`. A `reason` on a no reaches the model.

###### Parameters

###### toolCallId

[`ToolCallId`](whorl/events.md#toolcallid)

###### decision

###### approved

`boolean`

###### reason?

`string`

###### Returns

`Promise`\<`void`\>

###### Inherited from

[`ConversationClient`](whorl/browser.md#conversationclient).[`decideToolCall`](whorl/browser.md#decidetoolcall)

##### fetchFile()

```ts
fetchFile(uri): Promise<Blob>;
```

The bytes of a file a message in the conversation names, by the `uri` on
its content part, to show it. Answers through the host, so the caller's
identity headers go with it.

###### Parameters

###### uri

`string`

###### Returns

`Promise`\<`Blob`\>

###### Inherited from

[`ConversationClient`](whorl/browser.md#conversationclient).[`fetchFile`](whorl/browser.md#fetchfile)

##### listSkills()

```ts
listSkills(): Promise<readonly SkillListItem[]>;
```

The skills the user may call in this conversation, to offer in a menu. It
answers before the first message too, and empty when there are none. Pass
a skill's `name` to `sendMessage` in `skills` to call it.

###### Returns

`Promise`\<readonly [`SkillListItem`](whorl/client.md#skilllistitem)[]\>

###### Inherited from

[`ConversationClient`](whorl/browser.md#conversationclient).[`listSkills`](whorl/browser.md#listskills)

##### sendMessage()

```ts
sendMessage(text, options?): Promise<{
  runId: RunId;
}>;
```

Sends the user's text, and any files uploaded with `uploadFile`, and
starts a run. The text may be empty when the message carries a file or
calls a skill.

###### Parameters

###### text

`string`

###### options?

[`SendMessageOptions`](whorl/browser.md#sendmessageoptions)

###### Returns

`Promise`\<\{
  `runId`: [`RunId`](whorl/events.md#runid);
\}\>

###### Inherited from

[`ConversationClient`](whorl/browser.md#conversationclient).[`sendMessage`](whorl/browser.md#sendmessage)

##### uploadFile()

```ts
uploadFile(file): Promise<UploadedFile>;
```

Uploads one file to the conversation, ready to send with a message. Pass
what it answers to `sendMessage` in `files`. A type the host does not
take fails with a `WhorlHttpError` of status 415, and a file over its
size cap with 413.

###### Parameters

###### file

[`FileUpload`](whorl/browser.md#fileupload)

###### Returns

`Promise`\<[`UploadedFile`](whorl/client.md#uploadedfile)\>

###### Inherited from

[`ConversationClient`](whorl/browser.md#conversationclient).[`uploadFile`](whorl/browser.md#uploadfile)

##### viewPath()

```ts
viewPath(node): readonly ClientMessageNode[];
```

A pure local read over the already-held tree — no server round trip.

###### Parameters

###### node

[`NodeId`](whorl/events.md#nodeid)

###### Returns

readonly [`ClientMessageNode`](whorl/client.md#clientmessagenode)[]

###### Inherited from

[`ConversationClient`](whorl/browser.md#conversationclient).[`viewPath`](whorl/browser.md#viewpath)

***

### ConversationList

**`Stable`**

What [useConversationList](#useconversationlist) returns: the rows loaded so far, and the
functions that load more. Both functions keep the same identity while the
options stay the same. Neither rejects. A failure is in `error`.

#### Properties

##### conversations

```ts
readonly conversations: readonly ConversationListItem[];
```

The rows loaded so far, most recently active first. Each conversation appears once.

##### error

```ts
readonly error: Error | undefined;
```

Why the last request failed. Cleared when the next one starts.

##### hasMore

```ts
readonly hasMore: boolean;
```

Whether the host has more rows for `loadMore` to fetch.

##### loading

```ts
readonly loading: boolean;
```

Whether a request is on its way. The rows already loaded stay in place meanwhile.

##### loadMore

```ts
readonly loadMore: () => Promise<void>;
```

Adds the next page to the end. Does nothing while a request is on its way,
or when there are no more rows.

###### Returns

`Promise`\<`void`\>

##### refresh

```ts
readonly refresh: () => Promise<void>;
```

Loads the list again from the top, as many rows as it shows now. New and
changed conversations move up, and deleted ones go.

###### Returns

`Promise`\<`void`\>

***

### PausedToolCall

**`Stable`**

The tool call a paused run waits on, ready to show to the user.

#### Properties

##### arguments

```ts
readonly arguments: ClientContent | undefined;
```

The call's arguments, as JSON text in one content part. The model wrote
them, so show them as text and never as markup. Its `kind` is `redacted`
when the tool sets `showArguments: false`.

##### name

```ts
readonly name: string | undefined;
```

The tool's name. `undefined` until the message that asked for the call arrives.

##### toolCallId

```ts
readonly toolCallId: ToolCallId;
```

##### waitingFor

```ts
readonly waitingFor: "result" | "approval";
```

What the run waits for. Send a `result` with `answerToolCall`, and an
`approval` with `decideToolCall`.

## Type Aliases

### ConversationListOptions

```ts
type ConversationListOptions = Omit<ListConversationsOptions, "cursor" | "signal">;
```

**`Stable`**

Settings for [useConversationList](#useconversationlist): where the host is, and which
conversations to list.

## Functions

### useConversation()

```ts
function useConversation(options): Conversation;
```

**`Stable`**

Opens a conversation and keeps the component current with it.

The connection opens when the component mounts and closes when it unmounts.
A new `baseUrl`, `conversationId` or `agent` closes it and opens the other
conversation. New `headers` do not: every request reads the latest ones, so
an inline object or function is fine.

Call it once per conversation on the page and pass the result down, because
each call opens its own connection.

#### Parameters

##### options

[`ConversationClientOptions`](whorl/browser.md#conversationclientoptions)

#### Returns

[`Conversation`](#conversation)

***

### useConversationList()

```ts
function useConversationList(options): ConversationList;
```

**`Stable`**

Lists the signed-in user's conversations, for a history list beside a chat.

The first page loads when the component mounts. The list does not follow the
server by itself, so call `refresh` when something may have changed, such as
after a message is sent. A new `baseUrl`, `agent`, `archived` or `limit`
starts a new list. New `headers` do not: every request reads the latest ones.

#### Parameters

##### options

[`ConversationListOptions`](#conversationlistoptions)

#### Returns

[`ConversationList`](#conversationlist)
