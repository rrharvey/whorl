# @rharvey/whorl/tools

Tools: what a tool is, how a host's handler runs a call, and, only if a host
asks for it, how a replay matches its calls.

The eval spec is the opt-in half. A tool that never registers one still
replays, at the strictest settings.

## Interfaces

### EffectfulEvalSpec

**`Stable`**

The spec for a tool that changes the world.

It never executes live under the shim, so `safeToReplayLive` is meaningless
and the miss policy narrows to the two honest answers.

#### Extends

- `ToolEvalSpecBase`

#### Properties

##### allowPositionalMatch

```ts
readonly allowPositionalMatch: boolean;
```

Whether "the next unconsumed call to this tool" may answer.

Opt-in, never a silent default. It is right for idempotent reads in a loop
and wrong nearly everywhere else, and the failure is quiet: the wrong
fixture answers and the run continues.

###### Inherited from

`ToolEvalSpecBase.allowPositionalMatch`

##### defaultMissPolicy

```ts
readonly defaultMissPolicy: EffectfulMissPolicy;
```

##### identityFields

```ts
readonly identityFields: readonly string[];
```

The arguments that *are* the call: `path` for a file read, `query` for a
search.

Two calls agreeing on these are the same call, whatever else differs. Empty
means the tool declines identity matching and falls back a tier — and so
does a call that supplied none of them, since there would be nothing left
to compare and every such call would look like every other one.

###### Inherited from

`ToolEvalSpecBase.identityFields`

##### incidentalFields

```ts
readonly incidentalFields: readonly string[];
```

Arguments stripped before the exact-tier hash: `pageSize`, `requestId`, a
caller-supplied timestamp.

Without this, one incidental difference drops a call to a weaker tier for
no reason a person would recognize.

###### Inherited from

`ToolEvalSpecBase.incidentalFields`

##### safeToReplayLive?

```ts
readonly safeToReplayLive?: undefined;
```

Meaningless on an effectful tool, so the type refuses it.

##### simulateHint?

```ts
readonly simulateHint?: string;
```

What a simulating sub-run should know about this tool. Ignored otherwise.

###### Inherited from

`ToolEvalSpecBase.simulateHint`

##### stubResult?

```ts
readonly stubResult?: undefined;
```

An effectful tool may never stub, so there is no result for it to declare.

***

### EffectfulTool

**`Stable`**

A tool that changes the world: sends mail, moves money, writes a file.

Two consequences. It never executes live under the replay shim, and its
intent is written durably before it runs.

#### Extends

- `ToolDeclarationBase`

#### Properties

##### clientSide?

```ts
readonly clientSide?: boolean;
```

The tool has no handler here. The loop stages `tool.call.started` and
`run.paused`, then the process may exit — a client somewhere else owns
running it and sends the result back through resume.

Declared rather than inferred from "offered but not registered," because
that inference cannot tell a deliberately client-side tool from a host
that forgot to register a handler. The two want opposite behavior: one
waits an hour for a client, the other should fail loudly at the call site.

###### Inherited from

`ToolDeclarationBase.clientSide`

##### concurrent?

```ts
readonly concurrent?: undefined;
```

Only a read-only tool may run beside other calls.

##### description

```ts
readonly description: string;
```

What the model reads to decide whether to call this. Goes out in the request.

###### Inherited from

`ToolDeclarationBase.description`

##### effectful

```ts
readonly effectful: true;
```

##### honorsIdempotencyKey

```ts
readonly honorsIdempotencyKey: boolean;
```

Whether retrying with the same `idempotencyKey` is safe.

This is what resume does with a dangling intent record. Where the tool
honors the key, resume retries. Where it does not, resume surfaces an
unknown outcome and stops guessing.

##### inputSchema

```ts
readonly inputSchema: Readonly<Record<string, unknown>>;
```

JSON Schema for the arguments, handed to the provider unchanged.

The framework never validates a call's arguments against it. That is the
provider's job and then the tool's. It does hash the schema, because the
schema goes into the payload and so into `renderedHash`. On a
[strict](#strict) tool, `toolRegistry` also checks that every object in the
schema is closed.

###### Inherited from

`ToolDeclarationBase.inputSchema`

##### keepNewestResults?

```ts
readonly keepNewestResults?: number;
```

How many of this tool's newest results the default assembly policy keeps
when the request runs over budget. Left out, the tool's results are
trimmed like any other turn, oldest first.

For a tool whose result the model should keep seeing for the rest of the
conversation, such as a notes app's `open_note` keeping the open note in
view. With `1`, only the newest result is kept, and an older one becomes an
ordinary turn again.

Only successful results count. A result with `isError` set is trimmed like
any other turn and does not take a place. A kept result stays with the
assistant message that asked for it, and with every other result that
message's calls got, because a call without its result is refused by the
provider. A compaction that summarizes the stretch around a kept result
keeps the result too, right after the summary.

Not part of what the model sees, so it does not move `schemaVersion`.

###### Inherited from

`ToolDeclarationBase.keepNewestResults`

##### name

```ts
readonly name: string;
```

Stable across versions. Renaming a tool orphans every fixture naming it.

###### Inherited from

`ToolDeclarationBase.name`

##### schemaVersion

```ts
readonly schemaVersion: string;
```

Which version of [description](#description), [inputSchema](#inputschema) and
[strict](#strict) this is.

Lands on `context.assembled` as part of `toolSchemaVersions`, as
`name@schemaVersion`. Bump it whenever either field changes, for the same
reason `rendererVersion` bumps: both move bytes the hash covers.

###### Inherited from

`ToolDeclarationBase.schemaVersion`

##### showArguments?

```ts
readonly showArguments?: boolean;
```

Whether a client, such as a browser, sees the arguments the model called
this tool with. Left out, it does for a [clientSide](#clientside) tool and for a
tool whose handler sets `needsApproval`, because a person has to read those
arguments to answer. For every other tool the client learns the call's name
and that its arguments were withheld.

It is read each time an event goes out to a client and is never written to
the log, so a change covers old conversations too.

Not part of what the model sees, so it does not move `schemaVersion`.

###### Inherited from

`ToolDeclarationBase.showArguments`

##### strict?

```ts
readonly strict?: boolean;
```

Asks the provider to guarantee that every call's arguments match
[inputSchema](#inputschema). Left out, the model's arguments are only as good as
the model.

Providers that offer this need every object in the schema to set
`additionalProperties: false`. `toolRegistry` and `parseToolDeclaration`
refuse a strict tool whose schema has an object without it. Providers also
do not support some keywords in strict mode, such as `minimum` or
`maxLength`. Whorl does not check those, so leave them out of a strict
schema.

It goes out in the request, so changing it moves `schemaVersion`.

###### Inherited from

`ToolDeclarationBase.strict`

##### suspensionTimeoutMs?

```ts
readonly suspensionTimeoutMs?: number;
```

How long a suspended call may wait before it expires.

The most specific of three layers, resolved by `suspensionTimeoutMs` in
`idempotency.ts`: this, then the host's `defaultSuspensionTimeoutMs`, then
the framework's constant. There is always an answer, because a timeout that
could be absent is a suspension that could hang forever.

Read once a tool sets [clientSide](#clientside); meaningless otherwise.

###### Inherited from

`ToolDeclarationBase.suspensionTimeoutMs`

***

### EffectfulToolHandler

**`Stable`**

A handler for a tool that changes the world, with the matching spec it may
carry.

`evalSpec` is optional because eval is opt-in — see `eval.ts` for what a tool
that skips it gets.

#### Extends

- `ToolHandlerBase`

#### Properties

##### declaration

```ts
readonly declaration: EffectfulTool;
```

##### evalSpec?

```ts
readonly evalSpec?: EffectfulEvalSpec;
```

##### needsApproval?

```ts
readonly needsApproval?: ApprovalRule;
```

Whether a person must approve a call before it runs. `true` asks for every
call. A function asks only when it answers `true`, and is handed the
call's arguments and the same context `run` would get. Left out, no call
asks.

A call that asks pauses the run before it starts and writes `run.paused`
with `waitingFor: "approval"`. The answer comes back through `resumeTurn`
as a `decision`. A yes runs the call, and a no gives the model an error
result that says the call was declined. Under a replay no call asks,
because the recording answers it.

Not part of what the model sees, so it does not move `schemaVersion`.

###### Inherited from

`ToolHandlerBase.needsApproval`

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

How long one call may take, in milliseconds. Wins over the agent's
`toolTimeoutMs`. When it runs out, the call's signal aborts, the run stops
waiting, and the call fails with the code `tool-timeout`. A handler that
ignores its signal keeps running, and its answer is dropped.

Not part of what the model sees, so it does not move `schemaVersion`.

###### Inherited from

`ToolHandlerBase.timeoutMs`

#### Methods

##### run()

```ts
run(args, context): ToolResult | Promise<ToolResult>;
```

###### Parameters

###### args

[`ToolArguments`](#toolarguments)

###### context

[`ToolContext`](#toolcontext)

###### Returns

[`ToolResult`](#toolresult) \| `Promise`\<[`ToolResult`](#toolresult)\>

###### Inherited from

`ToolHandlerBase.run`

***

### IdempotencyInput

**`Stable`**

Everything the key is derived from, and nothing else.

#### Properties

##### runId

```ts
readonly runId: string;
```

##### stepIndex

```ts
readonly stepIndex: number;
```

0-based within the run. Two steps asking the same thing are two calls.

##### toolCallId

```ts
readonly toolCallId: string;
```

***

### ParseFailure

**`Stable`**

A parse that found problems, with every problem listed.

#### Properties

##### issues

```ts
readonly issues: readonly string[];
```

##### ok

```ts
readonly ok: false;
```

Every problem found, not just the first. One at a time means another round trip.

***

### ParseSuccess

**`Stable`**

A parse that found no problems, with the checked value.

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

### ReadOnlyTool

**`Stable`**

A tool that only reads: a clock, a search, a file read.

No intent barrier and nothing for resume to reconcile, so the key question an
effectful tool has to answer does not apply — and the type refuses it rather
than letting a host answer it pointlessly.

#### Extends

- `ToolDeclarationBase`

#### Properties

##### clientSide?

```ts
readonly clientSide?: boolean;
```

The tool has no handler here. The loop stages `tool.call.started` and
`run.paused`, then the process may exit — a client somewhere else owns
running it and sends the result back through resume.

Declared rather than inferred from "offered but not registered," because
that inference cannot tell a deliberately client-side tool from a host
that forgot to register a handler. The two want opposite behavior: one
waits an hour for a client, the other should fail loudly at the call site.

###### Inherited from

`ToolDeclarationBase.clientSide`

##### concurrent?

```ts
readonly concurrent?: boolean;
```

Whether this tool's calls may run at the same time as other calls in the
same step. Left out, each call runs alone, after the one before it
finished.

When the model asks for several calls in a row whose tools all set this,
the loop starts them together, up to the run's `toolConcurrency`. Each
handler then reads the path from before the first of them, so it does not
see the results of the calls beside it. The results still reach the
conversation in the order the model asked for them.

Set it only on a tool that is safe to overlap with itself and with other
tools that set it. A read-only tool can still be unsafe to overlap, such
as one that calls a service with a tight rate limit or shares one
connection.

Not part of what the model sees, so it does not move `schemaVersion`.

##### description

```ts
readonly description: string;
```

What the model reads to decide whether to call this. Goes out in the request.

###### Inherited from

`ToolDeclarationBase.description`

##### effectful

```ts
readonly effectful: false;
```

##### honorsIdempotencyKey?

```ts
readonly honorsIdempotencyKey?: undefined;
```

##### inputSchema

```ts
readonly inputSchema: Readonly<Record<string, unknown>>;
```

JSON Schema for the arguments, handed to the provider unchanged.

The framework never validates a call's arguments against it. That is the
provider's job and then the tool's. It does hash the schema, because the
schema goes into the payload and so into `renderedHash`. On a
[strict](#strict) tool, `toolRegistry` also checks that every object in the
schema is closed.

###### Inherited from

`ToolDeclarationBase.inputSchema`

##### keepNewestResults?

```ts
readonly keepNewestResults?: number;
```

How many of this tool's newest results the default assembly policy keeps
when the request runs over budget. Left out, the tool's results are
trimmed like any other turn, oldest first.

For a tool whose result the model should keep seeing for the rest of the
conversation, such as a notes app's `open_note` keeping the open note in
view. With `1`, only the newest result is kept, and an older one becomes an
ordinary turn again.

Only successful results count. A result with `isError` set is trimmed like
any other turn and does not take a place. A kept result stays with the
assistant message that asked for it, and with every other result that
message's calls got, because a call without its result is refused by the
provider. A compaction that summarizes the stretch around a kept result
keeps the result too, right after the summary.

Not part of what the model sees, so it does not move `schemaVersion`.

###### Inherited from

`ToolDeclarationBase.keepNewestResults`

##### name

```ts
readonly name: string;
```

Stable across versions. Renaming a tool orphans every fixture naming it.

###### Inherited from

`ToolDeclarationBase.name`

##### schemaVersion

```ts
readonly schemaVersion: string;
```

Which version of [description](#description), [inputSchema](#inputschema) and
[strict](#strict) this is.

Lands on `context.assembled` as part of `toolSchemaVersions`, as
`name@schemaVersion`. Bump it whenever either field changes, for the same
reason `rendererVersion` bumps: both move bytes the hash covers.

###### Inherited from

`ToolDeclarationBase.schemaVersion`

##### showArguments?

```ts
readonly showArguments?: boolean;
```

Whether a client, such as a browser, sees the arguments the model called
this tool with. Left out, it does for a [clientSide](#clientside) tool and for a
tool whose handler sets `needsApproval`, because a person has to read those
arguments to answer. For every other tool the client learns the call's name
and that its arguments were withheld.

It is read each time an event goes out to a client and is never written to
the log, so a change covers old conversations too.

Not part of what the model sees, so it does not move `schemaVersion`.

###### Inherited from

`ToolDeclarationBase.showArguments`

##### strict?

```ts
readonly strict?: boolean;
```

Asks the provider to guarantee that every call's arguments match
[inputSchema](#inputschema). Left out, the model's arguments are only as good as
the model.

Providers that offer this need every object in the schema to set
`additionalProperties: false`. `toolRegistry` and `parseToolDeclaration`
refuse a strict tool whose schema has an object without it. Providers also
do not support some keywords in strict mode, such as `minimum` or
`maxLength`. Whorl does not check those, so leave them out of a strict
schema.

It goes out in the request, so changing it moves `schemaVersion`.

###### Inherited from

`ToolDeclarationBase.strict`

##### suspensionTimeoutMs?

```ts
readonly suspensionTimeoutMs?: number;
```

How long a suspended call may wait before it expires.

The most specific of three layers, resolved by `suspensionTimeoutMs` in
`idempotency.ts`: this, then the host's `defaultSuspensionTimeoutMs`, then
the framework's constant. There is always an answer, because a timeout that
could be absent is a suspension that could hang forever.

Read once a tool sets [clientSide](#clientside); meaningless otherwise.

###### Inherited from

`ToolDeclarationBase.suspensionTimeoutMs`

***

### ReadOnlyToolHandler

**`Stable`**

A handler for a read-only tool, with the matching spec it may carry.

#### Extends

- `ToolHandlerBase`

#### Properties

##### declaration

```ts
readonly declaration: ReadOnlyTool;
```

##### evalSpec?

```ts
readonly evalSpec?: ReadOnlyEvalSpec;
```

##### needsApproval?

```ts
readonly needsApproval?: ApprovalRule;
```

Whether a person must approve a call before it runs. `true` asks for every
call. A function asks only when it answers `true`, and is handed the
call's arguments and the same context `run` would get. Left out, no call
asks.

A call that asks pauses the run before it starts and writes `run.paused`
with `waitingFor: "approval"`. The answer comes back through `resumeTurn`
as a `decision`. A yes runs the call, and a no gives the model an error
result that says the call was declined. Under a replay no call asks,
because the recording answers it.

Not part of what the model sees, so it does not move `schemaVersion`.

###### Inherited from

`ToolHandlerBase.needsApproval`

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

How long one call may take, in milliseconds. Wins over the agent's
`toolTimeoutMs`. When it runs out, the call's signal aborts, the run stops
waiting, and the call fails with the code `tool-timeout`. A handler that
ignores its signal keeps running, and its answer is dropped.

Not part of what the model sees, so it does not move `schemaVersion`.

###### Inherited from

`ToolHandlerBase.timeoutMs`

#### Methods

##### run()

```ts
run(args, context): ToolResult | Promise<ToolResult>;
```

###### Parameters

###### args

[`ToolArguments`](#toolarguments)

###### context

[`ToolContext`](#toolcontext)

###### Returns

[`ToolResult`](#toolresult) \| `Promise`\<[`ToolResult`](#toolresult)\>

###### Inherited from

`ToolHandlerBase.run`

***

### ToolContext

**`Stable`**

What a handler is told about the call it is running.

`idempotencyKey` is always present, whatever the tool declared. The
framework always generates one, for every tool call, and leaves it up to
the handler whether to use it — a key that appeared only for effectful
tools would make this a field a handler has to check for before it can
trust it's there.

`scope`, `runId`, `principal` and `path` say whose turn this is. One
registry serves every turn a host runs, for every tenant, so these fields
are the only way a handler learns which tenant's data to read. They are
always present for the same reason the key is.

Whorl records the call's arguments, its result and how long it took, and
nothing the handler does inside it. A handler that calls a model or a paid
service of its own keeps that record in the host's own store. `runId` and
`toolCallId` are the keys that join such a record back to the log.

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

#### Properties

##### host

```ts
readonly host: HostContext;
```

The value the host passed for this turn as `hostContext`, such as a
database handle or the signed-in user's record. `undefined` when the host
passed none. Whorl never writes it to the log.

##### idempotencyKey

```ts
readonly idempotencyKey: string;
```

##### path

```ts
readonly path: readonly ToolPathMessage[];
```

The conversation from its first message down to the head, oldest first,
as it stands when this call starts. It ends at the assistant message that
asked for the call, or at the result of the call before it in the same
step. A call that runs at the same time as others reads the path from
before all of them, so it ends at the assistant message. The user message
the turn answers is the last `user` entry.

##### principal

```ts
readonly principal: PrincipalId;
```

Who the run is acting for: the principal on the command that started the
run, or on the one that resumed it after a client-side tool answered. It is
the host's own stand-in ID, never a name or an email.

##### progress

```ts
readonly progress: (data) => void;
```

Tells connected clients what this call is doing, such as
`progress({ phase: 'reading', done: 3, of: 8 })`. Whorl does not read
`data`. The host and its client agree on its shape.

Every client on the conversation receives `data` as written, with nothing
withheld, so never put in it anything the user may not see. It is a hint
about a running call: it never enters the log, the model never sees it,
and a client that connects later never gets it.

Throws when `data` is not JSON, or is over 4,096 bytes of it. Does nothing
once the call has ended, or in a `needsApproval` check, which comes before
the call starts.

###### Parameters

###### data

[`JsonValue`](events.md#jsonvalue)

###### Returns

`void`

##### runId

```ts
readonly runId: RunId;
```

The run that asked for this call. A resumed run keeps the id it started with.

##### scope

```ts
readonly scope: ToolScope;
```

The tenant and conversation the run belongs to.

##### signal?

```ts
readonly signal?: AbortSignal;
```

Aborted when the run is cancelled, or when this call or the turn runs out
of time. A handler that ignores it delays cancellation. On a time limit
the run stops waiting for it.

##### stepIndex

```ts
readonly stepIndex: number;
```

Which step of the run asked for this call, counting from 0. A tool that
expects to be called on a given step can tell when it was called later.

##### toolCallId

```ts
readonly toolCallId: string;
```

***

### ToolPathCall

**`Stable`**

One call an assistant message asked for: its id and the tool's name.

#### Properties

##### name

```ts
readonly name: string;
```

##### toolCallId

```ts
readonly toolCallId: string;
```

***

### ToolPathMessage

**`Stable`**

One message on the path a call was made from, as the conversation tree holds
it.

Fields of the tree's message node, copied out. The run hands over copies so
a handler cannot change the tree the next step is built from. `parts` are
the parts the log recorded. A large one is a `ref` with a uri, and a secret
is `dropped`, so a handler reading text checks `kind` first.

The tool fields let a handler find its own earlier results. An `assistant`
message names the calls it asked for in `toolCalls`, and a `tool` message
names the call it answers in `toolCallId`. A tool that should not repeat
itself in one conversation, such as one that opens a note already open,
matches the two to find the results it gave before.

#### Properties

##### isError?

```ts
readonly isError?: boolean;
```

Set on a `tool` message whose result was a failure.

##### nodeId

```ts
readonly nodeId: NodeId;
```

##### parts

```ts
readonly parts: readonly ContentPart[];
```

##### role

```ts
readonly role: "system" | "user" | "assistant" | "tool";
```

##### skills?

```ts
readonly skills?: readonly CalledSkill[];
```

The skills the person called with a `user` message. Absent when they called none.

##### toolCallId?

```ts
readonly toolCallId?: string;
```

The call a `tool` message answers.

##### toolCalls?

```ts
readonly toolCalls?: readonly ToolPathCall[];
```

The calls an `assistant` message asked for. Absent when it asked for none.

***

### ToolRegistry

**`Stable`**

Finds the handler for a tool name, and lists every tool declaration for the
request sent to the model.

#### Properties

##### declarations

```ts
readonly declarations: readonly ToolDeclaration[];
```

Every declaration, in the order the host gave them. This is what the renderer sends.

#### Methods

##### get()

```ts
get(name): ToolHandler | undefined;
```

Undefined for a name nothing declared. The model can and does invent them.

###### Parameters

###### name

`string`

###### Returns

[`ToolHandler`](#toolhandler) \| `undefined`

***

### ToolResult

**`Stable`**

What a tool answers with.

`isError: true` is a result, not an exception: the tool ran and the world
said no. It becomes a `tool` node with `isError` set, so the model sees the
refusal rather than a silence it has to guess at. A thrown error is the other
thing — the tool did not get to answer — and becomes `tool.call.failed`.

#### Properties

##### content

```ts
readonly content: string;
```

What the model reads. It becomes the `tool` node the next step sends.

##### endTurn?

```ts
readonly endTurn?: object;
```

Ends the run once this step's calls have run, with `text` as the
assistant's answer. No model step follows. Set it when the host already
knows what to say, such as a fixed sentence for a search that found
nothing.

The `tool` node still holds `content`, so a later turn's model sees the
result the same as any other. The answer becomes an assistant node that
names this call in `fromToolCall`, so a reader can tell no model wrote it.
When several calls in one step set this, the first in the order the model
asked wins. A run's guardrails that opt into checking endings judge the
text first, and may change it or drop it so the model answers instead.

###### text

```ts
readonly text: string;
```

##### files?

```ts
readonly files?: readonly FileInput[];
```

Images and files for the model to see beside `content`, such as a chart
the tool drew. Each is stored as a blob in the conversation, tagged
`tool-io`, and sent inside the result on every later step. A provider
that takes no files in a tool result gets them in a user message right
after the result. Only a tool the server runs can return files.

##### isError?

```ts
readonly isError?: boolean;
```

##### slots?

```ts
readonly slots?: readonly ToolSlotWrite[];
```

Changes to the agent's slots, applied in order once the result is on the
conversation. The next step's request shows them. A call that also ends
the turn still writes, and the next turn sees it.

The run writes each one as the model, because the model chose the
arguments that led to it. So the slot's `addBy` or `removeBy` must list
`model`, or the write is refused and recorded as refused. The result
itself still reaches the model either way. A write to a slot the agent
does not declare is refused the same way.

Only a tool the server runs can write. A client's answer to a client-side
call cannot carry this.

***

### ToolScope

**`Stable`**

Which conversation a call belongs to, and under which tenant.

The same two fields the storage layer keys every stream by, so a handler can
hand this straight to a driver or to its own tenant-keyed store. It is
written out here because this package sits below the one that defines the
storage layer's copy.

#### Properties

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### tenantId

```ts
readonly tenantId: TenantId;
```

## Type Aliases

### ApprovalRule

```ts
type ApprovalRule = boolean | ((args, context) => boolean | Promise<boolean>);
```

**`Stable`**

When a call to a tool needs a person's approval: always, or when a function
of the call's arguments and context says so.

***

### EffectfulMissPolicy

```ts
type EffectfulMissPolicy = Extract<MissPolicy, "fail" | "simulate">;
```

**`Stable`**

What an effectful tool may do on a miss.

An effectful tool never executes live under the shim, so `live` is gone. A
static `stub` is gone too: pretending a payment succeeded is worse than
failing.

***

### MissPolicy

```ts
type MissPolicy = typeof MISS_POLICIES[number];
```

**`Stable`**

What a replay does when no recorded call matches. [MISS\_POLICIES](#miss_policies) lists the choices.

***

### OfflineEvalSpec

```ts
type OfflineEvalSpec = ToolEvalSpecBase & object & MissBehavior<OfflineMissPolicy>;
```

**`Stable`**

The spec for a read-only tool that may not run during replay. The common case.

#### Type Declaration

##### safeToReplayLive

```ts
readonly safeToReplayLive: false;
```

***

### OfflineMissPolicy

```ts
type OfflineMissPolicy = Exclude<MissPolicy, "live">;
```

**`Stable`**

What a tool with no `safeToReplayLive` claim may do on a miss.

***

### ParseResult

```ts
type ParseResult<T> = ParseSuccess<T> | ParseFailure;
```

**`Stable`**

The result of parsing untrusted input: the value, or the list of problems.

#### Type Parameters

##### T

`T`

***

### ReadOnlyEvalSpec

```ts
type ReadOnlyEvalSpec = 
  | ReplayableEvalSpec
  | OfflineEvalSpec;
```

**`Stable`**

Either read-only spec. What a [ReadOnlyTool](#readonlytool) may be registered with.

***

### ReplayableEvalSpec

```ts
type ReplayableEvalSpec = ToolEvalSpecBase & object & MissBehavior<MissPolicy>;
```

**`Stable`**

The spec for a read-only tool whose source may drift between recording and
replay: a search index, a document store.

The drift is the point. Holding the input constant is impossible here, so an
experiment may opt into running it live and accept that comparisons are no
longer apples to apples.

#### Type Declaration

##### safeToReplayLive

```ts
readonly safeToReplayLive: true;
```

***

### ToolArguments

```ts
type ToolArguments = Readonly<Record<string, unknown>>;
```

**`Stable`**

The arguments a tool is called with, after parsing.

***

### ToolDeclaration

```ts
type ToolDeclaration = EffectfulTool | ReadOnlyTool;
```

**`Stable`**

Two variants rather than one interface with optional fields, so `effectful`
narrows: a tool that changes the world must say whether the key is safe to
retry, and a tool that does not may not pretend to answer.

***

### ToolEvalSpec

```ts
type ToolEvalSpec = 
  | EffectfulEvalSpec
  | ReadOnlyEvalSpec;
```

**`Stable`**

Three variants rather than one interface with optional fields, so three rules
from the eval design are compile errors instead of review comments: an
effectful tool may only `fail` or `simulate`, only a tool claiming
`safeToReplayLive` may go `live`, and a tool that declares `stub` must say
what it stubs with.

***

### ToolHandler

```ts
type ToolHandler = 
  | EffectfulToolHandler
  | ReadOnlyToolHandler;
```

**`Stable`**

A union rather than a generic, so the declaration and the spec cannot
disagree: an effectful tool may only be registered with an effectful spec.

A generic would say the same thing at the call site and then lose it, because
`toolRegistry` takes a `readonly ToolHandler[]` and the parameter would widen
to `unknown` the moment two differently-shaped handlers went into one array.

***

### ToolSlotMember

```ts
type ToolSlotMember = 
  | {
  kind: "value";
  value: ContentPart;
}
  | {
  kind: "ref";
  ref: string;
  versionId: string;
};
```

**`Stable`**

A slot's content as a tool hands it over: a value the model reads as it
stands, or a pointer the slot's resolver turns into content.

***

### ToolSlotWrite

```ts
type ToolSlotWrite = 
  | {
  member: ToolSlotMember;
  op: "state.set";
  slot: string;
}
  | {
  op: "state.clear";
  slot: string;
}
  | {
  key: string;
  member: ToolSlotMember;
  op: "state.add";
  slot: string;
}
  | {
  key: string;
  op: "state.remove";
  slot: string;
};
```

**`Stable`**

One change a tool makes to a slot. These are the operations a hook
proposes, less the scope and the initiator, which the run fills in from
the slot's declaration and from who chose the call.

A slot that holds one value takes `state.set` and `state.clear`. A slot that
holds a keyed set takes `state.add`, `state.remove` and `state.clear`.

## Variables

### MISS\_POLICIES

```ts
const MISS_POLICIES: readonly ["fail", "stub", "simulate", "live"];
```

**`Stable`**

What happens when no tier answered.

Declared per tool, overridable per experiment. There is no safe default here,
which is why the declaration must state one.

## Functions

### idempotencyKey()

```ts
function idempotencyKey(input): string;
```

**`Stable`**

`whorl_<32 hex>` — short enough for providers that cap the header, and
prefixed so it is recognizable in someone else's logs.

`toolCallId` alone would nearly do, but it is minted by the provider and no
provider promises it is unique across runs. The other two make the key ours.

The three fields are hashed as a JSON array rather than joined with a
separator, so no pair of values can be arranged to produce the same bytes as
a different pair. A joiner would need a character none of them can contain,
and none of them promise that.

#### Parameters

##### input

[`IdempotencyInput`](#idempotencyinput)

#### Returns

`string`

***

### parseToolDeclaration()

```ts
function parseToolDeclaration(value): ParseResult<ToolDeclaration>;
```

**`Stable`**

Checks the shape the runtime reads on every request.

The unreachable-looking work here is the point. A declaration read from YAML
never met the compiler.

#### Parameters

##### value

`unknown`

#### Returns

[`ParseResult`](#parseresult)\<[`ToolDeclaration`](#tooldeclaration)\>

***

### suspensionTimeoutMs()

```ts
function suspensionTimeoutMs(declared, hostDefault): number;
```

**`Stable`**

Three layers, most specific first: the tool's own declaration, then the
host's run-wide default, then the framework's.

There is always an answer. A timeout that could be absent is a suspension
that could hang forever, and "never expires" is not something a host should
be able to configure by leaving a field out.

#### Parameters

##### declared

`number` \| `undefined`

##### hostDefault

`number` \| `undefined`

#### Returns

`number`

***

### toolRegistry()

```ts
function toolRegistry(handlers): ToolRegistry;
```

**`Stable`**

Builds a registry, refusing two handlers with the same name, and a strict
tool whose schema has an object without `additionalProperties: false`.

A duplicate is a startup error rather than a last-one-wins, because the two
would differ in exactly the way that makes the wrong one being picked
invisible: same name, same schema, different effect. A strict tool with an
open object is a startup error because the provider would refuse every
request that offers it.

#### Parameters

##### handlers

readonly [`ToolHandler`](#toolhandler)[]

#### Returns

[`ToolRegistry`](#toolregistry)
