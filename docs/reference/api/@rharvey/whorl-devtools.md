# @rharvey/whorl-devtools

The dev tools surface: one function library, an HTTP server, and the
`whorl` CLI. The server and the CLI both call these functions and compute
nothing of their own, so they cannot disagree.

Almost everything here is a reader. `resolveTenant`, `listConversations`,
`conversationTree`, `listRuns`, `runTrace`, `conversationCost`/`runCost`,
`runReport`/`conversationReport`, `scoreRun`, `runSlots`, and `healthReport` all fold projections and stores that already
exist for other reasons. `verifyRun`, `runReplay`/`editPrompt`, and
`compareRuns` are the "try things" verbs, and the two that run anything
live take a `HostOptions` — this package imports no provider package of its
own, the same posture `createHttpHost` already takes.

## Interfaces

### AgentsHostOptions

**`Stable`**

Several agents over one database, with the key they share. The map is the
one `createHttpHost` takes as `agents`.

#### Properties

##### agents

```ts
readonly agents: Readonly<Record<string, HostAgentOptions>>;
```

The agents by name. The key names the agent.

##### defaultAgent?

```ts
readonly defaultAgent?: string;
```

The agent for a conversation that has messages and names none. Defaults to
the first in `agents`.

##### secretHashKey

```ts
readonly secretHashKey: SecretHashKey;
```

***

### CliDeps

**`Stable`**

What the `whorl` CLI needs from outside: how to open the log, and the host's
config. Tests pass their own.

#### Properties

##### host?

```ts
readonly host?: HostOptions | AgentsHostOptions;
```

Enables `verify` and `replay`. Without it, both exit 2 with a plain explanation.

##### hostRecorder?

```ts
readonly hostRecorder?: HostRecorder;
```

The recorder the host's tools write to. When it has no store and the
database is SQLite, the commands bind the SQLite store and read its rows.
`hostRecords` wins when both are given.

##### hostRecords?

```ts
readonly hostRecords?: HostRecordsProvider;
```

The host's own records of a run's work, printed by `runs trace` beside its entries.

##### openDriver?

```ts
readonly openDriver?: (path) => 
  | StorageDriver
| Promise<StorageDriver>;
```

Opens the log the commands read, in place of the SQLite file at `path`.
A test passes an in-memory store. A host whose log lives elsewhere, such as
Postgres, opens its own driver here and may ignore `path`. It may answer
with a promise, because opening a database over the network is
asynchronous, and devtools takes no dependency on any database's client.

###### Parameters

###### path

`string`

###### Returns

  \| [`StorageDriver`](whorl/log.md#storagedriver)
  \| `Promise`\<[`StorageDriver`](whorl/log.md#storagedriver)\>

##### prices?

```ts
readonly prices?: PriceSheet;
```

##### readers?

```ts
readonly readers?: readonly string[];
```

The readers a delete waits for, by checkpoint name. Omit it and a delete
waits for every reader that has saved a place on any stream in the
database. An empty list waits for none.

##### renderer?

```ts
readonly renderer?: Renderer;
```

Enables `verify` without `host`, for a bin that should check contexts and
never write. When both are given, this one wins.

##### renderers?

```ts
readonly renderers?: readonly Renderer[];
```

More renderers for `request` and `verify`. Each step is rebuilt by the one
whose version it recorded.

##### scorers?

```ts
readonly scorers?: readonly AnyScorer[];
```

***

### CliResult

**`Stable`**

What a CLI command produced: its exit code and the text for standard output.

#### Properties

##### exitCode

```ts
readonly exitCode: number;
```

##### stdout

```ts
readonly stdout: string;
```

***

### ConfigHostOptions

**`Stable`**

A host as a `--config` or `--host-module` file gives it. The key may be left
out: `whorl-dev` then reads it from `<database>.secret-key` beside the
database it opens, and generates that file on the first run.
`createAgent` and `agentServeConfig` in `@rharvey/whorl` build this
without a key.

#### Extends

- [`AgentRunConfig`](whorl/run.md#agentrunconfig)

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`adapter`](whorl/run.md#adapter-3)

##### agent?

```ts
readonly agent?: string;
```

The name of the agent this run is, written on `run.started`. A run for a
conversation bound to another agent is refused before anything is
written, with the code `other-agent`. A conversation with no binding takes
any agent, because the host decides what an unbound conversation counts as.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`agent`](whorl/run.md#agent-3)

##### assembly

```ts
readonly assembly: AssemblyConfig;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`assembly`](whorl/run.md#assembly-2)

##### callableSkills?

```ts
readonly callableSkills?: CallableSkills;
```

The skills a person may call, for the host to list and to load when a
message calls one. A turn does not read it. Absent when there are none.

###### Inherited from

`AgentRunConfig.callableSkills`

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`guardrail`](whorl/run.md#guardrail-3)

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

Checks each covered step's final text before the client sees it or the
conversation stores it, in the order listed, and writes
`guardrail.evaluated` for every check asked. Absent or empty means no step
is checked and every text streams as it arrives.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`guardrails`](whorl/run.md#guardrails-2)

##### hooks?

```ts
readonly hooks?: ProposalHookRegistry;
```

Pre-assembly hooks, run in declared order before every step's `decide`. Defaults to none.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`hooks`](whorl/run.md#hooks-3)

##### hostContext?

```ts
readonly hostContext?: unknown;
```

The value every tool, hook and guardrail reads as `host` on each turn. Never logged.

##### model

```ts
readonly model: string;
```

The model every step calls, unless [stepSettings](whorl/run.md#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`model`](whorl/run.md#model-9)

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

The model settings every step uses, unless [stepSettings](whorl/run.md#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`modelSettings`](whorl/run.md#modelsettings-8)

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

Decides what each step's request holds. Defaults to `DEFAULT_POLICY`. A
replay of a run has to use the policy that ran it, or the rebuilt request
will not match the recorded one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`policy`](whorl/run.md#policy-2)

##### renderer

```ts
readonly renderer: Renderer;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`renderer`](whorl/run.md#renderer-4)

##### replyRetries?

```ts
readonly replyRetries?: number;
```

How many times a run may ask the model to write a reply again after it
missed the reply schema, each time with a note that says what was wrong.
Defaults to 0, so the first miss fails the turn. A refusal is never
retried.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`replyRetries`](whorl/run.md#replyretries-2)

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape every step's reply must take, as JSON, unless
[stepSettings](whorl/run.md#stepsettings-3) sets another for a step. Each renderer sends it with
its provider's own field, the step's text reaches clients whole once
checked, and the parsed value comes back as `reply`. A reply that misses
fails the turn with `reply-invalid`, or `reply-refused` when the model
refused. Absent means free text.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`replySchema`](whorl/run.md#replyschema-5)

##### secretHashKey?

```ts
readonly secretHashKey?: SecretHashKey;
```

##### slots?

```ts
readonly slots?: object;
```

The run's declared slots, if it has any, and the resolvers their `ref` members need.

###### declarations

```ts
readonly declarations: readonly SlotDeclaration[];
```

###### resolvers?

```ts
readonly resolvers?: ResolverRegistry;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`slots`](whorl/run.md#slots-7)

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice for one step. Asked once
per step, after the hooks and before assembly. Absent means every step
runs with `model` and `modelSettings` and says nothing about tool choice.

`resumeTurn` asks the same function for the steps after a suspension, with
a context rebuilt from the log, so a host passes the same function to both.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`stepSettings`](whorl/run.md#stepsettings-3)

##### tools?

```ts
readonly tools?: ToolRegistry;
```

The handlers behind the declarations.

When `assembly.tools` is left out, the registry's declarations are what the
request offers — which is the shape a host wants nine times in ten. Setting
both is for a host that offers a tool it cannot run here, such as a
client-side one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`tools`](whorl/run.md#tools-10)

***

### ConversationListing

**`Stable`**

One conversation in a list: its counts, when it was last active, and a
preview of its first message.

#### Properties

##### agent?

```ts
readonly agent?: string;
```

The agent the conversation belongs to: the one it is bound to, or for a
conversation with no binding the one its latest run names. Absent when
neither names one.

##### archived

```ts
readonly archived: boolean;
```

Archived conversations are left out of a search unless it asks for them.

##### conversationId

```ts
readonly conversationId: ConversationId;
```

##### deleted

```ts
readonly deleted: boolean;
```

##### lastActivity?

```ts
readonly lastActivity?: number;
```

When the conversation last changed: the timestamp of the newest event in
its own stream. A run's end lands there as `run.status.changed`, so a
conversation whose last run just finished is as fresh as that run. Absent
for a conversation with no events yet.

##### messageCount

```ts
readonly messageCount: number;
```

##### preview?

```ts
readonly preview?: string;
```

The first line of the first user message on the live path, cut to
PREVIEW\_LENGTH characters, so a list can name a conversation by
what it was about instead of by its id. Absent when no user message on
the path carries text.

##### runCount

```ts
readonly runCount: number;
```

##### streamCount

```ts
readonly streamCount: number;
```

Every stream this conversation holds — its own, and one per run it ever opened.

***

### DatabaseOptions

**`Stable`**

Which SQLite database the dev tools open.

#### Properties

##### path?

```ts
readonly path?: string;
```

Wins over the environment.

***

### DevtoolsServer

**`Stable`**

The dev tools HTTP server: a request listener, and a way to start listening.

#### Properties

##### requestListener

```ts
readonly requestListener: RequestListener;
```

#### Methods

##### close()

```ts
close(): Promise<void>;
```

###### Returns

`Promise`\<`void`\>

##### listen()

```ts
listen(port, host?): Promise<Server<typeof IncomingMessage, typeof ServerResponse>>;
```

Binds `127.0.0.1` unless told otherwise, so exposing the dev tools takes
a deliberate act. A caller that wants the request listener
on its own server, or behind its own tunnel, uses `requestListener`
directly and never calls this.

###### Parameters

###### port

`number`

###### host?

`string`

###### Returns

`Promise`\<`Server`\<*typeof* `IncomingMessage`, *typeof* `ServerResponse`\>\>

***

### DevtoolsServerOptions

**`Stable`**

What the dev tools server reads and runs: the driver, and the host's agent
when it should send, replay or rebuild.

#### Properties

##### diagnosticsFile?

```ts
readonly diagnosticsFile?: string;
```

The rotating JSONL file a `JsonlDiagnosticSink` writes, if the host runs one. Feeds `/health`'s `faults`.

##### driver

```ts
readonly driver: StorageDriver;
```

##### erasers?

```ts
readonly erasers?: readonly ConversationEraser[];
```

Stores a delete erases after the conversation's streams are gone, such as
the host recorder's. Omit it and a delete leaves every store's rows alone.

##### host?

```ts
readonly host?: HostOptions | AgentsHostOptions;
```

The agent to run, or several as `agents`. Enables sending, `/replay` and
`/compare`, and a full rebuild on `/verify`. Read-only views work without it.

With several, the first message of a conversation picks its agent, and each
recorded run is rebuilt with the slots and tools of the agent that ran it.

##### hostRecords?

```ts
readonly hostRecords?: HostRecordsProvider;
```

Answers with the host's own records of a run's work, such as each paid
call a tool made, so the screen and `whorl runs trace` show them beside
the run. Omit it and both show none. It must only read.

##### labelTenant?

```ts
readonly labelTenant?: TenantLabeler;
```

Names a tenant for the screen. A tenant id is a stand-in the host issued,
so only the host can say what to call it. Omit it and the UI shows ids.

##### log?

```ts
readonly log?: (line) => void;
```

Called with one readable line for each turn, model call and tool call this
server runs, for a terminal. Lines never hold a message's text, and a
failure's line holds its error message. Omit it and the server prints
nothing about runs, which suits a server mounted inside an application.

###### Parameters

###### line

[`RunLogLine`](#runlogline)

###### Returns

`void`

##### prices?

```ts
readonly prices?: PriceSheet;
```

##### readers?

```ts
readonly readers?: readonly string[];
```

The readers the host runs against its log, by checkpoint name. `/health`
lists one that has never saved a place as not started. Omit it and
`/health` reports only the readers that have saved a place.

A deleted conversation is erased once every one of these has read past
it. Omit it and a delete waits for every reader that has saved a place on
any stream in the database. An empty list waits for none.

##### renderer?

```ts
readonly renderer?: Renderer;
```

Enables the hash check on `/verify` without `host`. A server given `host`
also sends, resumes and replays, and each of those opens a writer. A host
reading a log some other process serves passes only this, so the server
checks contexts and never writes. When both are given, this one wins.

##### renderers?

```ts
readonly renderers?: readonly Renderer[];
```

More renderers for `/verify` and a step's request. Each step is rebuilt by
the one whose version it recorded, so a host whose runs used another
provider, or an older renderer, can still open those steps.

##### scorers?

```ts
readonly scorers?: readonly AnyScorer[];
```

##### uiDir?

```ts
readonly uiDir?: string;
```

Built files to serve for everything that is not an API route. No default — omit to serve no UI.

***

### HostAgentOptions

**`Stable`**

One agent of several a dev tools server runs: its run options, and the value
its tools read as `host`.

#### Extends

- [`AgentRunConfig`](whorl/run.md#agentrunconfig)

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`adapter`](whorl/run.md#adapter-3)

##### agent?

```ts
readonly agent?: string;
```

The name of the agent this run is, written on `run.started`. A run for a
conversation bound to another agent is refused before anything is
written, with the code `other-agent`. A conversation with no binding takes
any agent, because the host decides what an unbound conversation counts as.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`agent`](whorl/run.md#agent-3)

##### assembly

```ts
readonly assembly: AssemblyConfig;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`assembly`](whorl/run.md#assembly-2)

##### callableSkills?

```ts
readonly callableSkills?: CallableSkills;
```

The skills a person may call, for the host to list and to load when a
message calls one. A turn does not read it. Absent when there are none.

###### Inherited from

`AgentRunConfig.callableSkills`

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`guardrail`](whorl/run.md#guardrail-3)

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

Checks each covered step's final text before the client sees it or the
conversation stores it, in the order listed, and writes
`guardrail.evaluated` for every check asked. Absent or empty means no step
is checked and every text streams as it arrives.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`guardrails`](whorl/run.md#guardrails-2)

##### hooks?

```ts
readonly hooks?: ProposalHookRegistry;
```

Pre-assembly hooks, run in declared order before every step's `decide`. Defaults to none.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`hooks`](whorl/run.md#hooks-3)

##### hostContext?

```ts
readonly hostContext?: unknown;
```

The value every tool, hook and guardrail reads as `host` on each turn. Never logged.

##### model

```ts
readonly model: string;
```

The model every step calls, unless [stepSettings](whorl/run.md#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`model`](whorl/run.md#model-9)

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

The model settings every step uses, unless [stepSettings](whorl/run.md#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`modelSettings`](whorl/run.md#modelsettings-8)

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

Decides what each step's request holds. Defaults to `DEFAULT_POLICY`. A
replay of a run has to use the policy that ran it, or the rebuilt request
will not match the recorded one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`policy`](whorl/run.md#policy-2)

##### renderer

```ts
readonly renderer: Renderer;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`renderer`](whorl/run.md#renderer-4)

##### replyRetries?

```ts
readonly replyRetries?: number;
```

How many times a run may ask the model to write a reply again after it
missed the reply schema, each time with a note that says what was wrong.
Defaults to 0, so the first miss fails the turn. A refusal is never
retried.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`replyRetries`](whorl/run.md#replyretries-2)

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape every step's reply must take, as JSON, unless
[stepSettings](whorl/run.md#stepsettings-3) sets another for a step. Each renderer sends it with
its provider's own field, the step's text reaches clients whole once
checked, and the parsed value comes back as `reply`. A reply that misses
fails the turn with `reply-invalid`, or `reply-refused` when the model
refused. Absent means free text.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`replySchema`](whorl/run.md#replyschema-5)

##### slots?

```ts
readonly slots?: object;
```

The run's declared slots, if it has any, and the resolvers their `ref` members need.

###### declarations

```ts
readonly declarations: readonly SlotDeclaration[];
```

###### resolvers?

```ts
readonly resolvers?: ResolverRegistry;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`slots`](whorl/run.md#slots-7)

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice for one step. Asked once
per step, after the hooks and before assembly. Absent means every step
runs with `model` and `modelSettings` and says nothing about tool choice.

`resumeTurn` asks the same function for the steps after a suspension, with
a context rebuilt from the log, so a host passes the same function to both.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`stepSettings`](whorl/run.md#stepsettings-3)

##### tools?

```ts
readonly tools?: ToolRegistry;
```

The handlers behind the declarations.

When `assembly.tools` is left out, the registry's declarations are what the
request offers — which is the shape a host wants nine times in ten. Setting
both is for a host that offers a tool it cannot run here, such as a
client-side one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`tools`](whorl/run.md#tools-10)

***

### HostOptions

**`Stable`**

The agent's run options, plus the key every conversation write needs.

#### Extends

- [`AgentRunConfig`](whorl/run.md#agentrunconfig)

#### Properties

##### adapter

```ts
readonly adapter: ModelAdapter;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`adapter`](whorl/run.md#adapter-3)

##### agent?

```ts
readonly agent?: string;
```

The name of the agent this run is, written on `run.started`. A run for a
conversation bound to another agent is refused before anything is
written, with the code `other-agent`. A conversation with no binding takes
any agent, because the host decides what an unbound conversation counts as.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`agent`](whorl/run.md#agent-3)

##### assembly

```ts
readonly assembly: AssemblyConfig;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`assembly`](whorl/run.md#assembly-2)

##### callableSkills?

```ts
readonly callableSkills?: CallableSkills;
```

The skills a person may call, for the host to list and to load when a
message calls one. A turn does not read it. Absent when there are none.

###### Inherited from

`AgentRunConfig.callableSkills`

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`guardrail`](whorl/run.md#guardrail-3)

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

Checks each covered step's final text before the client sees it or the
conversation stores it, in the order listed, and writes
`guardrail.evaluated` for every check asked. Absent or empty means no step
is checked and every text streams as it arrives.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`guardrails`](whorl/run.md#guardrails-2)

##### hooks?

```ts
readonly hooks?: ProposalHookRegistry;
```

Pre-assembly hooks, run in declared order before every step's `decide`. Defaults to none.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`hooks`](whorl/run.md#hooks-3)

##### hostContext?

```ts
readonly hostContext?: unknown;
```

The value every tool, hook and guardrail reads as `host` on each turn. Never logged.

##### model

```ts
readonly model: string;
```

The model every step calls, unless [stepSettings](whorl/run.md#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`model`](whorl/run.md#model-9)

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

The model settings every step uses, unless [stepSettings](whorl/run.md#stepsettings-3) picks others for that step.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`modelSettings`](whorl/run.md#modelsettings-8)

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

Decides what each step's request holds. Defaults to `DEFAULT_POLICY`. A
replay of a run has to use the policy that ran it, or the rebuilt request
will not match the recorded one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`policy`](whorl/run.md#policy-2)

##### renderer

```ts
readonly renderer: Renderer;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`renderer`](whorl/run.md#renderer-4)

##### replyRetries?

```ts
readonly replyRetries?: number;
```

How many times a run may ask the model to write a reply again after it
missed the reply schema, each time with a note that says what was wrong.
Defaults to 0, so the first miss fails the turn. A refusal is never
retried.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`replyRetries`](whorl/run.md#replyretries-2)

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape every step's reply must take, as JSON, unless
[stepSettings](whorl/run.md#stepsettings-3) sets another for a step. Each renderer sends it with
its provider's own field, the step's text reaches clients whole once
checked, and the parsed value comes back as `reply`. A reply that misses
fails the turn with `reply-invalid`, or `reply-refused` when the model
refused. Absent means free text.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`replySchema`](whorl/run.md#replyschema-5)

##### secretHashKey

```ts
readonly secretHashKey: SecretHashKey;
```

##### slots?

```ts
readonly slots?: object;
```

The run's declared slots, if it has any, and the resolvers their `ref` members need.

###### declarations

```ts
readonly declarations: readonly SlotDeclaration[];
```

###### resolvers?

```ts
readonly resolvers?: ResolverRegistry;
```

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`slots`](whorl/run.md#slots-7)

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice for one step. Asked once
per step, after the hooks and before assembly. Absent means every step
runs with `model` and `modelSettings` and says nothing about tool choice.

`resumeTurn` asks the same function for the steps after a suspension, with
a context rebuilt from the log, so a host passes the same function to both.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`stepSettings`](whorl/run.md#stepsettings-3)

##### tools?

```ts
readonly tools?: ToolRegistry;
```

The handlers behind the declarations.

When `assembly.tools` is left out, the registry's declarations are what the
request offers — which is the shape a host wants nine times in ten. Setting
both is for a host that offers a tool it cannot run here, such as a
client-side one.

###### Inherited from

[`TurnRequest`](whorl/run.md#turnrequest).[`tools`](whorl/run.md#tools-10)

***

### ListConversationsOptions

**`Stable`**

Filters, order and paging for listing conversations.

#### Properties

##### after?

```ts
readonly after?: ConversationId;
```

##### limit?

```ts
readonly limit?: number;
```

##### order?

```ts
readonly order?: "activity" | "id";
```

##### principal?

```ts
readonly principal?: string;
```

***

### ListTenantsOptions

**`Stable`**

How to label each tenant. The host supplies the labels.

#### Properties

##### label?

```ts
readonly label?: TenantLabeler;
```

***

### RunListing

**`Stable`**

One run in a list: when it started and ended, its kind, agent and outcome.

#### Extends

- [`RecordedRun`](whorl/eval.md#recordedrun)

#### Extended by

- [`TimelineRun`](#timelinerun)

#### Properties

##### agent?

```ts
readonly agent?: string;
```

Off the run's `run.started`: the agent that ran, when the host named one.

##### endedAt?

```ts
readonly endedAt?: number;
```

##### outcome

```ts
readonly outcome: RunOutcome;
```

###### Inherited from

[`RecordedRun`](whorl/eval.md#recordedrun).[`outcome`](whorl/eval.md#outcome-1)

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-run — a compaction's summarization, a judge. Absent for a conversation's own run.

###### Inherited from

[`RecordedRun`](whorl/eval.md#recordedrun).[`parentRunId`](whorl/eval.md#parentrunid)

##### runId

```ts
readonly runId: RunId;
```

###### Inherited from

[`RecordedRun`](whorl/eval.md#recordedrun).[`runId`](whorl/eval.md#runid)

##### runKind?

```ts
readonly runKind?: string;
```

Off the run's `run.started`: `conversation` or `eval`.

##### startedAt?

```ts
readonly startedAt?: number;
```

***

### RunLogLine

**`Stable`**

One line about a run, for a terminal.

#### Properties

##### at

```ts
readonly at: number;
```

When it happened, from the event itself, in epoch milliseconds.

##### level

```ts
readonly level: "error" | "warn" | "info";
```

`error` for a failed run, model call or tool call. `warn` for something
that slows or changes a run, such as a retry. `info` for the rest.

##### text

```ts
readonly text: string;
```

The line, with no time and no newline.

***

### TenantListing

**`Stable`**

One tenant in a list, with the host's label and when it was last active.

#### Properties

##### label?

```ts
readonly label?: string;
```

What the host calls this tenant, when it told us. Never derived here.

##### lastActivity?

```ts
readonly lastActivity?: number;
```

When anything in the tenant last changed: the newest event across its
conversations. Lets a screen with several tenants open on the one that
was just used. Absent for a tenant with no conversation events.

##### tenantId

```ts
readonly tenantId: TenantId;
```

***

### TimelineRun

**`Stable`**

One run in a conversation timeline, with the report the dev tools show for it.

#### Extends

- [`RunListing`](#runlisting)

#### Properties

##### agent?

```ts
readonly agent?: string;
```

Off the run's `run.started`: the agent that ran, when the host named one.

###### Inherited from

[`RunListing`](#runlisting).[`agent`](#agent-4)

##### endedAt?

```ts
readonly endedAt?: number;
```

###### Inherited from

[`RunListing`](#runlisting).[`endedAt`](#endedat)

##### headNodeId?

```ts
readonly headNodeId?: string;
```

The message this run read from — the `headNodeId` its first
`context.assembled` recorded. It is what ties a run to a place in the
tree without guessing from timestamps.

##### metrics

```ts
readonly metrics: MetricsTotals;
```

What this run spent: its tokens and, under a price sheet, its cost. It
counts the run's own model calls and leaves out the runs inside it, such
as a compaction, because each of those has a line of its own.

##### modelCalls

```ts
readonly modelCalls: number;
```

##### outcome

```ts
readonly outcome: RunOutcome;
```

###### Inherited from

[`RunListing`](#runlisting).[`outcome`](#outcome)

##### parentRunId?

```ts
readonly parentRunId?: RunId;
```

Set on a sub-run — a compaction's summarization, a judge. Absent for a conversation's own run.

###### Inherited from

[`RunListing`](#runlisting).[`parentRunId`](#parentrunid)

##### runId

```ts
readonly runId: RunId;
```

###### Inherited from

[`RunListing`](#runlisting).[`runId`](#runid)

##### runKind?

```ts
readonly runKind?: string;
```

Off the run's `run.started`: `conversation` or `eval`.

###### Inherited from

[`RunListing`](#runlisting).[`runKind`](#runkind)

##### sequence

```ts
readonly sequence: number;
```

Which run this is, counting from 1 in the order the conversation recorded
them. A run id says nothing to a reader; "run 3" does, and it stays the
same number whichever branch is being looked at.

##### startedAt?

```ts
readonly startedAt?: number;
```

###### Inherited from

[`RunListing`](#runlisting).[`startedAt`](#startedat)

##### stepCount

```ts
readonly stepCount: number;
```

##### toolCalls

```ts
readonly toolCalls: number;
```

## Type Aliases

### TenantLabeler

```ts
type TenantLabeler = (tenantId) => string | undefined | Promise<string | undefined>;
```

**`Stable`**

Names a tenant for a person reading the dev tools. The host owns the mapping
from a tenant id to whatever it stands for, so only the host can write this.
`undefined` leaves the tenant with its id alone.

#### Parameters

##### tenantId

[`TenantId`](whorl/events.md#tenantid)

#### Returns

`string` \| `undefined` \| `Promise`\<`string` \| `undefined`\>

## Functions

### createDevtoolsServer()

```ts
function createDevtoolsServer(options): DevtoolsServer;
```

**`Stable`**

Creates the dev tools HTTP server. It serves the web UI and the JSON routes
the UI and the CLI share.

#### Parameters

##### options

[`DevtoolsServerOptions`](#devtoolsserveroptions)

#### Returns

[`DevtoolsServer`](#devtoolsserver)

***

### listConversations()

```ts
function listConversations(
   driver, 
   tenantId, 
   options?
): Promise<readonly ConversationListing[]>;
```

**`Stable`**

Most recently active first, unless `order: 'id'` asks for a page instead.
One page of the driver's own listing, so it stops at the driver's limit (100
by default). searchConversations reads the whole tenant and filters it.

#### Parameters

##### driver

[`StorageDriver`](whorl/log.md#storagedriver)

##### tenantId

[`TenantId`](whorl/events.md#tenantid)

##### options?

[`ListConversationsOptions`](#listconversationsoptions) = `{}`

#### Returns

`Promise`\<readonly [`ConversationListing`](#conversationlisting)[]\>

***

### listTenants()

```ts
function listTenants(driver, options?): Promise<readonly TenantListing[]>;
```

**`Stable`**

Every tenant the driver holds a stream for, in the driver's order (by id),
each with its label from the host and when it was last active. The activity
time comes from the tenant's most recently active conversation, which the
driver already sorts first.

#### Parameters

##### driver

[`StorageDriver`](whorl/log.md#storagedriver)

##### options?

[`ListTenantsOptions`](#listtenantsoptions) = `{}`

#### Returns

`Promise`\<readonly [`TenantListing`](#tenantlisting)[]\>

***

### openDriver()

```ts
function openDriver(options?): SqliteDriver;
```

**`Stable`**

Opens the reference driver on the resolved path. The caller closes it.

#### Parameters

##### options?

[`DatabaseOptions`](#databaseoptions) = `{}`

#### Returns

[`SqliteDriver`](whorl/sqlite.md#sqlitedriver)

***

### runCli()

```ts
function runCli(argv, deps?): Promise<CliResult>;
```

**`Stable`**

Runs one `whorl` command and returns its exit code and output. The command
line binary calls this, and so can a test or a host.

#### Parameters

##### argv

readonly `string`[]

##### deps?

[`CliDeps`](#clideps) = `{}`

#### Returns

`Promise`\<[`CliResult`](#cliresult)\>

## References

### HostRecord

Re-exports [HostRecord](whorl/metrics.md#hostrecord)

***

### HostRecordsProvider

Re-exports [HostRecordsProvider](whorl/metrics.md#hostrecordsprovider)

***

### ReplayResult

Re-exports [ReplayResult](whorl/eval.md#replayresult)

***

### RunAddress

Re-exports [RunAddress](whorl/eval.md#runaddress)

***

### RunTaint

Re-exports [RunTaint](whorl/eval.md#runtaint)
