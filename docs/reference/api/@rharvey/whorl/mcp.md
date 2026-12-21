# @rharvey/whorl/mcp

MCP: an MCP server's tools as handlers for an agent's `tools`.

`listMcpTools` reads a server's tools once, as JSON a host can save.
`mcpTools` builds handlers from that list, so every run, rebuild and replay
offers the same tools. `compareMcpTools` tells a host when the live server
no longer matches the saved list.

## Interfaces

### McpCallResult

**`Stable`**

What a `tools/call` request answers with.

#### Properties

##### content?

```ts
readonly content?: readonly McpContentBlock[];
```

##### isError?

```ts
readonly isError?: boolean;
```

##### resultType?

```ts
readonly resultType?: string;
```

`input_required` when the server asks for input before it will finish.

##### structuredContent?

```ts
readonly structuredContent?: unknown;
```

***

### McpClient

**`Stable`**

The two calls Whorl makes on an MCP client. The `Client` from
`@modelcontextprotocol/client` fits it, and so does a test double.

#### Methods

##### callTool()

```ts
callTool(params, options?): Promise<McpCallResult>;
```

###### Parameters

###### params

###### arguments?

`Record`\<`string`, `unknown`\>

###### name

`string`

###### options?

###### signal?

`AbortSignal`

###### timeout?

`number`

###### Returns

`Promise`\<[`McpCallResult`](#mcpcallresult)\>

##### listTools()

```ts
listTools(params?, options?): Promise<{
  nextCursor?: string;
  tools: readonly McpToolInfo[];
}>;
```

###### Parameters

###### params?

###### cursor?

`string`

###### options?

###### signal?

`AbortSignal`

###### Returns

`Promise`\<\{
  `nextCursor?`: `string`;
  `tools`: readonly [`McpToolInfo`](#mcptoolinfo)[];
\}\>

***

### McpContentBlock

**`Stable`**

One piece of what an MCP tool returned. `text` is set on a text block, and
the other fields name what a non-text block held.

#### Properties

##### data?

```ts
readonly data?: string;
```

An image or audio block's bytes, in base64.

##### mimeType?

```ts
readonly mimeType?: string;
```

##### name?

```ts
readonly name?: string;
```

##### resource?

```ts
readonly resource?: object;
```

An embedded resource: its address, type, and its text or base64 bytes.

###### blob?

```ts
readonly blob?: string;
```

###### mimeType?

```ts
readonly mimeType?: string;
```

###### text?

```ts
readonly text?: string;
```

###### uri?

```ts
readonly uri?: string;
```

##### text?

```ts
readonly text?: string;
```

##### type

```ts
readonly type: string;
```

##### uri?

```ts
readonly uri?: string;
```

***

### McpToolDrift

**`Stable`**

How a live server's tools differ from a saved list, one entry per tool.

#### Properties

##### change

```ts
readonly change: "added" | "removed" | "changed";
```

`added` is on the server only, `removed` in the list only, `changed` differs in description or schema.

##### name

```ts
readonly name: string;
```

The tool's name on its server.

***

### McpToolInfo

**`Stable`**

What a server says about one of its tools, as `tools/list` returns it.

Only the fields Whorl reads are named. A saved list keeps whatever else the
server sent.

#### Properties

##### annotations?

```ts
readonly annotations?: object;
```

The server's own hints about the tool. Whorl reads `readOnlyHint` only when told to.

###### readOnlyHint?

```ts
readonly readOnlyHint?: boolean;
```

##### description?

```ts
readonly description?: string;
```

##### inputSchema

```ts
readonly inputSchema: Readonly<Record<string, unknown>>;
```

JSON Schema for the tool's arguments.

##### name

```ts
readonly name: string;
```

The tool's name on its server, without the server's name in front.

***

### McpToolList

**`Stable`**

A server's tools as [listMcpTools](#listmcptools) returns them. It is plain JSON, so
a host can save it to a file and build the same tools from it in every run.

#### Properties

##### tools

```ts
readonly tools: readonly McpToolInfo[];
```

***

### McpToolsOptions

**`Stable`**

What [mcpTools](#mcptools) needs besides the list.

#### Properties

##### client?

```ts
readonly client?: McpClient;
```

The connected client the tools call. Leave it out where no tool runs,
such as a replay. A call without one fails with the code
`mcp-not-connected`.

##### evalSpecs?

```ts
readonly evalSpecs?: Readonly<Record<string, ToolEvalSpec>>;
```

How a replay matches each tool's calls, by its name on the server. A
read-only tool takes a read-only spec and an effectful tool an effectful
one.

##### readOnly?

```ts
readonly readOnly?: readonly string[];
```

Tools, by their name on the server, that only read. Every other tool is
effectful: its intent is recorded before it runs, and a call a crash
interrupted is never retried, because Whorl cannot tell whether it ran.

##### server

```ts
readonly server: string;
```

The server's name. Each tool is offered to the model as
`<server>__<tool>`. Letters, digits, `_` and `-`, with no `__` inside and
no `_` at the end, so a tool's name always splits back into its server
and tool.

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

How long one call may take before it fails. Defaults to 60 seconds.

##### trustReadOnlyHint?

```ts
readonly trustReadOnlyHint?: boolean;
```

Also treat a tool as read-only when the server marks it `readOnlyHint`.
Off by default, because nothing checks the server's hint, and a wrong one
could run a tool that sends mail twice.

## Variables

### MCP\_NAME\_SEPARATOR

```ts
const MCP_NAME_SEPARATOR: "__" = '__';
```

**`Stable`**

The separator between the server's name and the tool's name.

## Functions

### compareMcpTools()

```ts
function compareMcpTools(saved, live): McpToolDrift[];
```

**`Stable`**

Compares a saved list with what the server offers now. An empty array means
they match.

A host calls it at startup with `await listMcpTools(client)` as `live`, and
logs the drift or refuses to start. The saved list stays what the agent
offers either way, so a run never changes under a conversation.

#### Parameters

##### saved

[`McpToolList`](#mcptoollist)

##### live

[`McpToolList`](#mcptoollist)

#### Returns

[`McpToolDrift`](#mcptooldrift)[]

***

### listMcpTools()

```ts
function listMcpTools(client, options?): Promise<McpToolList>;
```

**`Stable`**

Reads every tool the server offers, following the server's pages.

Each tool keeps only the fields in [McpToolInfo](#mcptoolinfo), so the list saves
the same bytes however much else the server sends.

#### Parameters

##### client

[`McpClient`](#mcpclient)

##### options?

###### signal?

`AbortSignal`

#### Returns

`Promise`\<[`McpToolList`](#mcptoollist)\>

***

### mcpTools()

```ts
function mcpTools(list, options): ToolHandler[];
```

**`Stable`**

Turns a saved tool list into handlers for an agent's `tools`.

Throws when the server name is not allowed, when a prefixed name is longer
than the 64 characters providers accept or has other characters, when two
tools end up with one name, and when `readOnly` or `evalSpecs` names a tool
the list lacks.

Each declaration's `schemaVersion` is a hash of the tool's description and
schema, so a tool the server changed shows a new version in the context
record.

#### Parameters

##### list

[`McpToolList`](#mcptoollist)

##### options

[`McpToolsOptions`](#mcptoolsoptions)

#### Returns

[`ToolHandler`](tools.md#toolhandler)[]
