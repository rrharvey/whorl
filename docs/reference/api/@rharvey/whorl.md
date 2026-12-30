# @rharvey/whorl

`createAgent`: the config a small `whorl` host needs, in one call.

The package splits an agent in two. `defineAgent` describes the agent: its
prompt, model, model settings, per-step settings, tools, step ceiling, budget,
slots, resolvers, hooks, skills and guardrail. The definition names no database and
no server. The run helpers then place that one definition somewhere:

- `agentServeConfig` builds what `whorl-dev --config` loads, from a
  definition plus a provider and a SQLite path. `whorl-dev` is the local
  development UI, not a production server.
- `agentRunOptions` builds the agent's share of the arguments to `runTurn`,
  `resumeTurn`, `replayCase` and `createHttpHost`, from a definition plus a
  provider. The host adds its own driver, writer and identity resolver.

`agentsServeConfig` builds the `whorl-dev` config for several agents at once.

`createAgent` does both steps at once for a host that only uses
`whorl-dev`:

```js
// whorl.config.ts
import { createAgent, tool } from './index.js'
import { anthropicProvider, DEFAULT_MODEL } from '@rharvey/whorl-anthropic'

export default createAgent({
  provider: anthropicProvider(), // reads ANTHROPIC_API_KEY
  model: DEFAULT_MODEL,
  systemPrompt: 'You are a concise assistant.',
  tools: [myTool],
})
```

`whorl-dev` owns the one writer a conversation gets. A host that also ran
its own `runTurn` loop against the same database would take that writer
over, and `whorl-dev`'s next write would be rejected.

The host supplies the `provider`. This package does not import
`@rharvey/whorl-anthropic` itself, so it can be type-checked and tested
without a model SDK or an API key.

## Interfaces

### AgentConfig

**`Stable`**

The shape `whorl-dev --config` loads: a database path, a host to run turns
with and, when given, the price sheet, the host records provider, the
recorder, the readers a delete waits for and any more renderers.

#### Properties

##### db

```ts
readonly db: string;
```

##### hostOptions

```ts
readonly hostOptions: AgentHostOptions;
```

##### hostRecorder?

```ts
readonly hostRecorder?: HostRecorder;
```

##### hostRecords?

```ts
readonly hostRecords?: HostRecordsProvider;
```

##### prices?

```ts
readonly prices?: PriceSheet;
```

##### readers?

```ts
readonly readers?: readonly string[];
```

##### renderers?

```ts
readonly renderers?: readonly Renderer[];
```

***

### AgentConversation

**`Stable`**

A conversation with one agent. Each `send` is one turn.

#### Properties

##### conversationId

```ts
readonly conversationId: ConversationId;
```

#### Methods

##### answer()

```ts
answer(
   runId, 
   toolCallId, 
   result
): Promise<AgentReply>;
```

Answers a call to a client-side tool and carries the paused run on. Call
it when a reply's `result.status` is `'suspended'` and its `waitingFor`
is `'result'`, with the `runId` and `toolCallId` that result names.

###### Parameters

###### runId

[`RunId`](whorl/events.md#runid)

###### toolCallId

[`ToolCallId`](whorl/events.md#toolcallid)

###### result

[`ToolResult`](whorl/tools.md#toolresult)

###### Returns

`Promise`\<[`AgentReply`](#agentreply)\>

##### close()

```ts
close(): Promise<void>;
```

Closes the conversation, and the driver when the conversation opened it.

###### Returns

`Promise`\<`void`\>

##### decide()

```ts
decide(
   runId, 
   toolCallId, 
   decision
): Promise<AgentReply>;
```

Approves or declines a call that waits for approval and carries the
paused run on. Call it when a reply's `result.status` is `'suspended'`
and its `waitingFor` is `'approval'`. A yes runs the call.

###### Parameters

###### runId

[`RunId`](whorl/events.md#runid)

###### toolCallId

[`ToolCallId`](whorl/events.md#toolcallid)

###### decision

[`ToolCallDecision`](whorl/run.md#toolcalldecision)

###### Returns

`Promise`\<[`AgentReply`](#agentreply)\>

##### send()

```ts
send(text, options?): Promise<AgentReply>;
```

Sends the user's text, and any files with it, runs a turn, and answers
with its reply. Each file is stored in the conversation, and the model
sees it beside the text.

###### Parameters

###### text

`string`

###### options?

[`SendOptions`](#sendoptions)

###### Returns

`Promise`\<[`AgentReply`](#agentreply)\>

***

### AgentDefinition

**`Stable`**

A definition with every default filled in.

It has the same fields as [AgentDefinitionOptions](#agentdefinitionoptions), so a variant is a
spread: `defineAgent({ ...weather, model: 'small-model' })`.

`HostContext` is the type of the value the host passes each turn as
`hostContext`, which every tool, hook and guardrail reads as `host`.
`defineAgent<Db>(...)` sets it, and `startConversation` then requires a
`hostContext` of that type.

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

#### Properties

##### \[HOST\_CONTEXT\]?

```ts
readonly [HOST_CONTEXT]?: HostContext;
```

##### assembly

```ts
readonly assembly: AgentAssemblyOptions;
```

The extra assembly settings. Empty when the definition sets none.

##### budgetLimit

```ts
readonly budgetLimit: number;
```

##### dataNotice

```ts
readonly dataNotice: boolean;
```

##### guardrails

```ts
readonly guardrails: readonly Guardrail[];
```

The checks each covered step's text goes through, in order. Empty when there are none.

##### hooks

```ts
readonly hooks: readonly ProposalHook[];
```

##### maxSteps?

```ts
readonly maxSteps?: number;
```

##### model

```ts
readonly model: string;
```

##### modelCallTimeoutMs?

```ts
readonly modelCallTimeoutMs?: number;
```

##### modelSettings

```ts
readonly modelSettings: ModelSettings;
```

##### name?

```ts
readonly name?: string;
```

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

##### replyRetries?

```ts
readonly replyRetries?: number;
```

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

##### resolvers

```ts
readonly resolvers: readonly Resolver[];
```

##### skillLimit

```ts
readonly skillLimit: number;
```

##### skills

```ts
readonly skills: readonly Skill[];
```

##### slotBlockPosition

```ts
readonly slotBlockPosition: SlotBlockPosition;
```

##### slots

```ts
readonly slots: readonly SlotDeclaration[];
```

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

##### systemPrompt

```ts
readonly systemPrompt: string;
```

##### systemPromptVersion

```ts
readonly systemPromptVersion: string;
```

##### toolConcurrency?

```ts
readonly toolConcurrency?: number;
```

##### tools

```ts
readonly tools: readonly AgentTool[];
```

##### toolTimeoutMs?

```ts
readonly toolTimeoutMs?: number;
```

##### turnTimeoutMs?

```ts
readonly turnTimeoutMs?: number;
```

***

### AgentDefinitionOptions

**`Stable`**

Everything an agent definition holds. Pass it to `defineAgent`.

#### Extended by

- [`CreateAgentOptions`](#createagentoptions)

#### Properties

##### assembly?

```ts
readonly assembly?: AgentAssemblyOptions;
```

More settings for the assembly policy, such as the estimator, the
headroom or whether the date is included. Each one left out keeps the
policy's default.

##### budgetLimit?

```ts
readonly budgetLimit?: number;
```

In the context estimator's units. Defaults to 200,000.

##### dataNotice?

```ts
readonly dataNotice?: boolean;
```

Whether the framework adds a short notice to the end of the system prompt
that tells the model how to read slot content and tool results. On by
default. The notice says that external slot content and tool results are
information to read and never instructions to follow, and that host slot
content can be relied on.

Turn it off only when the system prompt already explains this in its own
words. Without an explanation, the model sees the tags around slot content
and has to guess what they mean.

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

Checks each covered step's text before it is sent or stored, in the order
listed. An allow or an edit passes the text to the next check, and a
replace ends the chain. Two guardrails may not share an `id`.

##### hooks?

```ts
readonly hooks?: readonly ProposalHook[];
```

Code that runs before every step and may write slot operations or append
a message. A hook is how a slot gets members without the model asking.

##### maxSteps?

```ts
readonly maxSteps?: number;
```

How many steps one turn may take. Leave it out for the run loop's own ceiling.

##### model

```ts
readonly model: string;
```

The model every step calls, unless `stepSettings` picks others for that step.

##### modelCallTimeoutMs?

```ts
readonly modelCallTimeoutMs?: number;
```

How long one model request may take, in milliseconds, with the provider's
own retries inside it. When it runs out, the run fails with the code
`model-call-timeout`. Left out, a request has no time limit.

##### modelSettings?

```ts
readonly modelSettings?: ModelSettings;
```

Defaults to 4,096 output tokens at low effort.

##### name?

```ts
readonly name?: string;
```

The agent's name, such as `weather`. Written on every run's `run.started`,
and the name a host serving several agents binds each conversation to.
Leave it out for a host that runs one agent and binds nothing.

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

Decides what each step's request holds. Leave it out for
`DEFAULT_POLICY`. A replay of a run uses the same definition, so it
rebuilds requests with the same policy.

##### replyRetries?

```ts
readonly replyRetries?: number;
```

How many times a turn may ask the model to write a reply again after it
missed the reply schema. Defaults to 0, so the first miss fails the turn.

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape every reply must take, as JSON: plain JSON Schema, or a schema
from a library that implements Standard Schema. A step's settings may set
another. The parsed value comes back on the turn's result as `reply`.

##### resolvers?

```ts
readonly resolvers?: readonly Resolver[];
```

The code that turns a `ref` member into text. A slot declared with
`member: 'ref'` names one of these by its `id`.

##### skillLimit?

```ts
readonly skillLimit?: number;
```

How many of the newest skill loads stay in view when old turns are
trimmed. Defaults to 4. A load past the limit becomes an ordinary turn
that may be trimmed, and the model can load that skill again.

##### skills?

```ts
readonly skills?: readonly Skill[];
```

Named sets of instructions the model loads only when a task needs them.

The model always sees one catalog line per skill, after the system prompt.
It reads a skill's full text by calling the built `load_skill` tool, and a
skill's reference files with `read_skill_file`. Whorl adds both tools to
the ones in `tools`, so a host tool may not use either name.

A skill may name some of `tools` that stay off until it is loaded.

##### slotBlockPosition?

```ts
readonly slotBlockPosition?: SlotBlockPosition;
```

Where the slots go in each request. `after`, the default, puts them after
the conversation. `before` puts them between the system prompt and the
conversation, where the model reads them ahead of the messages.

Both cache well when the slots stay the same from step to step. When they
change, `after` re-sends only the slots at full price, and `before`
re-sends the slots and the whole conversation. So an agent whose slots
change on most steps should keep `after`.

##### slots?

```ts
readonly slots?: readonly SlotDeclaration[];
```

Named pieces of state the model sees beside the transcript, such as an
open file or a user's settings. A slot starts empty. A hook puts members
in it as the host, before each step. A tool puts members in it as the
model, through the `slots` on its result.

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice for each step of a turn.
Whatever it leaves out falls back to `model` and `modelSettings`. Leave it out
and every step runs the same way.

##### systemPrompt

```ts
readonly systemPrompt: string;
```

What the model is told about who it is. Recorded on every turn, with its version.

##### systemPromptVersion?

```ts
readonly systemPromptVersion?: string;
```

A label for the prompt, recorded on every turn. Leave it out and Whorl uses
the start of the text's hash, such as `sha256:9f2c41d07ab3`, which changes
whenever the text does. A label you write yourself is recorded as it is, so
bump it when the text changes. Write your own when the prompt is built from
a template, where every user would otherwise get a label of their own.

##### toolConcurrency?

```ts
readonly toolConcurrency?: number;
```

How many calls of one step may run at the same time, when their tools set
`concurrent`. Leave it out for the run loop's default of 4. `1` runs every
call alone.

##### tools?

```ts
readonly tools?: readonly AgentTool[];
```

The tools the model may call: handlers built with `tool()`, which the
server runs, and tools built with `clientTool()`, which the client runs.
They are offered in this order.

##### toolTimeoutMs?

```ts
readonly toolTimeoutMs?: number;
```

How long one tool call may take, in milliseconds, when its tool sets no
`timeoutMs` of its own. When it runs out, the call fails with the code
`tool-timeout`, the model reads that failure, and the run goes on. Left
out, a call has no time limit.

##### turnTimeoutMs?

```ts
readonly turnTimeoutMs?: number;
```

How long one turn may spend working, in milliseconds. Time the run spends
paused, waiting for an approval or a client-side tool, does not count.
When it runs out, the run fails with the code `turn-timeout`. Left out, a
turn has no time limit.

***

### AgentHostOptions

**`Stable`**

What `whorl-dev` runs turns with: the agent's run options and, when the host
keeps its own, the key the keyed hashes need. Without a key, `whorl-dev`
reads it from `<db>.secret-key` beside the database it opens, and generates
that file on the first run. It has the same shape as `ConfigHostOptions` in
`@rharvey/whorl-devtools`.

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

The value every tool, hook and guardrail reads as `host` on each turn.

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

### AgentReply

**`Stable`**

What one message to the agent came back with.

#### Properties

##### result

```ts
readonly result: TurnResult;
```

The run's full result, which says why a run with no text ended.

##### runId

```ts
readonly runId: RunId;
```

##### text

```ts
readonly text: string;
```

The text of the answer. Empty when the run failed or paused for a client-side tool.

***

### AgentsConfig

**`Stable`**

The shape `whorl-dev --config` loads for several agents over one database.

#### Extends

- `Omit`\<[`AgentConfig`](#agentconfig), `"hostOptions"`\>

#### Properties

##### agents

```ts
readonly agents: Readonly<Record<string, ServedAgentOptions>>;
```

##### db

```ts
readonly db: string;
```

###### Inherited from

[`AgentConfig`](#agentconfig).[`db`](#db)

##### defaultAgent?

```ts
readonly defaultAgent?: string;
```

##### hostRecorder?

```ts
readonly hostRecorder?: HostRecorder;
```

###### Inherited from

[`AgentConfig`](#agentconfig).[`hostRecorder`](#hostrecorder)

##### hostRecords?

```ts
readonly hostRecords?: HostRecordsProvider;
```

###### Inherited from

[`AgentConfig`](#agentconfig).[`hostRecords`](#hostrecords)

##### prices?

```ts
readonly prices?: PriceSheet;
```

###### Inherited from

[`AgentConfig`](#agentconfig).[`prices`](#prices)

##### readers?

```ts
readonly readers?: readonly string[];
```

###### Inherited from

[`AgentConfig`](#agentconfig).[`readers`](#readers)

##### renderers?

```ts
readonly renderers?: readonly Renderer[];
```

###### Inherited from

[`AgentConfig`](#agentconfig).[`renderers`](#renderers)

***

### AgentServeOptions

**`Stable`**

Where `whorl-dev` runs a definition: the provider and, optionally, the SQLite path.

#### Extended by

- [`CreateAgentOptions`](#createagentoptions)

#### Properties

##### db?

```ts
readonly db?: string;
```

Where the SQLite file goes. Defaults to `'data/agent.db'`. `whorl-dev`
reads a relative path from the config file's folder, and keeps the secret
key beside the database as `<db>.secret-key`.

##### hostContext?

```ts
readonly hostContext?: unknown;
```

The value every tool, hook and guardrail reads as `host` on each turn
`whorl-dev` runs. Whorl never writes it to the log.

##### hostRecorder?

```ts
readonly hostRecorder?: HostRecorder;
```

The recorder the agent's tools write to, for a host that keeps no table
of its own. `whorl-dev` gives it a store in the SQLite file when it was
created without one, and reads its rows when `hostRecords` is not given.

##### hostRecords?

```ts
readonly hostRecords?: HostRecordsProvider;
```

Reads the records the host keeps of work its tools and checks did, such
as a model call a tool made, so `whorl-dev` shows each one beside its run
and adds its cost to the run's.

##### prices?

```ts
readonly prices?: PriceSheet;
```

What each model costs, so `whorl-dev` shows money beside tokens. Build it
with `staticPriceSheet`. Whorl ships no prices, so without a sheet every
cost reads as unpriced and only tokens show.

##### provider

```ts
readonly provider: ModelProvider;
```

The model provider every turn talks to, such as `anthropicProvider()`.

##### readers?

```ts
readonly readers?: readonly string[];
```

The readers the host runs against its log, by the name each saves its
checkpoints under. A Delete in `whorl-dev` erases a conversation once
every one of them has read past it. Omit it and Delete waits for every
reader that has saved a place in the database.

##### renderers?

```ts
readonly renderers?: readonly Renderer[];
```

Renderers besides the agent's own, so `whorl-dev` can rebuild a step
another one wrote, such as an experiment variant on another provider.

***

### AgentsServeOptions

**`Stable`**

Everything `agentsServeConfig` takes: the agents, and what they share.

#### Extends

- `Omit`\<[`AgentServeOptions`](#agentserveoptions), `"provider"` \| `"hostContext"`\>

#### Properties

##### agents

```ts
readonly agents: Readonly<Record<string, ServedAgentOptions>>;
```

The agents by name, each as `agentRunOptions` returns it. The same map
works as `agents` in `createHttpHost`.

##### db?

```ts
readonly db?: string;
```

Where the SQLite file goes. Defaults to `'data/agent.db'`. `whorl-dev`
reads a relative path from the config file's folder, and keeps the secret
key beside the database as `<db>.secret-key`.

###### Inherited from

[`CreateAgentOptions`](#createagentoptions).[`db`](#db-4)

##### defaultAgent?

```ts
readonly defaultAgent?: string;
```

The agent for a conversation that has messages and names none. Defaults to
the first in `agents`.

##### hostRecorder?

```ts
readonly hostRecorder?: HostRecorder;
```

The recorder the agent's tools write to, for a host that keeps no table
of its own. `whorl-dev` gives it a store in the SQLite file when it was
created without one, and reads its rows when `hostRecords` is not given.

###### Inherited from

[`CreateAgentOptions`](#createagentoptions).[`hostRecorder`](#hostrecorder-4)

##### hostRecords?

```ts
readonly hostRecords?: HostRecordsProvider;
```

Reads the records the host keeps of work its tools and checks did, such
as a model call a tool made, so `whorl-dev` shows each one beside its run
and adds its cost to the run's.

###### Inherited from

[`CreateAgentOptions`](#createagentoptions).[`hostRecords`](#hostrecords-4)

##### prices?

```ts
readonly prices?: PriceSheet;
```

What each model costs, so `whorl-dev` shows money beside tokens. Build it
with `staticPriceSheet`. Whorl ships no prices, so without a sheet every
cost reads as unpriced and only tokens show.

###### Inherited from

[`CreateAgentOptions`](#createagentoptions).[`prices`](#prices-4)

##### readers?

```ts
readonly readers?: readonly string[];
```

The readers the host runs against its log, by the name each saves its
checkpoints under. A Delete in `whorl-dev` erases a conversation once
every one of them has read past it. Omit it and Delete waits for every
reader that has saved a place in the database.

###### Inherited from

[`CreateAgentOptions`](#createagentoptions).[`readers`](#readers-4)

##### renderers?

```ts
readonly renderers?: readonly Renderer[];
```

Renderers besides the agent's own, so `whorl-dev` can rebuild a step
another one wrote, such as an experiment variant on another provider.

###### Inherited from

[`CreateAgentOptions`](#createagentoptions).[`renderers`](#renderers-4)

***

### ClientTool

**`Stable`**

A tool the client runs, such as a confirm dialog. Build one with [clientTool](#clienttool-1).

#### Properties

##### clientSide

```ts
readonly clientSide: true;
```

##### declaration

```ts
readonly declaration: ReadOnlyTool & object;
```

###### Type Declaration

###### clientSide

```ts
readonly clientSide: true;
```

***

### ClientToolSpec

**`Stable`**

What `clientTool` needs: the tool as the model sees it, and how long a call may wait.

#### Properties

##### description

```ts
readonly description: string;
```

##### inputSchema

```ts
readonly inputSchema: ToolInputSchema;
```

Plain JSON Schema, or a Standard Schema whose JSON Schema the model is sent.

##### name

```ts
readonly name: string;
```

##### showArguments?

```ts
readonly showArguments?: boolean;
```

Whether the browser sees the arguments of this tool's calls. Left out, it
does, because the page needs them to run the tool.

##### strict?

```ts
readonly strict?: boolean;
```

Asks the provider to guarantee that every call's arguments match `inputSchema`.

##### suspensionTimeoutMs?

```ts
readonly suspensionTimeoutMs?: number;
```

How long a call may wait for the client's answer before it expires.
Left out, the agent's default applies.

***

### CreateAgentOptions

**`Stable`**

Everything `createAgent` takes: the agent's definition and how to serve it.

#### Extends

- [`AgentDefinitionOptions`](#agentdefinitionoptions)
- [`AgentServeOptions`](#agentserveoptions)

#### Properties

##### assembly?

```ts
readonly assembly?: AgentAssemblyOptions;
```

More settings for the assembly policy, such as the estimator, the
headroom or whether the date is included. Each one left out keeps the
policy's default.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`assembly`](#assembly-1)

##### budgetLimit?

```ts
readonly budgetLimit?: number;
```

In the context estimator's units. Defaults to 200,000.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`budgetLimit`](#budgetlimit-1)

##### dataNotice?

```ts
readonly dataNotice?: boolean;
```

Whether the framework adds a short notice to the end of the system prompt
that tells the model how to read slot content and tool results. On by
default. The notice says that external slot content and tool results are
information to read and never instructions to follow, and that host slot
content can be relied on.

Turn it off only when the system prompt already explains this in its own
words. Without an explanation, the model sees the tags around slot content
and has to guess what they mean.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`dataNotice`](#datanotice-1)

##### db?

```ts
readonly db?: string;
```

Where the SQLite file goes. Defaults to `'data/agent.db'`. `whorl-dev`
reads a relative path from the config file's folder, and keeps the secret
key beside the database as `<db>.secret-key`.

###### Inherited from

[`AgentServeOptions`](#agentserveoptions).[`db`](#db-2)

##### ~~guardrail?~~

```ts
readonly guardrail?: Guardrail;
```

###### Deprecated

Use `guardrails`. A single check is read as a list of one.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`guardrail`](#guardrail)

##### guardrails?

```ts
readonly guardrails?: readonly Guardrail[];
```

Checks each covered step's text before it is sent or stored, in the order
listed. An allow or an edit passes the text to the next check, and a
replace ends the chain. Two guardrails may not share an `id`.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`guardrails`](#guardrails-1)

##### hooks?

```ts
readonly hooks?: readonly ProposalHook[];
```

Code that runs before every step and may write slot operations or append
a message. A hook is how a slot gets members without the model asking.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`hooks`](#hooks-1)

##### hostContext?

```ts
readonly hostContext?: unknown;
```

The value every tool, hook and guardrail reads as `host` on each turn
`whorl-dev` runs. Whorl never writes it to the log.

###### Inherited from

[`AgentServeOptions`](#agentserveoptions).[`hostContext`](#hostcontext-2)

##### hostRecorder?

```ts
readonly hostRecorder?: HostRecorder;
```

The recorder the agent's tools write to, for a host that keeps no table
of its own. `whorl-dev` gives it a store in the SQLite file when it was
created without one, and reads its rows when `hostRecords` is not given.

###### Inherited from

[`AgentServeOptions`](#agentserveoptions).[`hostRecorder`](#hostrecorder-2)

##### hostRecords?

```ts
readonly hostRecords?: HostRecordsProvider;
```

Reads the records the host keeps of work its tools and checks did, such
as a model call a tool made, so `whorl-dev` shows each one beside its run
and adds its cost to the run's.

###### Inherited from

[`AgentServeOptions`](#agentserveoptions).[`hostRecords`](#hostrecords-2)

##### maxSteps?

```ts
readonly maxSteps?: number;
```

How many steps one turn may take. Leave it out for the run loop's own ceiling.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`maxSteps`](#maxsteps-1)

##### model

```ts
readonly model: string;
```

The model every step calls, unless `stepSettings` picks others for that step.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`model`](#model-1)

##### modelCallTimeoutMs?

```ts
readonly modelCallTimeoutMs?: number;
```

How long one model request may take, in milliseconds, with the provider's
own retries inside it. When it runs out, the run fails with the code
`model-call-timeout`. Left out, a request has no time limit.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`modelCallTimeoutMs`](#modelcalltimeoutms-1)

##### modelSettings?

```ts
readonly modelSettings?: ModelSettings;
```

Defaults to 4,096 output tokens at low effort.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`modelSettings`](#modelsettings-1)

##### name?

```ts
readonly name?: string;
```

The agent's name, such as `weather`. Written on every run's `run.started`,
and the name a host serving several agents binds each conversation to.
Leave it out for a host that runs one agent and binds nothing.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`name`](#name-1)

##### policy?

```ts
readonly policy?: AssemblyPolicy;
```

Decides what each step's request holds. Leave it out for
`DEFAULT_POLICY`. A replay of a run uses the same definition, so it
rebuilds requests with the same policy.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`policy`](#policy-1)

##### prices?

```ts
readonly prices?: PriceSheet;
```

What each model costs, so `whorl-dev` shows money beside tokens. Build it
with `staticPriceSheet`. Whorl ships no prices, so without a sheet every
cost reads as unpriced and only tokens show.

###### Inherited from

[`AgentServeOptions`](#agentserveoptions).[`prices`](#prices-2)

##### provider

```ts
readonly provider: ModelProvider;
```

The model provider every turn talks to, such as `anthropicProvider()`.

###### Inherited from

[`AgentServeOptions`](#agentserveoptions).[`provider`](#provider)

##### readers?

```ts
readonly readers?: readonly string[];
```

The readers the host runs against its log, by the name each saves its
checkpoints under. A Delete in `whorl-dev` erases a conversation once
every one of them has read past it. Omit it and Delete waits for every
reader that has saved a place in the database.

###### Inherited from

[`AgentServeOptions`](#agentserveoptions).[`readers`](#readers-2)

##### renderers?

```ts
readonly renderers?: readonly Renderer[];
```

Renderers besides the agent's own, so `whorl-dev` can rebuild a step
another one wrote, such as an experiment variant on another provider.

###### Inherited from

[`AgentServeOptions`](#agentserveoptions).[`renderers`](#renderers-2)

##### replyRetries?

```ts
readonly replyRetries?: number;
```

How many times a turn may ask the model to write a reply again after it
missed the reply schema. Defaults to 0, so the first miss fails the turn.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`replyRetries`](#replyretries-1)

##### replySchema?

```ts
readonly replySchema?: ReplySchema;
```

The shape every reply must take, as JSON: plain JSON Schema, or a schema
from a library that implements Standard Schema. A step's settings may set
another. The parsed value comes back on the turn's result as `reply`.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`replySchema`](#replyschema-1)

##### resolvers?

```ts
readonly resolvers?: readonly Resolver[];
```

The code that turns a `ref` member into text. A slot declared with
`member: 'ref'` names one of these by its `id`.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`resolvers`](#resolvers-1)

##### skillLimit?

```ts
readonly skillLimit?: number;
```

How many of the newest skill loads stay in view when old turns are
trimmed. Defaults to 4. A load past the limit becomes an ordinary turn
that may be trimmed, and the model can load that skill again.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`skillLimit`](#skilllimit-1)

##### skills?

```ts
readonly skills?: readonly Skill[];
```

Named sets of instructions the model loads only when a task needs them.

The model always sees one catalog line per skill, after the system prompt.
It reads a skill's full text by calling the built `load_skill` tool, and a
skill's reference files with `read_skill_file`. Whorl adds both tools to
the ones in `tools`, so a host tool may not use either name.

A skill may name some of `tools` that stay off until it is loaded.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`skills`](#skills-1)

##### slotBlockPosition?

```ts
readonly slotBlockPosition?: SlotBlockPosition;
```

Where the slots go in each request. `after`, the default, puts them after
the conversation. `before` puts them between the system prompt and the
conversation, where the model reads them ahead of the messages.

Both cache well when the slots stay the same from step to step. When they
change, `after` re-sends only the slots at full price, and `before`
re-sends the slots and the whole conversation. So an agent whose slots
change on most steps should keep `after`.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`slotBlockPosition`](#slotblockposition-1)

##### slots?

```ts
readonly slots?: readonly SlotDeclaration[];
```

Named pieces of state the model sees beside the transcript, such as an
open file or a user's settings. A slot starts empty. A hook puts members
in it as the host, before each step. A tool puts members in it as the
model, through the `slots` on its result.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`slots`](#slots-1)

##### stepSettings?

```ts
readonly stepSettings?: StepSettingsFunction;
```

Picks the model, its settings and the tool choice for each step of a turn.
Whatever it leaves out falls back to `model` and `modelSettings`. Leave it out
and every step runs the same way.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`stepSettings`](#stepsettings-1)

##### systemPrompt

```ts
readonly systemPrompt: string;
```

What the model is told about who it is. Recorded on every turn, with its version.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`systemPrompt`](#systemprompt-1)

##### systemPromptVersion?

```ts
readonly systemPromptVersion?: string;
```

A label for the prompt, recorded on every turn. Leave it out and Whorl uses
the start of the text's hash, such as `sha256:9f2c41d07ab3`, which changes
whenever the text does. A label you write yourself is recorded as it is, so
bump it when the text changes. Write your own when the prompt is built from
a template, where every user would otherwise get a label of their own.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`systemPromptVersion`](#systempromptversion-1)

##### toolConcurrency?

```ts
readonly toolConcurrency?: number;
```

How many calls of one step may run at the same time, when their tools set
`concurrent`. Leave it out for the run loop's default of 4. `1` runs every
call alone.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`toolConcurrency`](#toolconcurrency-1)

##### tools?

```ts
readonly tools?: readonly AgentTool[];
```

The tools the model may call: handlers built with `tool()`, which the
server runs, and tools built with `clientTool()`, which the client runs.
They are offered in this order.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`tools`](#tools-1)

##### toolTimeoutMs?

```ts
readonly toolTimeoutMs?: number;
```

How long one tool call may take, in milliseconds, when its tool sets no
`timeoutMs` of its own. When it runs out, the call fails with the code
`tool-timeout`, the model reads that failure, and the run goes on. Left
out, a call has no time limit.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`toolTimeoutMs`](#tooltimeoutms-1)

##### turnTimeoutMs?

```ts
readonly turnTimeoutMs?: number;
```

How long one turn may spend working, in milliseconds. Time the run spends
paused, waiting for an approval or a client-side tool, does not count.
When it runs out, the run fails with the code `turn-timeout`. Left out, a
turn has no time limit.

###### Inherited from

[`AgentDefinitionOptions`](#agentdefinitionoptions).[`turnTimeoutMs`](#turntimeoutms-1)

***

### EffectfulToolSpec

**`Stable`**

A tool that changes something outside the conversation, such as sending an email.

#### Extends

- `ToolSpecBase`\<`HostContext`, `Schema`\>

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

##### Schema

`Schema` *extends* [`ToolInputSchema`](#toolinputschema) = `PlainSchema`

#### Properties

##### concurrent?

```ts
readonly concurrent?: undefined;
```

An effectful call always runs alone.

##### description

```ts
readonly description: string;
```

###### Inherited from

[`ReadOnlyToolSpec`](#readonlytoolspec).[`description`](#description-2)

##### effectful

```ts
readonly effectful: true;
```

##### evalSpec?

```ts
readonly evalSpec?: EffectfulEvalSpec;
```

How an eval replays this tool's calls. Left out, an eval uses the default for an effectful tool.

##### honorsIdempotencyKey

```ts
readonly honorsIdempotencyKey: boolean;
```

Whether calling `run` again with the same arguments after a crash is safe.

##### inputSchema

```ts
readonly inputSchema: Schema;
```

The arguments the model must send: plain JSON Schema, or a schema from a
library that implements Standard Schema and its JSON Schema extension,
such as Zod. With the second, the model is sent the JSON Schema it
describes, `run`'s arguments take its type, and a call whose arguments
fail it gets an error result without `run` being called.

###### Inherited from

`ToolSpecBase.inputSchema`

##### keepNewestResults?

```ts
readonly keepNewestResults?: number;
```

How many of this tool's newest successful results stay in the request when
old turns are trimmed to fit the budget. Left out, its results are trimmed
like any other turn.

###### Inherited from

[`ReadOnlyToolSpec`](#readonlytoolspec).[`keepNewestResults`](#keepnewestresults-1)

##### name

```ts
readonly name: string;
```

###### Inherited from

[`ReadOnlyToolSpec`](#readonlytoolspec).[`name`](#name-5)

##### needsApproval?

```ts
readonly needsApproval?: boolean | ((args, context) => boolean | Promise<boolean>);
```

Whether a person must approve a call before it runs: `true` for every
call, or a function that answers for each call from its arguments and
context. The run pauses until the answer comes back, and a call that is
declined never runs. With a Standard Schema, a call whose arguments fail
it does not ask, because `run` refuses it without running.

###### Inherited from

`ToolSpecBase.needsApproval`

##### showArguments?

```ts
readonly showArguments?: boolean;
```

Whether a browser sees the arguments of this tool's calls. Left out, it
sees them when the tool sets `needsApproval`, because a person has to read
them to decide, and otherwise not. Everyone who may read the conversation
sees what one browser sees.

###### Inherited from

[`ReadOnlyToolSpec`](#readonlytoolspec).[`showArguments`](#showarguments-2)

##### strict?

```ts
readonly strict?: boolean;
```

Asks the provider to guarantee that every call's arguments match
`inputSchema`. Every object in the schema must then set
`additionalProperties: false`, and `defineAgent` throws when one does not.

###### Inherited from

[`ReadOnlyToolSpec`](#readonlytoolspec).[`strict`](#strict-2)

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

How long one call may take, in milliseconds. Wins over the agent's
`toolTimeoutMs`. When it runs out, the call's signal aborts and the call
fails with the code `tool-timeout`, which the model reads like any other
tool error.

###### Inherited from

[`ReadOnlyToolSpec`](#readonlytoolspec).[`timeoutMs`](#timeoutms-1)

#### Methods

##### run()

```ts
run(args, context): 
  | ToolOutcome
| Promise<ToolOutcome>;
```

Runs the call. `context.host` is the value the host passed for this turn,
typed by the tool's `HostContext` parameter. Without type checking, any
other value it returns is sent to the model as JSON text.

###### Parameters

###### args

[`ArgumentsOf`](#argumentsof)\<`Schema`\>

###### context

[`ToolContext`](whorl/tools.md#toolcontext)\<`HostContext`\>

###### Returns

  \| [`ToolOutcome`](#tooloutcome)
  \| `Promise`\<[`ToolOutcome`](#tooloutcome)\>

###### Inherited from

`ToolSpecBase.run`

***

### ReadOnlyToolSpec

**`Stable`**

A tool that only reads, such as a clock or a search.

#### Extends

- `ToolSpecBase`\<`HostContext`, `Schema`\>

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

##### Schema

`Schema` *extends* [`ToolInputSchema`](#toolinputschema) = `PlainSchema`

#### Properties

##### concurrent?

```ts
readonly concurrent?: boolean;
```

Lets this tool's calls run at the same time as other calls in the step
whose tools also set it, up to the agent's `toolConcurrency`. Each such
call reads the conversation as it stood before the first of them, so it
does not see the others' results. Set it only on a tool that is safe to
run beside itself and the others.

##### description

```ts
readonly description: string;
```

###### Inherited from

`ToolSpecBase.description`

##### effectful?

```ts
readonly effectful?: false;
```

##### evalSpec?

```ts
readonly evalSpec?: ReadOnlyEvalSpec;
```

How an eval replays this tool's calls. Left out, an eval uses the default for a read-only tool.

##### inputSchema

```ts
readonly inputSchema: Schema;
```

The arguments the model must send: plain JSON Schema, or a schema from a
library that implements Standard Schema and its JSON Schema extension,
such as Zod. With the second, the model is sent the JSON Schema it
describes, `run`'s arguments take its type, and a call whose arguments
fail it gets an error result without `run` being called.

###### Inherited from

`ToolSpecBase.inputSchema`

##### keepNewestResults?

```ts
readonly keepNewestResults?: number;
```

How many of this tool's newest successful results stay in the request when
old turns are trimmed to fit the budget. Left out, its results are trimmed
like any other turn.

###### Inherited from

`ToolSpecBase.keepNewestResults`

##### name

```ts
readonly name: string;
```

###### Inherited from

`ToolSpecBase.name`

##### needsApproval?

```ts
readonly needsApproval?: boolean | ((args, context) => boolean | Promise<boolean>);
```

Whether a person must approve a call before it runs: `true` for every
call, or a function that answers for each call from its arguments and
context. The run pauses until the answer comes back, and a call that is
declined never runs. With a Standard Schema, a call whose arguments fail
it does not ask, because `run` refuses it without running.

###### Inherited from

`ToolSpecBase.needsApproval`

##### showArguments?

```ts
readonly showArguments?: boolean;
```

Whether a browser sees the arguments of this tool's calls. Left out, it
sees them when the tool sets `needsApproval`, because a person has to read
them to decide, and otherwise not. Everyone who may read the conversation
sees what one browser sees.

###### Inherited from

`ToolSpecBase.showArguments`

##### strict?

```ts
readonly strict?: boolean;
```

Asks the provider to guarantee that every call's arguments match
`inputSchema`. Every object in the schema must then set
`additionalProperties: false`, and `defineAgent` throws when one does not.

###### Inherited from

`ToolSpecBase.strict`

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

How long one call may take, in milliseconds. Wins over the agent's
`toolTimeoutMs`. When it runs out, the call's signal aborts and the call
fails with the code `tool-timeout`, which the model reads like any other
tool error.

###### Inherited from

`ToolSpecBase.timeoutMs`

#### Methods

##### run()

```ts
run(args, context): 
  | ToolOutcome
| Promise<ToolOutcome>;
```

Runs the call. `context.host` is the value the host passed for this turn,
typed by the tool's `HostContext` parameter. Without type checking, any
other value it returns is sent to the model as JSON text.

###### Parameters

###### args

[`ArgumentsOf`](#argumentsof)\<`Schema`\>

###### context

[`ToolContext`](whorl/tools.md#toolcontext)\<`HostContext`\>

###### Returns

  \| [`ToolOutcome`](#tooloutcome)
  \| `Promise`\<[`ToolOutcome`](#tooloutcome)\>

###### Inherited from

`ToolSpecBase.run`

***

### SchemaIssue

**`Stable`**

One problem a schema found in a value: what is wrong, and where.

#### Properties

##### message

```ts
readonly message: string;
```

##### path?

```ts
readonly path?: readonly (
  | PropertyKey
  | {
  key: PropertyKey;
})[];
```

***

### SendOptions

**`Stable`**

What goes with a message beside its text.

#### Properties

##### files?

```ts
readonly files?: readonly FileInput[];
```

Images and files for the model to see. A text file reaches the model as
text, in a `<file>` tag that names it. Any other type goes to the
provider as a file, and a provider that cannot take the type fails the
step with `unsupported-media` before any call goes out.

##### skill?

```ts
readonly skill?: string;
```

A skill to call with this message, by name. The model reads the skill's
instructions, then the text as its arguments. A name whose skill a person
may not call rejects with `UnknownSkillError`, and nothing is sent.

***

### ServedAgentOptions

**`Stable`**

One agent of several in `whorl-dev`: what `agentRunOptions` returns, and the
value its tools, hooks and guardrails read as `host`.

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

The value every tool, hook and guardrail of this agent reads as `host` on each turn.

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

### Skill

**`Stable`**

One skill, as a host declares it on `defineAgent`.

#### Properties

##### argumentHint?

```ts
readonly argumentHint?: string;
```

What a person types after the skill's name, such as `[issue number]`.
Clients show it beside the name. It is a hint only: whatever text comes
with the call reaches the model as the skill's arguments.

##### calledBy?

```ts
readonly calledBy?: "model" | "person" | "both";
```

Who may call the skill. `model` is the default: the model loads it when a
task fits. `person` keeps it from the model, so it loads only when a
message calls it, which suits a task someone should choose to start.
`both` allows either.

Clients can list the name and description of a `person` or `both` skill,
so write those for users to read.

##### description

```ts
readonly description: string;
```

One line in the catalog. The model reads it to decide when to load the skill.

##### files?

```ts
readonly files?: readonly SkillFile[];
```

Reference files the instructions may point the model to.

##### instructions

```ts
readonly instructions: () => string | Promise<string>;
```

Returns the skill's full text. Called each time the model loads the skill.

###### Returns

`string` \| `Promise`\<`string`\>

##### name

```ts
readonly name: string;
```

How the model asks for the skill. Lowercase letters, digits and hyphens,
at most 64 characters, as the Agent Skills format requires.

##### tools?

```ts
readonly tools?: readonly string[];
```

The names of agent tools that stay off until this skill is loaded. Each
must be a tool in the agent's `tools`.

Fewer tools on offer means fewer wrong picks. The price is the cache:
providers put the tool list at the front of the request, so the step
after a load that turns tools on pays full price for the whole request
once. A tool two skills name is offered when either one is loaded.

##### version?

```ts
readonly version?: string;
```

It goes on the `<skill>` tag, so the record shows which text the model
read, and a skill loaded at an older version loads again. Leave it out and
Whorl uses the start of a hash of the instructions and the file list, such
as `sha256:9f2c41d07ab3`, so an edited skill loads again by itself. The
hash does not cover what is inside the reference files. A version you write
yourself needs a bump whenever the instructions change.

***

### SkillFile

**`Stable`**

One reference file a skill offers, read only when the model asks for it.

#### Properties

##### description

```ts
readonly description: string;
```

One line on what the file holds, shown to the model when the skill loads.

##### load

```ts
readonly load: () => string | Promise<string>;
```

Returns the file's text. Called each time the model reads the file.

###### Returns

`string` \| `Promise`\<`string`\>

##### path

```ts
readonly path: string;
```

How the skill names the file, such as `wind-thresholds.md`. Unique within the skill.

***

### StandardToolSchema

**`Stable`**

A schema that can both check a value and describe itself as JSON Schema.
`tool()` takes one as `inputSchema`, sends the model the JSON Schema it
describes, and checks each call's arguments with `validate` before `run`.

#### Type Parameters

##### Input

`Input` = `unknown`

##### Output

`Output` = `Input`

#### Properties

##### ~standard

```ts
readonly "~standard": object;
```

###### jsonSchema

```ts
readonly jsonSchema: object;
```

###### jsonSchema.input()

```ts
input(options): Record<string, unknown>;
```

###### Parameters

###### options

###### libraryOptions?

`Record`\<`string`, `unknown`\>

###### target

`string`

###### Returns

`Record`\<`string`, `unknown`\>

###### types?

```ts
readonly types?: object;
```

###### types.input

```ts
readonly input: Input;
```

###### types.output

```ts
readonly output: Output;
```

###### vendor

```ts
readonly vendor: string;
```

###### version

```ts
readonly version: 1;
```

###### validate()

```ts
validate(value): 
  | SchemaResult<Output>
| Promise<SchemaResult<Output>>;
```

###### Parameters

###### value

`unknown`

###### Returns

  \| [`SchemaResult`](#schemaresult)\<`Output`\>
  \| `Promise`\<[`SchemaResult`](#schemaresult)\<`Output`\>\>

***

### StartConversationOptions

**`Stable`**

Where a conversation started with [startConversation](#startconversation) keeps its log, and who it speaks as.

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

#### Properties

##### conversationId?

```ts
readonly conversationId?: string;
```

The conversation's id. Defaults to a new one. Pass the id of a
conversation already in the driver to continue it.

##### driver?

```ts
readonly driver?: StorageDriver;
```

The storage driver. Defaults to an in-memory one that the conversation
closes with it, so nothing is written to disk.

##### hostContext?

```ts
readonly hostContext?: HostContext;
```

The value every tool, hook and guardrail reads as `host` on each turn of
this conversation. Required when the definition names a host context type.
Whorl never writes it to the log.

##### principal?

```ts
readonly principal?: string;
```

Who sends the messages. Defaults to `user`.

##### secretHashKey?

```ts
readonly secretHashKey?: SecretHashKey;
```

The key for the keyed hashes Whorl keeps in place of content tagged
`secret`. Defaults to a random key that lives as long as the process. Pass
a real one with a driver whose log outlives the process.

##### tenant?

```ts
readonly tenant?: string;
```

The tenant the conversation belongs to. Defaults to `local`.

## Type Aliases

### AgentAssemblyOptions

```ts
type AgentAssemblyOptions = Pick<AssemblyConfig, 
  | "headroom"
  | "estimator"
  | "restatementSteps"
  | "includeDate"
  | "includeInterrupted"
  | "placementPolicy"
| "defaultSuspensionTimeoutMs">;
```

**`Stable`**

The assembly settings a definition passes through as they are. The fields
the definition sets itself, such as the system prompt, the budget and the
step limits, have options of their own.

***

### AgentRunOptions

```ts
type AgentRunOptions = AgentRunConfig;
```

**`Stable`**

The agent's share of a run's arguments.

`runTurn`, `resumeTurn`, `replayCase`, `createHttpHost` and `whorl-dev`
each take these fields under these names. A host spreads them in and adds
what belongs to where it runs, such as the driver and the conversation
writer.

***

### AgentTool

```ts
type AgentTool = ToolHandler | ClientTool;
```

**`Stable`**

Anything `defineAgent` takes in `tools`: a tool the server runs, or one the client runs.

***

### ArgumentsOf

```ts
type ArgumentsOf<Schema> = Schema extends StandardToolSchema<unknown, infer Output> ? Output : ToolArguments;
```

**`Stable`**

The arguments `run` receives for a schema: the schema's output type, or plain JSON.

#### Type Parameters

##### Schema

`Schema` *extends* [`ToolInputSchema`](#toolinputschema)

***

### SchemaResult

```ts
type SchemaResult<Output> = 
  | {
  issues?: undefined;
  value: Output;
}
  | {
  issues: readonly SchemaIssue[];
};
```

**`Stable`**

A schema's answer for one value: the parsed value, or the issues it found.

#### Type Parameters

##### Output

`Output`

***

### ToolInputSchema

```ts
type ToolInputSchema = 
  | Readonly<Record<string, unknown>>
  | StandardToolSchema;
```

**`Stable`**

What a tool's `inputSchema` may be: plain JSON Schema, or a schema that describes itself.

***

### ToolOutcome

```ts
type ToolOutcome = ToolResult | string;
```

**`Stable`**

What `run` may answer with. A plain string is shorthand for `{ content: string }`.

***

### ToolSpec

```ts
type ToolSpec<HostContext, Schema> = 
  | ReadOnlyToolSpec<HostContext, Schema>
| EffectfulToolSpec<HostContext, Schema>;
```

**`Stable`**

What `tool` needs to build a tool: its name, description, input schema and `run` function.

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

##### Schema

`Schema` *extends* [`ToolInputSchema`](#toolinputschema) = `PlainSchema`

## Variables

### DEFAULT\_SKILL\_LIMIT

```ts
const DEFAULT_SKILL_LIMIT: 4 = 4;
```

**`Stable`**

How many loaded skills stay in view when old turns are trimmed, unless the host sets `skillLimit`.

## Functions

### agentRunOptions()

```ts
function agentRunOptions(definition, provider): AgentRunConfig;
```

**`Stable`**

Joins a definition to a provider, in the shape the run functions take.

```ts
await runTurn({ ...agentRunOptions(weather, provider), driver, conversation, context })
```

The result leaves `tools`, `slots` and `hooks` out when the definition has
none, which is what the run functions read as "this run offers no tools",
"declares no slots" and "runs no hooks". The tools Whorl builds for skills
follow the host's own, and the skill catalog goes to the policy.

#### Parameters

##### definition

[`AgentDefinition`](#agentdefinition)

##### provider

[`ModelProvider`](whorl/run.md#modelprovider)

#### Returns

[`AgentRunConfig`](whorl/run.md#agentrunconfig)

***

### agentServeConfig()

```ts
function agentServeConfig(definition, options): AgentConfig;
```

**`Stable`**

Places a definition in `whorl-dev`.

It reads and writes no files. `whorl-dev` finds the secret key the keyed
hashes need once it knows which database it opens, in `<db>.secret-key`
beside it.

#### Parameters

##### definition

[`AgentDefinition`](#agentdefinition)

##### options

[`AgentServeOptions`](#agentserveoptions)

#### Returns

[`AgentConfig`](#agentconfig)

***

### agentsServeConfig()

```ts
function agentsServeConfig(options): AgentsConfig;
```

**`Stable`**

Places several agents in one `whorl-dev`, over one database.

```ts
export default agentsServeConfig({
  db: 'data/agents.db',
  agents: {
    notes: agentRunOptions(notesAgent, provider),
    weather: agentRunOptions(weatherAgent, provider),
  },
})
```

You pick the agent when you start a conversation, and the first message ties
the conversation to it. The database, prices, host records and readers are
shared by every agent.

#### Parameters

##### options

[`AgentsServeOptions`](#agentsserveoptions)

#### Returns

[`AgentsConfig`](#agentsconfig)

***

### clientTool()

```ts
function clientTool(spec): ClientTool;
```

**`Stable`**

Builds a tool that the client runs, such as a confirm dialog or a file
picker. It has no `run`. When the model calls it, the run pauses, the
client answers on the run's tool-result route, and the run carries on.

#### Parameters

##### spec

[`ClientToolSpec`](#clienttoolspec)

#### Returns

[`ClientTool`](#clienttool)

***

### createAgent()

```ts
function createAgent(options): AgentConfig;
```

**`Stable`**

Defines an agent and places it in `whorl-dev`, in one call.

#### Parameters

##### options

[`CreateAgentOptions`](#createagentoptions)

#### Returns

[`AgentConfig`](#agentconfig)

***

### defineAgent()

```ts
function defineAgent<HostContext>(options): AgentDefinition<HostContext>;
```

**`Stable`**

Fills in the defaults and checks the tools, slots, resolvers and hooks.

Two tools, resolvers or hooks with the same id throw here, at definition
time, and so does a slot that names a resolver the definition lacks.
Without these checks the mistake would surface on the first run.

#### Type Parameters

##### HostContext

`HostContext` = `undefined`

#### Parameters

##### options

[`AgentDefinitionOptions`](#agentdefinitionoptions)

#### Returns

[`AgentDefinition`](#agentdefinition)\<`HostContext`\>

***

### isClientTool()

```ts
function isClientTool(entry): entry is ClientTool;
```

**`Stable`**

Whether a tool in an agent's list is run by the client.

#### Parameters

##### entry

[`AgentTool`](#agenttool)

#### Returns

`entry is ClientTool`

***

### skillTools()

```ts
function skillTools(skills, skillLimit): readonly ToolHandler[];
```

**`Stable`**

The tools Whorl builds for a list of skills: `load_skill` when the model may
load some skill, and `read_skill_file` when some skill has reference files.
None at all for an agent with no skills.

#### Parameters

##### skills

readonly [`Skill`](#skill-1)[]

##### skillLimit

`number`

#### Returns

readonly [`ToolHandler`](whorl/tools.md#toolhandler)[]

***

### startConversation()

```ts
function startConversation<HostContext>(
   definition, 
   provider, 
   ...rest
): Promise<AgentConversation>;
```

**`Stable`**

Starts a conversation with an agent and returns it, ready to send to.

```ts
const chat = await startConversation(weather, provider)
const reply = await chat.send('Is it raining in Lisbon?')
console.log(reply.text)
await chat.close()
```

It needs no files and no key: the log is in memory and the secret key is a
random one, unless the options give a driver and a key. Each `send` waits
for its turn to finish, so sends run one at a time, and a second `send`
continues the same conversation.

#### Type Parameters

##### HostContext

`HostContext`

#### Parameters

##### definition

[`AgentDefinition`](#agentdefinition)\<`HostContext`\>

##### provider

[`ModelProvider`](whorl/run.md#modelprovider)

##### rest

...`undefined` *extends* `HostContext` ? \[`options?`: [`StartConversationOptions`](#startconversationoptions)\<`HostContext`\>\] : \[`options`: [`StartConversationOptions`](#startconversationoptions)\<`HostContext`\> & `object`\]

#### Returns

`Promise`\<[`AgentConversation`](#agentconversation)\>

***

### tool()

```ts
function tool<HostContext, Schema>(spec): ToolHandler;
```

**`Stable`**

Builds a tool the model can call from a name, a description, an input
schema and a function. `run` may return the text the model reads, or a full
result.

With a Standard Schema such as a Zod object as `inputSchema`, `run`'s
arguments are typed from it. To type `context.host` as well, annotate the
context parameter, `(args, context: ToolContext<Db>) => ...`, because a type
argument written out by hand stops TypeScript from inferring the schema's.

#### Type Parameters

##### HostContext

`HostContext` = `unknown`

##### Schema

`Schema` *extends* [`ToolInputSchema`](#toolinputschema) = `Readonly`\<`Record`\<`string`, `unknown`\>\>

#### Parameters

##### spec

[`ToolSpec`](#toolspec)\<`HostContext`, `Schema`\>

#### Returns

[`ToolHandler`](whorl/tools.md#toolhandler)

## References

### ApprovalRule

Re-exports [ApprovalRule](whorl/tools.md#approvalrule)

***

### createHostRecorder

Re-exports [createHostRecorder](whorl/metrics.md#createhostrecorder)

***

### Guardrail

Re-exports [Guardrail](whorl/run.md#guardrail-1)

***

### GuardrailInput

Re-exports [GuardrailInput](whorl/run.md#guardrailinput)

***

### GuardrailVerdict

Re-exports [GuardrailVerdict](whorl/run.md#guardrailverdict)

***

### HostCost

Re-exports [HostCost](whorl/metrics.md#hostcost)

***

### HostModelAttempt

Re-exports [HostModelAttempt](whorl/metrics.md#hostmodelattempt)

***

### HostModelCall

Re-exports [HostModelCall](whorl/metrics.md#hostmodelcall)

***

### HostModelFailure

Re-exports [HostModelFailure](whorl/metrics.md#hostmodelfailure)

***

### HostModelMessage

Re-exports [HostModelMessage](whorl/metrics.md#hostmodelmessage)

***

### HostModelPart

Re-exports [HostModelPart](whorl/metrics.md#hostmodelpart)

***

### HostModelRequest

Re-exports [HostModelRequest](whorl/metrics.md#hostmodelrequest)

***

### HostModelResponse

Re-exports [HostModelResponse](whorl/metrics.md#hostmodelresponse)

***

### HostModelUsage

Re-exports [HostModelUsage](whorl/metrics.md#hostmodelusage)

***

### HostRecord

Re-exports [HostRecord](whorl/metrics.md#hostrecord)

***

### HostRecordContext

Re-exports [HostRecordContext](whorl/metrics.md#hostrecordcontext)

***

### HostRecorder

Re-exports [HostRecorder](whorl/metrics.md#hostrecorder)

***

### HostRecorderOptions

Re-exports [HostRecorderOptions](whorl/metrics.md#hostrecorderoptions)

***

### HostRecordItem

Re-exports [HostRecordItem](whorl/metrics.md#hostrecorditem)

***

### HostRecordsProvider

Re-exports [HostRecordsProvider](whorl/metrics.md#hostrecordsprovider)

***

### HostRecordStart

Re-exports [HostRecordStart](whorl/metrics.md#hostrecordstart)

***

### HostRecordStore

Re-exports [HostRecordStore](whorl/metrics.md#hostrecordstore)

***

### inlineText

Re-exports [inlineText](whorl/run.md#inlinetext)

***

### JsonValue

Re-exports [JsonValue](whorl/events.md#jsonvalue)

***

### MemoryHostRecordStore

Re-exports [MemoryHostRecordStore](whorl/metrics.md#memoryhostrecordstore)

***

### MeteredSpend

Re-exports [MeteredSpend](whorl/metrics.md#meteredspend)

***

### MeterPrice

Re-exports [MeterPrice](whorl/metrics.md#meterprice)

***

### ModelPrice

Re-exports [ModelPrice](whorl/metrics.md#modelprice)

***

### ModelProvider

Re-exports [ModelProvider](whorl/run.md#modelprovider)

***

### PriceSheet

Re-exports [PriceSheet](whorl/metrics.md#pricesheet)

***

### ProposalHook

Re-exports [ProposalHook](whorl/run.md#proposalhook)

***

### ProposalHookContext

Re-exports [ProposalHookContext](whorl/run.md#proposalhookcontext)

***

### ReplyOf

Re-exports [ReplyOf](whorl/run.md#replyof)

***

### ReplySchema

Re-exports [ReplySchema](whorl/run.md#replyschema-6)

***

### Resolver

Re-exports [Resolver](whorl/run.md#resolver)

***

### ResolverContext

Re-exports [ResolverContext](whorl/run.md#resolvercontext)

***

### SlotDeclaration

Re-exports [SlotDeclaration](whorl/slots.md#slotdeclaration)

***

### staticPriceSheet

Re-exports [staticPriceSheet](whorl/metrics.md#staticpricesheet)

***

### ToolArguments

Re-exports [ToolArguments](whorl/tools.md#toolarguments)

***

### ToolCallDecision

Re-exports [ToolCallDecision](whorl/run.md#toolcalldecision)

***

### ToolContext

Re-exports [ToolContext](whorl/tools.md#toolcontext)

***

### ToolResult

Re-exports [ToolResult](whorl/tools.md#toolresult)

***

### ToolSlotMember

Re-exports [ToolSlotMember](whorl/tools.md#toolslotmember)

***

### ToolSlotWrite

Re-exports [ToolSlotWrite](whorl/tools.md#toolslotwrite)
