# @rrharvey/whorl-agent API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-agent.md) has the full comments.

- type `AgentAssemblyOptions`: The assembly settings a definition passes through as they are.
- interface `AgentConfig`: The shape `whorl-dev --config` loads: a database path, a host to run turns with and, when given, the price sheet, the host records provider, the recorder, the readers a delete waits for and any more renderers.
- interface `AgentConversation`: A conversation with one agent.
- interface `AgentDefinition`: A definition with every default filled in.
- interface `AgentDefinitionOptions`: Everything an agent definition holds.
- interface `AgentHostOptions`: What `whorl-dev` runs turns with: the agent's run options and, when the host keeps its own, the key the keyed hashes need.
- interface `AgentProvider`: The model provider a run talks to.
- interface `AgentReply`: What one message to the agent came back with.
- function `agentRunOptions(definition: AgentDefinition, provider: AgentProvider): AgentRunOptions`: Joins a definition to a provider, in the shape the run functions take.
- type `AgentRunOptions`: The agent's share of a run's arguments.
- function `agentServeConfig(definition: AgentDefinition, options: AgentServeOptions): AgentConfig`: Places a definition in `whorl-dev`.
- interface `AgentServeOptions`: Where `whorl-dev` runs a definition: the provider and, optionally, the SQLite path.
- type `AgentTool`: Anything `defineAgent` takes in `tools`: a tool the server runs, or one the client runs.
- type `ArgumentsOf`: The arguments `run` receives for a schema: the schema's output type, or plain JSON.
- function `clientTool(spec: ClientToolSpec): ClientTool`: Builds a tool that the client runs, such as a confirm dialog or a file picker.
- interface `ClientTool`: A tool the client runs, such as a confirm dialog.
- interface `ClientToolSpec`: What `clientTool` needs: the tool as the model sees it, and how long a call may wait.
- function `createAgent(options: CreateAgentOptions): AgentConfig`: Defines an agent and places it in `whorl-dev`, in one call.
- interface `CreateAgentOptions`: Everything an agent definition holds.
- re-export `createHostRecorder`
- const `DEFAULT_SKILL_LIMIT: 4`: How many loaded skills stay in view when old turns are trimmed, unless the host sets `skillLimit`.
- function `defineAgent(options: AgentDefinitionOptions): AgentDefinition<HostContext>`: Fills in the defaults and checks the tools, slots, resolvers and hooks.
- interface `EffectfulToolSpec`: A tool that changes something outside the conversation, such as sending an email.
- re-export `HostCost`
- re-export `HostModelUsage`
- re-export `HostRecord`
- re-export `HostRecordContext`
- re-export `HostRecorder`
- re-export `HostRecorderOptions`
- re-export `HostRecordItem`
- re-export `HostRecordsProvider`
- re-export `HostRecordStart`
- re-export `HostRecordStore`
- function `isClientTool(entry: AgentTool): entry is ClientTool`: Whether a tool in an agent's list is run by the client.
- re-export `MemoryHostRecordStore`
- re-export `MeteredSpend`
- re-export `MeterPrice`
- re-export `ModelPrice`
- re-export `PriceSheet`
- interface `ReadOnlyToolSpec`: A tool that only reads, such as a clock or a search.
- interface `SchemaIssue`: One problem a schema found in a value: what is wrong, and where.
- type `SchemaResult`: A schema's answer for one value: the parsed value, or the issues it found.
- interface `Skill`: One skill, as a host declares it on `defineAgent`.
- interface `SkillFile`: One reference file a skill offers, read only when the model asks for it.
- function `skillTools(skills: readonly Skill[], skillLimit: number): readonly ToolHandler[]`: The tools Whorl builds for a list of skills: `load_skill`, and `read_skill_file` when some skill has reference files.
- interface `StandardToolSchema`: A schema that can both check a value and describe itself as JSON Schema.
- function `startConversation(definition: AgentDefinition<HostContext>, provider: AgentProvider, rest: undefined extends HostContext ? [options?: StartConversationOptions<HostContext>] : [options: StartConversationOptions<HostContext> & { hostContext: HostContext }]): Promise<AgentConversation>`: Starts a conversation with an agent and returns it, ready to send to.
- interface `StartConversationOptions`: Where a conversation started with startConversation keeps its log, and who it speaks as.
- re-export `staticPriceSheet`
- function `tool(spec: ToolSpec<HostContext, Schema>): ToolHandler`: Builds a tool the model can call from a name, a description, an input schema and a function.
- re-export `ToolArguments`
- re-export `ToolContext`
- type `ToolInputSchema`: What a tool's `inputSchema` may be: plain JSON Schema, or a schema that describes itself.
- type `ToolOutcome`: What `run` may answer with.
- re-export `ToolResult`
- re-export `ToolSlotMember`
- re-export `ToolSlotWrite`
- type `ToolSpec`: What `tool` needs to build a tool: its name, description, input schema and `run` function.
