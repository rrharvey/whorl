# @rharvey/whorl API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rharvey/whorl.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- type `AgentAssemblyOptions`: The assembly settings a definition passes through as they are.
- interface `AgentConfig`: The shape `whorl-dev --config` loads: a database path, a host to run turns with and, when given, the price sheet, the host records provider, the recorder, the readers a delete waits for and any more renderers.
- interface `AgentConversation`: A conversation with one agent.
- interface `AgentDefinition`: A definition with every default filled in.
- interface `AgentDefinitionOptions`: Everything an agent definition holds.
- interface `AgentHostOptions`: What `whorl-dev` runs turns with: the agent's run options and, when the host keeps its own, the key the keyed hashes need.
- interface `AgentReply`: What one message to the agent came back with.
- function `agentRunOptions(definition: AgentDefinition, provider: ModelProvider): AgentRunConfig`: Joins a definition to a provider, in the shape the run functions take.
- type `AgentRunOptions`: The agent's share of a run's arguments.
- interface `AgentsConfig`: The shape `whorl-dev --config` loads for several agents over one database.
- function `agentServeConfig(definition: AgentDefinition, options: AgentServeOptions): AgentConfig`: Places a definition in `whorl-dev`.
- interface `AgentServeOptions`: Where `whorl-dev` runs a definition: the provider and, optionally, the SQLite path.
- function `agentsServeConfig(options: AgentsServeOptions): AgentsConfig`: Places several agents in one `whorl-dev`, over one database.
- interface `AgentsServeOptions`: Everything `agentsServeConfig` takes: the agents, and what they share.
- type `AgentTool`: Anything `defineAgent` takes in `tools`: a tool the server runs, or one the client runs.
- re-export `ApprovalRule`
- type `ArgumentsOf`: The arguments `run` receives for a schema: the schema's output type, or plain JSON.
- function `clientTool(spec: ClientToolSpec): ClientTool`: Builds a tool that the client runs, such as a confirm dialog or a file picker.
- interface `ClientTool`: A tool the client runs, such as a confirm dialog.
- interface `ClientToolSpec`: What `clientTool` needs: the tool as the model sees it, and how long a call may wait.
- function `createAgent(options: CreateAgentOptions): AgentConfig`: Defines an agent and places it in `whorl-dev`, in one call.
- interface `CreateAgentOptions`: Everything `createAgent` takes: the agent's definition and how to serve it.
- re-export `createHostRecorder`
- const `DEFAULT_SKILL_LIMIT: 4`: How many loaded skills stay in view when old turns are trimmed, unless the host sets `skillLimit`.
- function `defineAgent(options: AgentDefinitionOptions): AgentDefinition<HostContext>`: Fills in the defaults and checks the tools, slots, resolvers and hooks.
- interface `EffectfulToolSpec`: A tool that changes something outside the conversation, such as sending an email.
- re-export `Guardrail`
- re-export `GuardrailInput`
- re-export `GuardrailVerdict`
- re-export `HostCost`
- re-export `HostModelAttempt`
- re-export `HostModelCall`
- re-export `HostModelFailure`
- re-export `HostModelMessage`
- re-export `HostModelPart`
- re-export `HostModelRequest`
- re-export `HostModelResponse`
- re-export `HostModelUsage`
- re-export `HostRecord`
- re-export `HostRecordContext`
- re-export `HostRecorder`
- re-export `HostRecorderOptions`
- re-export `HostRecordItem`
- re-export `HostRecordsProvider`
- re-export `HostRecordStart`
- re-export `HostRecordStore`
- re-export `inlineText`
- function `isClientTool(entry: AgentTool): entry is ClientTool`: Whether a tool in an agent's list is run by the client.
- re-export `JsonValue`
- re-export `MemoryHostRecordStore`
- re-export `MeteredSpend`
- re-export `MeterPrice`
- re-export `ModelPrice`
- re-export `ModelProvider`
- re-export `PriceSheet`
- re-export `ProposalHook`
- re-export `ProposalHookContext`
- interface `ReadOnlyToolSpec`: A tool that only reads, such as a clock or a search.
- re-export `ReplyOf`
- re-export `ReplySchema`
- re-export `Resolver`
- re-export `ResolverContext`
- interface `SchemaIssue`: One problem a schema found in a value: what is wrong, and where.
- type `SchemaResult`: A schema's answer for one value: the parsed value, or the issues it found.
- interface `SendOptions`: What goes with a message beside its text.
- interface `ServedAgentOptions`: One agent of several in `whorl-dev`: what `agentRunOptions` returns, and the value its tools, hooks and guardrails read as `host`.
- interface `Skill`: One skill, as a host declares it on `defineAgent`.
- interface `SkillFile`: One reference file a skill offers, read only when the model asks for it.
- function `skillTools(skills: readonly Skill[], skillLimit: number): readonly ToolHandler[]`: The tools Whorl builds for a list of skills: `load_skill` when the model may load some skill, and `read_skill_file` when some skill has reference files.
- re-export `SlotDeclaration`
- interface `StandardToolSchema`: A schema that can both check a value and describe itself as JSON Schema.
- function `startConversation(definition: AgentDefinition<HostContext>, provider: ModelProvider, rest: undefined extends HostContext ? [options?: StartConversationOptions<HostContext>] : [options: StartConversationOptions<HostContext> & { hostContext: HostContext }]): Promise<AgentConversation>`: Starts a conversation with an agent and returns it, ready to send to.
- interface `StartConversationOptions`: Where a conversation started with startConversation keeps its log, and who it speaks as.
- re-export `staticPriceSheet`
- function `tool(spec: ToolSpec<HostContext, Schema>): ToolHandler`: Builds a tool the model can call from a name, a description, an input schema and a function.
- re-export `ToolArguments`
- re-export `ToolCallDecision`
- re-export `ToolContext`
- type `ToolInputSchema`: What a tool's `inputSchema` may be: plain JSON Schema, or a schema that describes itself.
- type `ToolOutcome`: What `run` may answer with.
- re-export `ToolResult`
- re-export `ToolSlotMember`
- re-export `ToolSlotWrite`
- type `ToolSpec`: What `tool` needs to build a tool: its name, description, input schema and `run` function.

## @rharvey/whorl/events

Stable. Imported from `@rharvey/whorl/events`. The [reference page](../../docs/reference/api/@rharvey/whorl/events.md) has the full comments.

- type `ContentHash`: `<algorithm>:<digest>` — `sha256:9f86d081…`.
- type `ContentPart`: One piece of content on an event: inline bytes, a reference to a stored blob, or a dropped secret.
- function `conversationId(value: string): ConversationId`: Checks a string and returns it as a conversation id.
- type `ConversationId`: The conversation an event belongs to.
- type `ConversationScopedEvent`: A durable event belonging to a conversation, with no run in flight.
- interface `DroppedContent`: Content thrown away before the event was written.
- type `Durability`: `durable` events go through the durable log.
- type `DurableEvent`: An event the log keeps, on a run's stream or a conversation's.
- const `EVENT_TYPES`: Every event type, grouped by the thing it describes.
- type `EventId`: Unique per event.
- type `Initiator`: The *kind* of actor.
- interface `InlineContent`: Small text carried in the event.
- type `JsonValue`: Any value JSON can hold.
- function `nodeId(value: string): NodeId`: Checks a string and returns it as a message node id.
- type `NodeId`: One node in the append-only conversation tree.
- interface `ParseFailure`: A value that failed to parse, with every problem found.
- type `ParseResult`: The result of parsing a value: the value, or the problems found.
- interface `ParseSuccess`: A value that parsed.
- function `principalId(value: string): PrincipalId`: Rejects anything with an `@` in it.
- type `PrincipalId`: Which actor — a specific user, service account, or API key.
- interface `RefContent`: Content stored as a blob, named by its uri.
- function `runId(value: string): RunId`: Checks a string and returns it as a run id.
- type `RunId`: A single agent run.
- type `RunScopedEvent`: A durable event belonging to a run.
- function `stepId(value: string): StepId`: Checks a string and returns it as a step id.
- type `StepId`: One assembly, one model exchange, and the tool activity that response demanded.
- function `tenantId(value: string): TenantId`: Checks a string and returns it as a tenant id.
- type `TenantId`: The partition key.
- function `toolCallId(value: string): ToolCallId`: Checks a string and returns it as a tool call id.
- type `ToolCallId`: One tool call, from request through outcome.
- function `traceId(value: string): TraceId`: Checks a string and returns it as a trace id.
- type `TraceId`: Spans a whole request, across runs and sub-runs.
- type `TransientEvent`: A token delta, a partial tool argument, or progress.
- function `ulid(atMs: number): string`: Makes a ULID.
- type `WhorlEvent`: Any event, durable or transient.

## @rharvey/whorl/events/advanced

Advanced. Imported from `@rharvey/whorl/events/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/events/advanced.md) has the full comments.

- interface `Actor`: Kind plus principal — used for the actor that resolved a suspended call.
- function `decodeEvent(bytes: Uint8Array): ParseResult<WhorlEvent>`: Reads bytes back into an event, or reports why it could not.
- function `encodeEvent(event: WhorlEvent): Uint8Array`: Turns an event into the bytes the log stores.
- function `eventId(value: string): EventId`: Checks a string and returns it as an event id.
- type `EventStream`: Which stream an event goes on: its run's, its conversation's, or either.
- type `EventType`: The name of any event type in EVENT_TYPES.
- function `isEventType(type: string): type is "run.started" | "run.completed" | "run.failed" | "run.cancelled" | "run.paused" | "run.recovered" | "run.status.changed" | "run.progress" | "step.started" | "step.completed" | "step.failed" | "context.assembled" | "context.compacted" | "context.state.appended" | "context.state.denied" | "model.request.started" | "model.request.retried" | "model.request.abandoned" | "model.response.completed" | "model.response.failed" | "model.output.delta" | "model.reasoning.delta" | "message.appended" | "branch.created" | "path.moved" | "conversation.agent.bound" | "conversation.archived" | "conversation.unarchived" | "conversation.deletion.marked" | "tool.call.requested" | "tool.call.authorized" | "tool.call.denied" | "tool.call.started" | "tool.call.completed" | "tool.call.failed" | "tool.call.expired" | "tool.arguments.delta" | "guardrail.evaluated"`: Whether this build knows the type.

## @rharvey/whorl/tools

Stable. Imported from `@rharvey/whorl/tools`. The [reference page](../../docs/reference/api/@rharvey/whorl/tools.md) has the full comments.

- type `ApprovalRule`: When a call to a tool needs a person's approval: always, or when a function of the call's arguments and context says so.
- interface `EffectfulEvalSpec`: The spec for a tool that changes the world.
- type `EffectfulMissPolicy`: What an effectful tool may do on a miss.
- interface `EffectfulTool`: A tool that changes the world: sends mail, moves money, writes a file.
- interface `EffectfulToolHandler`: A handler for a tool that changes the world, with the matching spec it may carry.
- interface `IdempotencyInput`: Everything the key is derived from, and nothing else.
- function `idempotencyKey(input: IdempotencyInput): string`: `whorl_<32 hex>` — short enough for providers that cap the header, and prefixed so it is recognizable in someone else's logs.
- const `MISS_POLICIES: readonly ["fail", "stub", "simulate", "live"]`: What happens when no tier answered.
- type `MissPolicy`: What a replay does when no recorded call matches.
- type `OfflineEvalSpec`: The spec for a read-only tool that may not run during replay.
- type `OfflineMissPolicy`: What a tool with no `safeToReplayLive` claim may do on a miss.
- interface `ParseFailure`: A parse that found problems, with every problem listed.
- type `ParseResult`: The result of parsing untrusted input: the value, or the list of problems.
- interface `ParseSuccess`: A parse that found no problems, with the checked value.
- function `parseToolDeclaration(value: unknown): ParseResult<ToolDeclaration>`: Checks the shape the runtime reads on every request.
- type `ReadOnlyEvalSpec`: Either read-only spec.
- interface `ReadOnlyTool`: A tool that only reads: a clock, a search, a file read.
- interface `ReadOnlyToolHandler`: A handler for a read-only tool, with the matching spec it may carry.
- type `ReplayableEvalSpec`: The spec for a read-only tool whose source may drift between recording and replay: a search index, a document store.
- function `suspensionTimeoutMs(declared: number | undefined, hostDefault: number | undefined): number`: Three layers, most specific first: the tool's own declaration, then the host's run-wide default, then the framework's.
- type `ToolArguments`: The arguments a tool is called with, after parsing.
- interface `ToolContext`: What a handler is told about the call it is running.
- type `ToolDeclaration`: Two variants rather than one interface with optional fields, so `effectful` narrows: a tool that changes the world must say whether the key is safe to retry, and a tool that does not may not pretend to answer.
- type `ToolEvalSpec`: Three variants rather than one interface with optional fields, so three rules from the eval design are compile errors instead of review comments: an effectful tool may only `fail` or `simulate`, only a tool claiming `safeToReplayLive` may go `live`, and a tool that declares `stub` must say what it stubs with.
- type `ToolHandler`: A union rather than a generic, so the declaration and the spec cannot disagree: an effectful tool may only be registered with an effectful spec.
- interface `ToolPathCall`: One call an assistant message asked for: its id and the tool's name.
- interface `ToolPathMessage`: One message on the path a call was made from, as the conversation tree holds it.
- function `toolRegistry(handlers: readonly ToolHandler[]): ToolRegistry`: Builds a registry, refusing two handlers with the same name, and a strict tool whose schema has an object without `additionalProperties: false`.
- interface `ToolRegistry`: Finds the handler for a tool name, and lists every tool declaration for the request sent to the model.
- interface `ToolResult`: What a tool answers with.
- interface `ToolScope`: Which conversation a call belongs to, and under which tenant.
- type `ToolSlotMember`: A slot's content as a tool hands it over: a value the model reads as it stands, or a pointer the slot's resolver turns into content.
- type `ToolSlotWrite`: One change a tool makes to a slot.

## @rharvey/whorl/tools/advanced

Advanced. Imported from `@rharvey/whorl/tools/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/tools/advanced.md) has the full comments.

- class `ToolError`: A failure with a code worth recording.

## @rharvey/whorl/slots

Stable. Imported from `@rharvey/whorl/slots`. The [reference page](../../docs/reference/api/@rharvey/whorl/slots.md) has the full comments.

- type `FoldedSlotState`: The current contents of one slot, built by replaying its operations in order.
- interface `MemberRenderer`: Host code that turns one member into the text the model sees, instead of the framework's default of showing the member's content as it stands.
- type `OnRemoved`: Framework-owned rendering for a member a removal left behind.
- interface `ParseFailure`: A parse that found problems, with every problem listed.
- type `ParseResult`: The result of parsing untrusted input: the value, or the list of problems.
- function `parseSlotDeclaration(value: unknown): ParseResult<SlotDeclaration>`: Checks a slot's declared config field by field.
- interface `ParseSuccess`: A parse that found no problems, with the checked value.
- interface `RefMemberSlot`: A slot whose members are references a resolver turns into text at assembly.
- interface `RegisterState`: The contents of a register slot, which holds one value at a time.
- interface `RenderableMember`: One member, as a MemberRenderer sees it: what it is showing, and what it is called.
- interface `SetState`: The contents of a set slot, which holds many values, each under its own key.
- interface `SlotBudget`: How many members a `set`-shaped slot may show the model, and which ones leave past that.
- type `SlotDeclaration`: Two variants rather than one interface with an optional `resolver`, so `member` narrows: a slot of references must name the resolver that reads them, and a slot of inline values may not pretend it needs one.
- type `SlotMember`: What a member actually is: a `ref` a resolver reads later, or an inline `value` rendered as recorded.
- type `SlotOperation`: One change to a slot's contents: set, clear, add, or remove.
- type `SlotOrder`: How members are laid out when rendered: in the order they were first added (`insertion`), or by when each was last written (`recency`).
- type `SlotPosition`: Which side of the conversation a slot's members go on in each request.
- type `SlotScope`: Where an operation on this slot may be written.
- type `SlotShape`: Which operations a slot accepts.
- type `SlotTrust`: Who stands behind a slot's content.
- interface `StateAdd`: Set shape: idempotent membership.
- interface `StateClear`: Empties a slot of either shape: a register loses its value, a set loses every member at once.
- interface `StateRemove`: Removes the member stored under `key` from a set slot.
- interface `StateSet`: Register shape: last write on the path wins.
- interface `ValueMemberSlot`: A slot whose members are inline values, rendered as recorded, no resolver.

## @rharvey/whorl/log

Stable. Imported from `@rharvey/whorl/log`. The [reference page](../../docs/reference/api/@rharvey/whorl/log.md) has the full comments.

- type `Appendable`: What an append writes: the bytes, or a function that makes them from the `seq` this append is about to take.
- interface `AppendHandle`: A stream held open for append, under one epoch.
- type `AppendListener`: Told that a stream is durable through `tailSeq`.
- interface `BlobRecord`: Content kept beside the log instead of inside an event, and the hash it is addressed by.
- interface `Checkpoint`: How far one reader has folded one stream.
- interface `ConversationQuery`: Which conversations to list, in what order, and how many.
- interface `ConversationScope`: One conversation, and everything stored under it.
- class `DestroyRacedError`: Thrown when StorageDriver.destroyConversation finds the conversation no longer matches what the caller verified.
- class `LocalLogNotifier`: The in-process implementation, and the default everywhere.
- interface `LogNotifier`: Fan-out for "this stream just grew".
- interface `LogRecord`: One event on its way to disk.
- class `LogWriter`: One writer holds one stream.
- interface `OpenedStream`: What StorageDriver.open hands back.
- interface `OpenOptions`: What a caller can tell the driver when it opens a stream.
- interface `Projection`: A reader that folds the log into records in a store and saves its position as it goes.
- interface `ProjectionBatch`: The records one batch of events produced, with the position to save once they are stored.
- class `ProjectionStoppedError`: Thrown by Projection.waitFor when the projection stopped before reaching the position asked for.
- interface `ProjectionStore`: Where a projection's records go.
- interface `ReaderBehind`: One reader that has not folded one stream to the end yet.
- function `readerLag(driver: StorageDriver, reader: string, stream: StreamId, options: ReaderLagOptions): Promise<ReaderLag>`: Reads one reader's position on one stream, and how far that is from the end.
- interface `ReaderLag`: How far one reader is behind on one stream.
- interface `ReaderLagOptions`: How many records to read at a time while measuring lag.
- type `ReaderRegister`: Which readers destruction waits for.
- interface `ReaderRegistration`: A reader a deletion waits for, by the name it saves its position under.
- type `ReaderState`: Whether a reader's position holds up destruction.
- interface `RecentConversation`: One conversation in a recency listing, and its place in the order.
- interface `RecentConversationsQuery`: Which page of the most recently active conversations to list.
- class `StaleEpochError`: Thrown when a write arrives under a superseded epoch.
- interface `StorageDriver`: Where the log lives.
- class `StreamDestroyedError`: Thrown by StorageDriver.open for a stream whose conversation was destroyed.
- type `StreamEndReason`: Why a subscription stopped without its owner closing it.
- class `StreamHub`: Follows streams for many subscribers at once.
- interface `StreamHubOptions`: How the hub batches reads and how often it polls as a backstop.
- type `StreamId`: Run-scoped events already carry `conversationId`, so a run's stream is named by both together.
- interface `StreamSubscription`: One subscriber's hold on a stream.
- interface `SubscribeOptions`: Where a subscriber starts, and the callbacks that receive records and errors.
- interface `VerifiedTail`: How far a stream reached when the caller checked it, on the way into StorageDriver.destroyConversation.
- interface `WriterOptions`: What openWriter takes beyond what the driver's `open` understands.

## @rharvey/whorl/log/advanced

Advanced. Imported from `@rharvey/whorl/log/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/log/advanced.md) has the full comments.

- interface `AsyncStreamFold`: A fold that sometimes has to wait, such as one that reads a blob before it can say what an event comes to.
- function `blobHash(uri: string): `${string}:${string}` | undefined`: The hash back out of a blob uri, or `undefined` for anything that is not one.
- function `blobUri(hash: `${string}:${string}`): string`: The address of a blob inside its conversation's namespace.
- function `createProjection(config: ProjectionConfig<TRecord>): Projection`: Creates a projection from a fold and a store.
- function `migrationsToRun(migrations: readonly SchemaMigration<Connection>[], found: number, current: number, where: string): readonly SchemaMigration<Connection>[]`: The migrations that take a database at `found` to `current`, in the order they must run.
- function `openWriter(driver: StorageDriver, stream: StreamId, options?: WriterOptions): Promise<LogWriter>`: Opens a stream and returns a writer positioned after its durable tail.
- interface `ProjectionConfig`: What a projection needs: the driver, the shared hub, its store, its name, and how to fold a stream.
- interface `SchemaMigration`: One step that moves a schema from `version - 1` to `version`.
- interface `StreamFold`: One stream's fold.
- function `streamKey(stream: StreamId): string`: A stable string for one stream, for drivers that key rows or name files by it.
- interface `StreamStart`: What a fold is told about the stream it is about to read.
- class `UnreadableRecordError`: A record the fold refused, and the position it stopped at.

## @rharvey/whorl/sqlite

Stable. Imported from `@rharvey/whorl/sqlite`. The [reference page](../../docs/reference/api/@rharvey/whorl/sqlite.md) has the full comments.

- class `SqliteDriver`: A storage driver that keeps the log in one SQLite file.
- interface `SqliteDriverOptions`: Settings for SqliteDriver.

## @rharvey/whorl/sqlite/advanced

Advanced. Imported from `@rharvey/whorl/sqlite/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/sqlite/advanced.md) has the full comments.

- const `DEFAULT_DATABASE_PATH: "data/whorl.db"`: Where a host's log lives unless it says otherwise.

## @rharvey/whorl/memory

Stable. Imported from `@rharvey/whorl/memory`. The [reference page](../../docs/reference/api/@rharvey/whorl/memory.md) has the full comments.

- class `MemoryDriver`: A storage driver that keeps the log in memory, for tests and short-lived tools.

## @rharvey/whorl/conversation

Stable. Imported from `@rharvey/whorl/conversation`. The [reference page](../../docs/reference/api/@rharvey/whorl/conversation.md) has the full comments.

- interface `AgentConversationQuery`: Which conversations to list for one agent.
- interface `AppendMessageCommand`: The normal send: a message under the current head.
- type `ApplyResult`: What a command answers with.
- type `ArchiveResult`: What `archive` and `unarchive` answer with.
- const `BRANCH_CREATED: "branch.created"`: The `branch.created` event type.
- type `BranchCreated`: The `branch.created` event.
- interface `BranchCreatedPayload`: A fork was cut at `fromNodeId`.
- interface `BranchPoint`: Where a fork was cut, and why.
- type `BranchReason`: Why a branch was cut.
- interface `CalledSkill`: A skill a person called with a message.
- interface `CommandContext`: Who is acting and under what trace.
- const `CONVERSATION_AGENT_BOUND: "conversation.agent.bound"`: The `conversation.agent.bound` event type.
- const `CONVERSATION_AGENT_BOUND_VERSION: 1`: Its own constant for the reason CONVERSATION_DELETION_MARKED_VERSION gives: the binding builds no node and moves no head.
- const `CONVERSATION_ARCHIVE_VERSION: 1`: The `v` both archive events write.
- const `CONVERSATION_ARCHIVED: "conversation.archived"`: The `conversation.archived` event type.
- const `CONVERSATION_DELETION_MARKED: "conversation.deletion.marked"`: The `conversation.deletion.marked` event type.
- const `CONVERSATION_DELETION_MARKED_VERSION: 1`: Its own constant rather than a row in TREE_EVENT_VERSIONS, because that table is keyed by `TreeEventType` and this is not a tree event — it builds no node and moves no head.
- const `CONVERSATION_UNARCHIVED: "conversation.unarchived"`: The `conversation.unarchived` event type.
- interface `ConversationAgentBoundPayload`: The conversation belongs to one named agent.
- type `ConversationArchivePayload`: The payload of `conversation.archived` and `conversation.unarchived`: empty.
- class `ConversationDeletedError`: Thrown by ConversationWriter.recordEvent when the conversation has been deleted.
- interface `ConversationDeletionMarkedPayload`: A conversation was deleted.
- interface `ConversationEraser`: Removes one store's rows for a conversation, such as a host recorder's.
- interface `ConversationSummary`: One conversation in a history list.
- interface `ConversationSummaryPage`: One page of a history list.
- interface `ConversationSummaryQuery`: Which conversations to summarize, and which page of them.
- interface `ConversationTree`: The conversation as the log records it: every message node, how they connect, the head, and whether it is archived or marked deleted.
- class `ConversationWriter`: The one writer for a conversation's own stream.
- interface `ConversationWriterOptions`: Settings for a ConversationWriter.
- interface `CreateBranchCommand`: A fork at an older node, plus the first message on it.
- function `currentPath(tree: ConversationTree): readonly MessageNode[]`: The path down to the head.
- type `DeletionReason`: Why a conversation was deleted: a person asked, a retention clock ran out, or an operator acted.
- function `destroyMarkedConversation(request: DestroyRequest): Promise<DestroyOutcome>`: Destroys a deleted conversation if every registered reader has caught up, then calls each eraser.
- type `DestroyOutcome`: Whether a destroy removed the conversation, and the reason when it did not.
- interface `DestroyRequest`: What destroying one marked conversation needs: the driver, the readers to wait for, and the conversation.
- type `ErasedRows`: What one eraser did: how many rows it removed, or why it failed.
- function `findMarkedConversations(query: MarkedConversationQuery): Promise<readonly MarkedConversation[]>`: Every conversation in a tenant that is marked deleted and still stored, longest wait first.
- function `listAgentConversations(driver: StorageDriver, query: AgentConversationQuery): Promise<readonly ConversationId[]>`: A tenant's conversations that belong to one agent, in the order the driver lists them.
- function `listConversationSummaries(driver: StorageDriver, query: ConversationSummaryQuery): Promise<ConversationSummaryPage>`: A page of a tenant's conversations, most recently active first, each with a preview and its dates.
- interface `MarkDeletedCommand`: Deletes the conversation.
- type `MarkDeletedResult`: What MarkDeletedCommand answers with.
- interface `MarkedConversation`: A conversation that was marked deleted and whose bytes are still here.
- interface `MarkedConversationQuery`: Which tenant to list marked conversations for, and how many to ask the driver for at a time.
- const `MESSAGE_APPENDED: "message.appended"`: The `message.appended` event type.
- type `MessageAppended`: A message joined the tree, and the head now points at it.
- interface `MessageDraft`: A message before it has a node id.
- interface `MessageNode`: One message in the conversation tree, with a link to its parent message.
- type `MessageRole`: Who the message came from.
- interface `MovePathCommand`: The head moves and nothing is appended: a rewind, or a switch between branches.
- function `openConversation(driver: StorageDriver, scope: ConversationScope, options: ConversationWriterOptions): Promise<ConversationWriter>`: Opens a conversation for writing and folds its tree.
- const `PATH_MOVED: "path.moved"`: The `path.moved` event type.
- type `PathMoved`: The `path.moved` event.
- interface `PathMovedPayload`: The head moved and nothing was appended: a rewind, or a switch between two branches that both already have messages.
- function `pathTo(tree: ConversationTree, node: NodeId | undefined): readonly MessageNode[]`: The messages from a root down to `node`, oldest first.
- interface `ProviderReasoning`: Signed reasoning the provider hands back and demands back verbatim to continue.
- type `SecretHasher`: Turns the plain hash of content into the keyed hash its tombstone keeps.
- interface `SecretHashKey`: The key Whorl uses to hash a dropped secret, so the hash can be checked later without keeping the secret.
- interface `ToolCall`: One call the model asked for, as it sits on the assistant node that asked.
- const `TREE_EVENT_VERSIONS: Record<TreeEventType, number>`: The `v` each type writes: its payload's schema version, not the envelope's and not the stream's.
- type `TreeEvent`: Any event that changes the conversation tree or the conversation itself.
- type `TreeEventType`: The type name of any TreeEvent.

## @rharvey/whorl/conversation/advanced

Advanced. Imported from `@rharvey/whorl/conversation/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/conversation/advanced.md) has the full comments.

- function `applyEvent(tree: ConversationTree, event: DurableEvent): ConversationTree`: Folds one durable event into the tree, returning the tree it produces.
- function `conversationAgent(driver: StorageDriver, scope: ConversationScope): Promise<string | undefined>`: The agent a conversation is bound to, read off seq 1 of its stream.
- const `EMPTY_TREE: ConversationTree`: The tree of a conversation with no events.
- function `foldStream(driver: StorageDriver, stream: StreamId, through: number, batchSize: number): Promise<ConversationTree>`: Reads a stream from the start and folds it, stopping after `through`.
- function `isAgentName(name: string): boolean`: Whether a host may write this name into the log as an agent's: letters, digits, `.`, `_` and `-`, starting with a letter or digit, at most 64 characters.

## @rharvey/whorl/run

Stable. Imported from `@rharvey/whorl/run`. The [reference page](../../docs/reference/api/@rharvey/whorl/run.md) has the full comments.

- interface `AbandonedRequest`: One request a run stream started and nothing ever answered.
- type `AgentRunConfig`: The part of a turn that describes the agent: who it is, what it calls, what it may do, and what it sees beside the transcript.
- function `appendSlotOperation(conversation: ConversationWriter, declaration: SlotDeclaration, state: FoldedSlotState, attempted: SlotOperation, context: CommandContext, resolvers: ResolverRegistry): Promise<AppendSlotOperationResult>`: Checks one operation against the slot's declaration and its current state, then writes the result either way: a `context.state.appended` event if it's allowed, or a `context.state.denied` event with the reason if it's not.
- type `AppendSlotOperationResult`: Whether a slot operation was applied, and where its event landed in the log.
- interface `AssemblyConfig`: Everything a host can set on the default assembly policy.
- interface `AssemblyInput`: Everything assembly is allowed to read.
- interface `AssemblyPolicy`: Decides which blocks go into the model's context on each step, and in what order.
- interface `Block`: What the decide pass hands the render pass.
- type `BlockRole`: Who a block speaks as in the request sent to the model.
- type `CacheBreakpoint`: Where the payload stops being the same as it will be next step, which is where a provider may cut its cache.
- interface `CallableSkill`: One skill a person may call, as a client is shown it.
- interface `CallableSkills`: The skills a person may call, and how to call them.
- interface `CarryOn`: What recovery needs to carry a run on: everything a turn takes except what RecoverRunsRequest already names, plus a handler for calls whose outcome is unknown.
- interface `CaseSourcedEval`: An eval run built from a written-out case, with no recorded run behind it.
- type `CompactionOutcome`: Whether a compaction wrote its summary, and the summary's node and run when it did.
- interface `CompactionRangeRequest`: Which messages to summarize, and what to ask the summarizing model.
- const `CONTEXT_ASSEMBLED: "context.assembled"`: The `context.assembled` event type.
- const `CONTEXT_COMPACTED: "context.compacted"`: The `context.compacted` event type.
- const `CONTEXT_COMPACTED_VERSION: 1`: The payload version of `context.compacted`.
- const `CONTEXT_STATE_APPENDED: "context.state.appended"`: The `context.state.appended` event type.
- const `CONTEXT_STATE_APPENDED_VERSION: 1`: Separate from RUN_EVENT_VERSIONS, for the same reason TOOL_CALL_EXPIRED_VERSION is.
- const `CONTEXT_STATE_DENIED: "context.state.denied"`: The `context.state.denied` event type.
- const `CONTEXT_STATE_DENIED_VERSION: 1`: The payload version of `context.state.denied`.
- type `ContextAssembled`: The `context.assembled` event.
- interface `ContextAssembledPayload`: The recipe: everything whose output entered the payload, and nothing that would let a reader skip re-deriving it.
- type `ContextCompacted`: The `context.compacted` event.
- interface `ContextCompactedPayload`: What one compaction produced: an ordered, non-overlapping list of ranges a summary now stands in for.
- type `ContextIntegrity`: Whether a step's prompt can be rebuilt from the log to the same bytes, or only its recorded snapshot remains.
- type `ContextStateAppendedPayload`: A slot operation that was allowed and recorded.
- type `ContextStateDeniedPayload`: Same four shapes as ContextStateAppendedPayload, plus a `reason`.
- interface `DanglingCall`: One call the log started and never finished.
- function `dataNotice(kinds: DataNoticeKinds): string | undefined`: The notice that tells the model how to read slot content and tool results, or `undefined` when there is nothing for it to explain.
- interface `DataNoticeKinds`: Which kinds of content the payload may hold, and so which sentences the notice needs.
- interface `Decision`: What an AssemblyPolicy chose for one step: the blocks to send, the rules it bent, and how it got there.
- const `DEFAULT_POLICY: AssemblyPolicy`: Whorl's own assembly policy.
- type `Deviation`: The kinds this build writes.
- type `DroppedToolCallDeviation`: Assembly dropped a tool call that had no result.
- type `DurableRunEvent`: Any durable event a run writes.
- type `DurableStageType`: Every run event type that is saved to the log.
- type `Effort`: How much thinking to spend, named the same way at every provider.
- function `escapeDataTags(text: string): string`: Rewrites the `<` that would start either data tag, or either skill tag, as `&lt;`, and leaves every other character as it was.
- interface `Estimator`: How the policy measures.
- type `EvalProvenance`: Where an eval run came from, so a score can be traced back to the thing that produced it.
- type `EvictedDeviation`: The deviation payloads, written as type aliases rather than interfaces on purpose: only an alias picks up an implicit index signature, and that is what lets one of these be passed where a RecordedDeviation is wanted.
- interface `Failure`: What a `*.failed` payload carries, everywhere.
- interface `FileInput`: A file to send with a message: its bytes, its media type, and the name it goes by.
- interface `FixtureProvenance`: The recorded call that answered a replayed one.
- interface `FulfilledBy`: Where a result came from.
- type `Fulfilment`: How a call was answered.
- interface `FulfilmentRequest`: What the loop tells a fulfiller about the call it is about to answer.
- interface `Guardrail`: A reply check: it reads a step's text before the client sees it, and lets it through, replaces it, or edits it.
- const `GUARDRAIL_EVALUATED: "guardrail.evaluated"`: The `guardrail.evaluated` event type.
- type `GuardrailEvaluated`: The `guardrail.evaluated` event.
- interface `GuardrailEvaluatedPayload`: A host's guardrail checked a step's final text before it was sent or stored.
- type `GuardrailFallback`: What the check does when it cannot retry: the verdict it would have given.
- interface `GuardrailInput`: What a check is told about the text it judges.
- interface `GuardrailNote`: One guardrail's note, as the request carries it.
- interface `GuardrailRetry`: Asks the model to write the step again, with a note from the host.
- interface `GuardrailRetryOutcome`: What the loop did with a guardrail's `retry`.
- type `GuardrailVerdict`: What the check decided.
- function `hasValue(field: Restated<T>): field is RestatedValue<T>`: True when the value is right here, with nothing to fetch and no hop to follow.
- function `inlineText(text: string, tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[], mediaType: string): InlineContent`: An inline text part, measured and hashed.
- function `isStated(field: Restated<T>): field is RestatedBlob | RestatedValue<T>`: True when the field states its value rather than pointing back at a step that did — whether the value is in the event or in a blob beside it.
- type `KeptThroughCompactionDeviation`: A compaction summarized a stretch of the conversation, and the policy kept some nodes from that stretch anyway, right after the summary.
- const `MODEL_OUTPUT_DELTA: "model.output.delta"`: The `model.output.delta` event type.
- const `MODEL_REASONING_DELTA: "model.reasoning.delta"`: The `model.reasoning.delta` event type.
- const `MODEL_REQUEST_ABANDONED: "model.request.abandoned"`: The `model.request.abandoned` event type.
- const `MODEL_REQUEST_RETRIED: "model.request.retried"`: The `model.request.retried` event type.
- const `MODEL_REQUEST_STARTED: "model.request.started"`: The `model.request.started` event type.
- const `MODEL_RESPONSE_COMPLETED: "model.response.completed"`: The `model.response.completed` event type.
- const `MODEL_RESPONSE_FAILED: "model.response.failed"`: The `model.response.failed` event type.
- interface `ModelAdapter`: A callback plus a promise, not an async iterable.
- interface `ModelDelta`: One piece of output as it arrived.
- interface `ModelDeltaPayload`: One piece of streamed output.
- type `ModelOutputDelta`: The `model.output.delta` event.
- interface `ModelProvider`: One model provider as a single value: the renderer that builds its requests and the adapter that sends them.
- type `ModelReasoningDelta`: The `model.reasoning.delta` event.
- type `ModelRequestAbandoned`: The `model.request.abandoned` event.
- type `ModelRequestAbandonedPayload`: A request whose process ended before any response was recorded, closed by recovery in a later process.
- type `ModelRequestRetried`: The `model.request.retried` event.
- interface `ModelRequestRetriedPayload`: One attempt failed with a service-level error and the adapter is trying again.
- type `ModelRequestStarted`: The `model.request.started` event.
- interface `ModelRequestStartedPayload`: The request left.
- interface `ModelResponse`: A whole answer.
- type `ModelResponseCompleted`: The `model.response.completed` event.
- interface `ModelResponseCompletedPayload`: Timing and usage for one response, never cumulative.
- type `ModelResponseFailed`: The `model.response.failed` event.
- interface `ModelResponseFailedPayload`: The stream broke.
- interface `ModelRetryNotice`: One failed attempt the adapter chose to retry.
- interface `ModelSettings`: Model settings, recorded on `context.assembled` as explainability inputs and carried into the request body.
- interface `ModelUsage`: The usage a model call reported, normalized for Whorl, plus the provider's own object.
- interface `NormalizedUsage`: Token counts every provider is expected to report, normalized to one shape so cost and metrics code never has to branch per provider.
- interface `OfferedTool`: The slice of a tool declaration that enters the request.
- interface `PartialResponse`: What arrived before the stream broke.
- type `PauseReason`: What a paused run waits for: a client-side tool's `result`, or an `approval`.
- type `PlacementPolicy`: How a new slot member takes the place of an old one: in the same position, or at the end.
- type `PolicyRecipe`: The recipe fields the policy knows.
- interface `PriorStatement`: What a pointer needs to point back at an earlier full statement.
- interface `PriorStatements`: One entry per restated field, keyed the way the recipe keys them.
- const `PROCESS_ENDED: "process-ended"`: The code a run carries when recovery ends it after its process ended, and the code each of its unfinished calls fails with.
- interface `ProposalHook`: A hook: host code that runs before each step and may propose changes to slots.
- interface `ProposalHookContext`: Everything a hook invocation sees and can do.
- interface `ProposalHookRegistry`: The hooks an agent runs, in order.
- type `ProposalHookSkippedDeviation`: A `bestEffort` pre-assembly hook threw, or was skipped, and the step went on without it rather than failing.
- interface `ProposalHookVersion`: Which pre-assembly hooks ran this step, and which event(s) each one produced.
- interface `ProviderRequest`: The finished request for one model call: the exact bytes sent, plus the model and settings they were built for.
- function `readStatement(driver: StorageDriver, scope: ConversationScope, statement: RestatedBlob | RestatedValue<T>): Promise<T | undefined>`: The value of one full statement, fetching it when it went to a blob.
- function `readStream(driver: StorageDriver, stream: StreamId, through: number, batchSize: number): Promise<readonly DurableEvent[]>`: Reads a stream from `fromSeq` and decodes it, stopping after `through`.
- function `reconcile(runId: RunId, events: readonly DurableEvent[]): RunState`: Folds a run's own events into what resume needs to know.
- type `Reconciliation`: What resume should do about one dangling intent.
- type `RecordedDeviation`: A deviation as it comes back off the log, where the kind may be one this build has never heard of and the fields beside it are whatever a newer producer wrote.
- type `RecordedSlotMember`: What kind of member a recorded slot operation carried: either a reference to something else, or a value included directly.
- interface `RecoveredCall`: One unfinished call in a `run.recovered` event.
- type `RecoveredCallAction`: What recovery did with one call a crash left unfinished.
- interface `RecoveredRun`: One run recovery found left open, and what it did.
- function `recoverRuns(request: RecoverRunsRequest): Promise<readonly RecoveredRun[]>`: Finds every run under the conversation that a crash left open, and ends it or carries it on.
- interface `RecoverRunsRequest`: Settings for `recoverRuns`.
- interface `RenderedData`: Slot content, already wrapped in the tag that marks it as data.
- function `renderedHash(body: Uint8Array): `${string}:${string}``: The hash of the exact provider payload, which is what `renderedHash` on `context.assembled` promises.
- interface `RenderedMedia`: An image or a file the model should see, with its bytes.
- type `RenderedPart`: One piece of a rendered block: text, a tool call, a tool result, structured data, or media.
- interface `RenderedSlot`: One declared slot's active members at assembly time.
- interface `RenderedSlotMember`: One member of a slot, as it was pinned, in the order it was rendered.
- interface `RenderedText`: One part of a block, after the decide pass has resolved it.
- interface `RenderedToolCall`: A call the assistant asked for, on its way back out to the provider.
- interface `RenderedToolResult`: A tool's answer, paired back to the call it answers.
- interface `Renderer`: Pure, and it stays pure.
- interface `RenderInput`: Everything a renderer needs, and nothing that would let it call anyone.
- type `ReplyOf`: The value a reply schema parses a reply into: the Standard Schema's output type, or `unknown` for plain JSON Schema.
- type `ReplySchema`: The shape a step's reply must take: plain JSON Schema, or a schema that implements Standard Schema and its JSON Schema extension, such as one from Zod, Valibot or ArkType.
- function `resolveConfig(config: AssemblyConfig): ResolvedConfig`: Checks an AssemblyConfig, fills in its defaults, and throws a `TypeError` on a value out of range.
- interface `ResolvedConfig`: The same config with every default filled in and no optional keys.
- interface `ResolvedSlot`: One slot with its members resolved to content, ready to render into the model's context.
- interface `ResolvedSlotMember`: One member of a slot, ready to render.
- interface `Resolver`: Turns a reference stored in a slot into the content the model sees.
- interface `ResolverContext`: What a resolver is given beside the reference.
- interface `ResolverRegistry`: Looks a resolver up by the id a slot declaration names.
- type `Restated`: A recipe field as one step records it: its value, a blob holding it, or a pointer to the step that last stated it.
- interface `RestatedBlob`: A full statement whose value went to the conversation's blob store instead of into the event.
- interface `RestatedPointer`: Points back at the event on this stream that last stated the value in full.
- interface `RestatedValue`: A recipe field too big to write on every step.
- interface `RestatementSteps`: How often each restated field is stated in full on steps where it has not changed.
- function `resumeTurn(request: ResumeTurnRequest & { replySchema?: Schema }): Promise<TurnResult<ReplyOf<Schema>>>`: Answers a suspended call and, if the run has more to do, continues it — the same step loop `runTurn` runs, picked up mid-run.
- interface `ResumeTurnRequest`: Everything `runTurn` takes, minus the two fields resuming makes required or meaningless: `runId` (there is no "mint one" case here) and `eval` (what the run is an eval of was written down when it started, and `run.started` is not written again).
- const `RUN_CANCELLED: "run.cancelled"`: The `run.cancelled` event type.
- const `RUN_COMPLETED: "run.completed"`: The `run.completed` event type.
- const `RUN_EVENT_VERSIONS: Record<RunEventType, number>`: The `v` each type writes: its payload's schema version, not the envelope's and not the stream's.
- const `RUN_FAILED: "run.failed"`: The `run.failed` event type.
- const `RUN_PAUSED: "run.paused"`: The `run.paused` event type.
- const `RUN_PROGRESS: "run.progress"`: The `run.progress` event type.
- const `RUN_RECOVERED: "run.recovered"`: The `run.recovered` event type.
- const `RUN_STARTED: "run.started"`: The `run.started` event type.
- const `RUN_STATUS_CHANGED: "run.status.changed"`: The `run.status.changed` event type.
- const `RUN_STATUS_CHANGED_VERSION: 1`: `run.status.changed`'s payload version.
- type `RunCancelled`: The `run.cancelled` event.
- interface `RunCancelledPayload`: Cancelled part-way.
- type `RunCompleted`: The `run.completed` event.
- interface `RunCompletedPayload`: What a `run.completed` event carries.
- type `RunEvent`: Any event a run writes, durable or transient.
- type `RunEventType`: The type name of any event a run writes.
- type `RunFailed`: The `run.failed` event.
- type `RunKind`: What kind of work this run is.
- type `RunPaused`: The `run.paused` event.
- interface `RunPausedPayload`: The run stopped and the process may exit, waiting on a client-side tool.
- type `RunPayload`: The payload a given type carries, read straight off the event union.
- type `RunProgress`: The `run.progress` event.
- interface `RunProgressPayload`: What host code said about the work it is doing for a run: a tool's handler, a hook, a reply check or a resolver.
- type `RunRecovered`: The `run.recovered` event.
- interface `RunRecoveredPayload`: What a `run.recovered` event carries: a later process found the run left open by a process that ended, and either ended it or carried it on.
- interface `RunSourcedEval`: An eval run that re-ran a recorded run.
- type `RunStarted`: The `run.started` event.
- interface `RunStartedPayload`: What a `run.started` event carries.
- interface `RunState`: How far a run got, read back from its log.
- interface `RunStatusChangedPayload`: A run started, paused, or finished — mirrored onto the conversation stream.
- function `runTurn(request: TurnRequest & { replySchema?: Schema }): Promise<TurnResult<ReplyOf<Schema>>>`: Runs steps until the model stops asking for tools.
- class `RunWriter`: Writes the events of one run to the log.
- interface `RunWriterOptions`: Settings for a RunWriter.
- interface `SendOptions`: Callbacks for streamed output and retries, and a signal to cancel the call.
- interface `SkillCatalogEntry`: One line of the catalog: what the model reads to decide whether to load a skill.
- type `SlotBlockPosition`: Whether the slot block renders after the transcript or in front of it.
- type `SlotBudgetEvictedDeviation`: A slot held more members than its declared budget renders, so the oldest ones stayed out of this step's prompt.
- interface `SlotBudgetEviction`: What a slot's declared budget kept out of this step's prompt.
- interface `SlotMemberDrift`: The resolver's fresh output didn't match what was pinned when the member was written.
- type `SlotMemberDriftedDeviation`: A resolver's fresh output didn't match the hash pinned when the member was written.
- interface `Staged`: An event the RunWriter has given a place in the log, with that place as `seq`.
- interface `StageRefs`: Correlation the caller has to supply, because the writer cannot guess it.
- const `STEP_COMPLETED: "step.completed"`: The `step.completed` event type.
- const `STEP_FAILED: "step.failed"`: The `step.failed` event type.
- const `STEP_STARTED: "step.started"`: The `step.started` event type.
- type `StepCompleted`: The `step.completed` event.
- interface `StepContext`: What the function is told about the step it is choosing for.
- type `StepFailed`: The `step.failed` event.
- interface `StepFailedPayload`: The payload of `step.failed`: why the step failed.
- interface `StepSettings`: What a step may set.
- type `StepSettingsFunction`: Called once per step, after the step's pre-assembly hooks and before its assembly.
- type `StepStarted`: The `step.started` event.
- interface `StepStartedPayload`: What a `step.started` event carries.
- type `StopReason`: Why the model stopped.
- interface `Substitution`: A summary that stood in for a range of the transcript.
- type `SynthesizedToolCallDeviation`: Assembly added an error result for a tool call that had none.
- interface `SystemPrompt`: The system prompt text, with a version that is recorded on each `context.assembled` event.
- const `TOOL_ARGUMENTS_DELTA: "tool.arguments.delta"`: The `tool.arguments.delta` event type.
- const `TOOL_CALL_AUTHORIZED: "tool.call.authorized"`: The `tool.call.authorized` event type.
- const `TOOL_CALL_COMPLETED: "tool.call.completed"`: The `tool.call.completed` event type.
- const `TOOL_CALL_DENIED: "tool.call.denied"`: The `tool.call.denied` event type.
- const `TOOL_CALL_EXPIRED: "tool.call.expired"`: The `tool.call.expired` event type.
- const `TOOL_CALL_EXPIRED_VERSION: 1`: `tool.call.expired`'s payload version.
- const `TOOL_CALL_FAILED: "tool.call.failed"`: The `tool.call.failed` event type.
- const `TOOL_CALL_REQUESTED: "tool.call.requested"`: The `tool.call.requested` event type.
- const `TOOL_CALL_STARTED: "tool.call.started"`: The `tool.call.started` event type.
- type `ToolArgumentsDelta`: Tool arguments, as the model streams them.
- type `ToolCallAuthorized`: The `tool.call.authorized` event.
- interface `ToolCallAuthorizedPayload`: A call to a tool that sets `needsApproval` may run.
- interface `ToolCallBatch`: The calls of one step that the loop ran at the same time, because each of their tools set `concurrent`.
- type `ToolCallCompleted`: The `tool.call.completed` event.
- interface `ToolCallCompletedPayload`: The tool answered.
- interface `ToolCallDecision`: A person's answer to a call that waited for approval.
- type `ToolCallDenied`: The call will not run, and nothing was attempted.
- interface `ToolCallExpiredPayload`: A suspended call waited past its timeout.
- type `ToolCallFailed`: The `tool.call.failed` event.
- interface `ToolCallFailedPayload`: The tool threw, timed out, or was cancelled.
- type `ToolCallRequested`: The `tool.call.requested` event.
- interface `ToolCallRequestedPayload`: The model asked for a call.
- type `ToolCallStarted`: The `tool.call.started` event.
- interface `ToolCallStartedPayload`: The record that a tool call is about to run, written to disk before it actually runs.
- type `ToolChoice`: Whether the model may, must, or must not call a tool on this step.
- interface `ToolFulfiller`: Answers tool calls instead of the registry.
- type `TransientRunEvent`: Any transient event a run writes.
- type `TransientRunEventType`: The type name of any transient event a run writes.
- type `TransientSink`: Where transient events go.
- interface `TurnFailed`: A turn that ended without an answer, with the failure code.
- interface `TurnRequest`: What running a turn needs: the driver, the conversation writer, the model, the renderer and the agent's settings.
- type `TurnResult`: How a turn ended: with an answer, with a failure, or paused for a client-side tool.
- interface `TurnSucceeded`: A turn that ended with an answer at the conversation's new head.
- interface `TurnSuspended`: The run is waiting on a client-side tool's result, or on a person's approval of a call.
- type `UnknownOutcomeAnswer`: What a host's handler decides for a call whose effect may already have happened.
- type `UnknownOutcomeHandler`: Asked once for each `unknown-outcome` call of a run recovery carries on.
- class `UnknownSkillError`: A message called a skill the agent does not have, or one only the model may load.

## @rharvey/whorl/run/advanced

Advanced. Imported from `@rharvey/whorl/run/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/run/advanced.md) has the full comments.

- function `addProviderOptions(body: Record<string, unknown>, providerId: string, settings: ModelSettings, reserved: ReservedFields, without: readonly string[]): void`: Merges the options the settings hold for one provider into a request body.
- function `appendGuardrailNotes(blocks: readonly Block[], notes: readonly GuardrailNote[]): readonly Block[]`: The blocks with the run's notes added as one user block at the end.
- class `AssemblyError`: Something about the input assembly cannot honestly render.
- function `cancelPausedRun(request: CancelPausedRunRequest): Promise<boolean>`: Ends a run that is paused on a client-side tool or on an approval.
- interface `CancelPausedRunRequest`: What stopping a paused run needs.
- const `CHARS_4: Estimator`: `whorl/chars-4`: byte length divided by four.
- const `DEFAULT_POLICY_VERSION: 9`: The default policy's version.
- function `endsRun(event: { type: string }): boolean`: Whether this event ends the run whose stream it is on.
- function `evict(groups: readonly Group[], fixedCost: number, target: number): EvictionResult`: Drops whole groups, oldest first, until the total fits under `target`.
- interface `EvictionResult`: What dropping old turns to fit the budget kept and dropped.
- interface `ExpiredSuspensionQuery`: Which conversation to look in for suspended tool calls past their timeout.
- interface `ExpireRequest`: What expiring a suspended tool call needs: the driver and a writer the caller already holds.
- function `expireSuspension(request: ExpireRequest): Promise<void>`: Records that a suspended call gave up, and ends the run it was holding.
- function `findExpiredSuspensions(query: ExpiredSuspensionQuery): Promise<readonly SuspensionWait[]>`: Every suspended call under one conversation that has waited past its deadline.
- interface `Group`: A unit of eviction: everything that has to leave together.
- function `guardrailNoteText(guardrailId: string, note: string): string`: The text the model reads for one note: the host's note, after a sentence that says what happened, inside a `<context>` tag named for the guardrail.
- function `keptNodes(nodes: readonly MessageNode[], keep: ReadonlyMap<string, number>): ReadonlySet<NodeId>`: The nodes no trimming may drop, because a tool asked to keep its newest results with `keepNewestResults`.
- const `LOAD_SKILL_TOOL: "load_skill"`: The tool the model calls to read a skill's full text.
- function `markData(source: string, text: string, trust: SlotTrust): string`: One member's text, wrapped in the tag its trust calls for.
- function `mediaWeight(part: Pick<RenderedMedia, "mediaType" | "bytes">): number`: The stand-in byte count a media part adds to the budget, in place of its base64 text.
- class `ModelStreamError`: Thrown when the stream breaks part-way, carrying what had arrived.
- function `openRun(driver: StorageDriver, conversation: ConversationWriter, context: CommandContext, options: RunWriterOptions): Promise<RunWriter>`: Opens a run's own stream and returns a writer for it.
- function `proposalHookRegistry(hooks: readonly ProposalHook[]): ProposalHookRegistry`: Builds a registry.
- function `readRefContent(driver: StorageDriver, scope: ConversationScope, messages: readonly { parts: readonly ContentPart[] }[]): Promise<ReadonlyMap<string, Uint8Array<ArrayBufferLike>>>`: Reads the bytes of every `ref` part in the given messages from the conversation's blob store, keyed by uri.
- type `ReservedFields`: The request fields a provider option may not name, each with what to do about it.
- function `resolverRegistry(resolvers: readonly Resolver[]): ResolverRegistry`: Builds a registry.
- function `sha256(bytes: Uint8Array): `${string}:${string}``: `sha256:<hex>` — an unkeyed hash, so it identifies content by its value and lets anyone verify it wasn't changed, without needing a secret key.
- function `skillHeldTools(skills: readonly SkillCatalogEntry[], path: readonly SkillPathMessage[], limit: number): ReadonlyMap<string, readonly string[]>`: The tools that skills hold back on this step, each with the names of the skills that would offer it.
- interface `SkillPathMessage`: A message on the conversation path, with only what finding skill loads reads.
- function `slotMemberText(member: RenderableMember, renderer: MemberRenderer | undefined): string`: The text for one slot member: the slot's own renderer if it declares one and the member is one the renderer gets, otherwise the member's content as it stands.
- function `storeFile(driver: StorageDriver, scope: ConversationScope, file: FileInput, tags: readonly ("user-content" | "model-output" | "internal" | "tool-io" | "secret")[]): Promise<RefContent>`: Stores a file as a blob in the conversation and returns the part that names it.
- interface `SuspensionWait`: A suspended call, how long it has waited, and the deadline it is measured against.
- function `systemRegion(input: SystemRegionInput, config: ResolvedConfig): readonly Block[]`: The system prompt, the skill catalog, the date line, and the notice, in that order.
- interface `SystemRegionInput`: What the system region reads from a step's input: the clock for the date line, and each declared slot's trust for the notice.
- function `unknownPart(part: never): never`: The `default` arm of a switch over RenderedPart.
- function `utf8Bytes(text: string): number`: Byte length as UTF-8, which is what `ContentPart.bytes` means.

## @rharvey/whorl/testing

Stable. Imported from `@rharvey/whorl/testing`. The [reference page](../../docs/reference/api/@rharvey/whorl/testing.md) has the full comments.

- const `SCRIPTED_PROVIDER_ID: "scripted"`: The provider id the scripted renderer and adapter both carry.
- interface `ScriptedAnswer`: One answer from the scripted model.
- interface `ScriptedCall`: A tool call a script asks for.
- interface `ScriptedMessage`: One block of a scripted request, as the script sees it.
- function `scriptedModel(script: ScriptStep | readonly ScriptStep[]): ScriptedModel`: A model that answers from a script, for tests and examples that need no API key.
- interface `ScriptedModel`: A renderer and an adapter that answer from a script, plus every request sent.
- interface `ScriptedRequest`: What a script function is told about the request it answers.
- type `ScriptStep`: One step of a script: a fixed answer, or a function that reads the request and answers.

## @rharvey/whorl/client

Stable. Imported from `@rharvey/whorl/client`. The [reference page](../../docs/reference/api/@rharvey/whorl/client.md) has the full comments.

- const `CLIENT_PROTOCOL_HEADER: "Whorl-Protocol"`: The request and response header that names the protocol version.
- const `CLIENT_PROTOCOL_VERSION: 1`: The version of the client protocol this code speaks.
- type `ClientContent`: One content part as a client sees it: shown in full, shown as a reference, or redacted.
- interface `ClientEvent`: A redacted envelope.
- interface `ClientMessageNode`: A message node as a client receives it, with content the client may not see already removed.
- interface `ClientModelResponseCompletedPayload`: What a client receives in `model.response.completed`.
- interface `ClientModelResponseFailedPayload`: Why a model response failed, as a client sees it.
- interface `ClientProjectionOptions`: Which content tags a client may see.
- interface `ClientProviderReasoning`: The model's reasoning block, as a client receives it.
- interface `ClientRunCancelledPayload`: What a client receives in `run.cancelled`.
- interface `ClientRunStartedPayload`: What a client receives in `run.started`.
- interface `ClientToolCall`: A tool call on an assistant message, as a client receives it.
- interface `ClientToolCallCompletedPayload`: What a client receives in `tool.call.completed`.
- interface `ClientToolCallFailedPayload`: Why a tool call failed, as a client sees it.
- interface `ClientToolCallRequestedPayload`: What a client receives in `tool.call.requested`.
- interface `ClientToolCallStartedPayload`: What a client receives in `tool.call.started`.
- interface `ConversationListItem`: One conversation in the list `GET /conversations` answers with.
- interface `ConversationListPage`: One page of the conversation list, most recently active first.
- interface `MessageFile`: One entry of a message's `files`: the uri the upload answered with, the media type, and the name.
- function `parseSkillCall(text: string, skills: readonly { name: string }[]): SkillCall | undefined`: Reads `/name arguments` as a call to one of `skills`.
- interface `RedactedContent`: Metadata only.
- interface `SkillCall`: A skill call read from typed text: the skill's name, and the rest of the text as its arguments.
- interface `SkillListItem`: One skill a person may call, in the list `GET /conversations/{id}/skills` answers with.
- function `toClientEvent(event: WhorlEvent, options: ClientProjectionOptions): ClientEvent | undefined`: Turns one raw event into what the client-stream sink may forward, or `undefined` when the event is not client surface at all.
- interface `UploadedFile`: What `POST /conversations/{id}/blobs` answers with: the uri a message names the file by, and what the host measured.
- interface `VisibleInlineContent`: Inline text, revealed.
- interface `VisibleRefContent`: A reference, revealed.

## @rharvey/whorl/audit

Stable. Imported from `@rharvey/whorl/audit`. The [reference page](../../docs/reference/api/@rharvey/whorl/audit.md) has the full comments.

- const `AUDIT_FILTER_VERSION: 2`: The version of the filter this build ships.
- interface `AuditActor`: Who resolved a call that was waiting on someone.
- type `AuditBatch`: The audit records one batch of events produced, written to the store together with the reader's new position.
- interface `AuditContentRef`: Proof that a piece of content was what it was, holding none of it.
- type `AuditDetails`: What audit pulled out of the payload, or `undefined` when it has no reader for this type yet.
- interface `AuditFilter`: Decides which events become audit records.
- interface `AuditProjectionConfig`: What the audit reader needs: the driver, the shared stream hub, and the store it writes to.
- interface `AuditRecord`: One audit record: who did what, and when, for one event the filter kept.
- re-export `AuditStoppedError`
- type `AuditStore`: Where audit records go.
- interface `ConversationDeletionMarkedDetails`: A conversation was deleted.
- function `createAuditProjection(config: AuditProjectionConfig): Projection`: Creates the audit reader.
- class `MemoryAuditStore`: An audit store that keeps everything in a Map.
- re-export `readerLag`
- re-export `ReaderLag`
- re-export `ReaderLagOptions`
- interface `ToolCallAuthorizedDetails`: What an audit record keeps from `tool.call.authorized`.
- interface `ToolCallCompletedDetails`: What an audit record keeps from `tool.call.completed`.
- interface `ToolCallDeniedDetails`: Why a tool call was denied, as the audit record keeps it.
- interface `ToolCallExpiredDetails`: What an audit record keeps from `tool.call.expired`.
- interface `ToolCallFailedDetails`: Why a tool call failed, as the audit record keeps it.
- interface `ToolCallRequestedDetails`: What an audit record keeps from `tool.call.requested`.
- interface `ToolCallStartedDetails`: What an audit record keeps from `tool.call.started`.

## @rharvey/whorl/audit/advanced

Advanced. Imported from `@rharvey/whorl/audit/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/audit/advanced.md) has the full comments.

- re-export `UnreadableRecordError`

## @rharvey/whorl/metrics

Stable. Imported from `@rharvey/whorl/metrics`. The [reference page](../../docs/reference/api/@rharvey/whorl/metrics.md) has the full comments.

- interface `CostBreakdown`: What a figure cost, split into input, output, cache and other meters.
- type `CostFigure`: What a call cost, or why nobody can say.
- function `createHostRecorder(options: HostRecorderOptions): HostRecorder`: Creates a host recorder.
- function `createMetricsProjection(config: MetricsProjectionConfig): Projection`: Creates the metrics reader.
- type `HostCost`: What one host record cost, and on what grounds.
- interface `HostModelAttempt`: One attempt of a host's model call that failed and went out again.
- interface `HostModelCall`: The details of a host record that is a model call: what was asked, what came back, each attempt that was sent again, and how it failed.
- interface `HostModelFailure`: Why a host's model call ended in an error.
- interface `HostModelMessage`: One message of a model call the host made: who spoke, and what they said.
- type `HostModelPart`: One piece of a message in a model call the host made.
- interface `HostModelRequest`: What a model call the host made asked for.
- interface `HostModelResponse`: What a model call the host made answered.
- interface `HostModelUsage`: The token counts of a model call the host made, and which model made it.
- interface `HostRecord`: One thing a host recorded under a run, such as a paid call a tool made.
- interface `HostRecordContext`: Where a record was made.
- interface `HostRecorder`: Records the work a tool does inside its call, such as a paid outside call, keyed by the run and tool call.
- interface `HostRecorderOptions`: Where a host recorder writes, its clock, and whether it keeps request bodies.
- interface `HostRecordItem`: What the work reports about itself while it runs.
- type `HostRecordsProvider`: Answers with every record the host holds for these runs, in any order.
- interface `HostRecordStart`: What the work names about itself before it starts.
- interface `HostRecordStore`: Where a recorder keeps its rows.
- class `MemoryHostRecordStore`: Rows in a `Map`, which last as long as the process.
- class `MemoryMetricsStore`: A metrics store that keeps everything in a Map.
- interface `MeteredSpend`: A quantity of something paid for that is not a model call, such as one search query against a paid API, named the way the price sheet names it.
- interface `MeterPrice`: One unit of a named meter, in the sheet's currency.
- const `METRICS_VERSION: 2`: The version of the derivation rules this build ships.
- type `MetricsBatch`: The metrics rows one batch of events produced, written together with the reader's new position.
- interface `MetricsProjectionConfig`: What the metrics reader needs: the driver, the shared hub, the store, and an optional price sheet.
- type `MetricsRecord`: Any metrics row: a model call, a tool call, a step or a run.
- interface `MetricsRecordCommon`: The fields every metrics row carries.
- type `MetricsStore`: Keyed by record id and reader name, so folding the same event twice leaves one row.
- interface `MetricsTotals`: Counts, tokens, time and cost summed over a set of metrics rows.
- interface `ModelCallMetrics`: One model call's tokens, timing, outcome and cost.
- interface `ModelPrice`: Rates per million tokens, which is how providers publish them.
- interface `PricedModel`: Which model a figure is being priced for.
- function `priceHostRecord(record: HostRecord, sheet: PriceSheet | undefined): HostCost`: Prices one host record, or says why it could not.
- interface `PriceSheet`: Turns token counts and other quantities into money, for each provider and model.
- interface `PriceSheetSpec`: The prices a static price sheet holds, with the version stamped on every figure it prices.
- function `priceSpend(spend: readonly MeteredSpend[], sheet: PriceSheet | undefined): CostFigure`: Prices quantities that are not model calls, or says why it could not.
- function `priceUsage(usage: NormalizedUsage | undefined, sheet: PriceSheet | undefined, model: PricedModel | undefined): CostFigure`: Prices one response's usage, or says why it could not.
- interface `RunMetrics`: One run's outcome, timing, step count and cost.
- function `staticPriceSheet(spec: PriceSheetSpec): PriceSheet`: A sheet from a plain table.
- interface `StepMetrics`: One step's outcome and timing.
- interface `ToolCallMetrics`: One tool call's outcome and timing.
- interface `TotalsQuery`: Which metrics rows to sum: by reader, conversation or run, with or without the runs beneath.
- type `UnpricedReason`: Why a figure has no cost.
- type `UsageBasis`: Where a row's token counts came from.
- interface `UsageEstimateInput`: What a host-supplied estimator is told about a partial it might fill in.

## @rharvey/whorl/metrics/advanced

Advanced. Imported from `@rharvey/whorl/metrics/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/metrics/advanced.md) has the full comments.

- function `createMetricsFold(start: StreamStart, options: MetricsFoldOptions): Promise<StreamFold<MetricsRecord>>`: Builds the fold for one stream.
- const `DEFAULT_METRICS_READER: "metrics"`: The reader name the metrics reader saves its position under, unless given another.
- interface `MetricsFoldOptions`: Settings for `createMetricsFold`.
- interface `TokenSums`: The four token counts, summed.
- function `totalUp(records: readonly MetricsRecord[], query: TotalsQuery): MetricsTotals`: Adds up whichever rows the query selects.

## @rharvey/whorl/eval

Stable. Imported from `@rharvey/whorl/eval`. The [reference page](../../docs/reference/api/@rharvey/whorl/eval.md) has the full comments.

- type `AddCaseOutcome`: What DatasetStore.addCase did.
- type `AnyScorer`: Anything the fold can run.
- interface `AssemblyConfigDelta`: The assembly knobs a declaration can hold.
- function `captureCase(request: CaptureRequest): Promise<CaptureOutcome>`: Promotes one recorded exchange into a case in `datasetId`.
- type `CaptureOutcome`: Whether a run was captured as a case, and if not, why.
- type `CaptureRefusal`: Why a capture was refused.
- interface `CaptureRequest`: What capturing a recorded run as a case needs: the run, the dataset, and the basis for keeping its content.
- interface `CaseContent`: The half of a case that is a copy of somebody's content, and the half a tombstone destroys.
- interface `CaseDistribution`: One case's trials under one variant and one scorer.
- interface `CaseProvenance`: Which source content this case was copied from, and who copied it.
- interface `CaseReference`: What the recorded run produced, kept so a scorer has something to compare a replay against.
- interface `CaseTerminal`: How the recorded run ended, and what the model said as it went.
- interface `CaseTombstone`: When a case was taken out of use, and why.
- const `contextDeviations: Scorer`: Steps whose assembly deviated from what the transcript implies.
- function `createScoringProjection(config: ScoringProjectionConfig): Projection`: Creates the scoring reader.
- interface `Dataset`: A named, versioned set of cases in one tenant.
- interface `DatasetInput`: What creating a dataset needs.
- interface `DatasetStore`: Where datasets, their cases and the cases' copied content are kept.
- const `DEFAULT_SCORERS: readonly Scorer[]`: The four that need no arguments, for a host that wants a starting set.
- interface `DistributionQuery`: Which scores to summarize: by reader, scorer and variant.
- interface `ErasedSource`: One source conversation the sweep found erased.
- interface `ErasureSweep`: What an erasure sweep found: the conversations it read and the cases it took out of use.
- interface `ErasureSweepRequest`: What an erasure sweep needs: the driver, the dataset store, the tenant, and optionally which source conversations to check.
- interface `EvalCase`: One case in a dataset: a recorded exchange with copies of the content it needs, so it can be replayed after its source is gone.
- type `EvalStore`: Keyed by record id and reader name, so folding the same event twice leaves one row.
- interface `ExecutionSpend`: What the meter said the last time the runner asked.
- type `ExecutionState`: Where an experiment's run stands.
- interface `ExecutionStore`: Where executions go.
- interface `ExperimentDeclaration`: A stored declaration: the input with the two defaults resolved and a version on it.
- interface `ExperimentExecution`: One run of an experiment: which declaration it ran, how far it got, and each variant's outcome.
- interface `ExperimentInput`: What a person writes.
- interface `ExperimentRunRequest`: What running an experiment needs: the stores, the declaration, the baseline configuration and the spend ceiling.
- interface `ExperimentStore`: Where experiment declarations and their executions are kept.
- interface `Fixture`: One recorded call, and what answered it.
- type `FixtureOutcome`: What came back when the recorded call was made.
- interface `FixtureSet`: Every fixture one replay may answer from, and where its blobs live.
- type `HostSpendAnswer`: The host's answer: go on, or stop and say what was spent.
- interface `HostSpendQuestion`: What the runner tells the host before each trial.
- class `MemoryDatasetStore`: A dataset store that keeps everything in memory.
- class `MemoryEvalStore`: A score store that keeps everything in a Map.
- class `MemoryExecutionStore`: An execution store that keeps everything in memory.
- class `MemoryExperimentStore`: An experiment store that keeps everything in memory.
- interface `RecipeSummary`: The recipe fields off the run's last `context.assembled`.
- interface `RecordedRun`: A run in the log, with how it ended and its parent run if it has one.
- function `replayCase(request: ReplayCaseRequest): Promise<ReplayCaseResult>`: Replays one case and returns the run it produced.
- interface `ReplayCaseRequest`: What replaying a case needs: the case, where the new run goes, and the configuration under test.
- interface `ReplayCaseResult`: What replaying a case produced: the turn's result, where the new run is, and the case it came from.
- interface `ReplayRequest`: What replaying a recorded run needs: the run, where the new run goes, and the configuration under test.
- interface `ReplayResult`: What a replay produced: the turn's result, where the replayed run is, and the recorded calls it answered from.
- function `replayRun(request: ReplayRequest): Promise<ReplayResult>`: Replays a recorded run and returns the run it produced.
- interface `RetentionBasis`: The host's claim that it has a reason to keep this copy.
- interface `RunAddress`: A run and the conversation to read it from.
- const `runCompleted: Scorer`: The run reached `run.completed`.
- function `runExperiment(request: ExperimentRunRequest): Promise<ExperimentExecution>`: Runs one experiment and returns what it did.
- type `RunOutcome`: How a recorded run ended.
- interface `RunSummary`: One finished run, as everything in this package sees it.
- interface `RunTaint`: Where a replay departed from the run it replayed, step by step.
- interface `SamplingRule`: Which finished runs to capture as cases: one in every so many successes, and optionally every failure.
- type `ScoreBatch`: The score rows one batch of events produced, written together with the reader's new position.
- type `ScoreOutcome`: What the scorer said, or that it could not say anything.
- interface `ScoreQuery`: Which score rows to read: by reader, scorer, conversation, run kind or experiment.
- interface `Scorer`: A scorer with no content to read.
- interface `ScoreRecord`: One score: which scorer gave it, to which run, its value and whether it passed.
- interface `ScoreResult`: What a scorer says about a run.
- interface `ScoreSummary`: One scorer's results over whatever the query selected.
- interface `ScoringProjectionConfig`: What the scoring reader needs: the driver, the shared hub, the eval store, and the scorers to run.
- function `selectForCapture(runs: readonly RecordedRun[], rule: SamplingRule): readonly RecordedRun[]`: Which of these runs the rule says to capture, in the order they were given.
- interface `SkippedCase`: A case in the pinned membership that no variant could run.
- type `SpendCeiling`: What an experiment may spend before it stops.
- interface `SpendReader`: What the runner needs from a metrics store: the totals query that already exists, narrowed to the two fields it passes.
- interface `SpendTotals`: The fields of a metrics total a ceiling is read from.
- const `stepCount: Scorer`: How many steps the run took.
- interface `StepTaint`: Whether one step of a replay departed from the recording, and what departed.
- interface `SummaryUsage`: Token counts added up over the run's responses.
- function `sweepErasedSources(request: ErasureSweepRequest): Promise<ErasureSweep>`: Carries every erasure of a source conversation into the cases copied from it.
- interface `SweptCase`: What the sweep did about one case.
- type `TaintCause`: What departed at a step.
- function `taintOf(driver: StorageDriver, replay: RunAddress, source: RunAddress): Promise<RunTaint>`: Compares a replayed run to the run it replayed, step by step.
- const `tokensUsed: Scorer`: Input plus output tokens over the whole run.
- type `TombstoneReason`: Why a case's copies were destroyed.
- interface `ToolCallContent`: One call to a tool a scorer declared, in the order the run requested them.
- interface `ToolCallSummary`: One tool call the run made, stripped of its arguments and its result.
- type `ToolContent`: One tool argument list or result, resolved under a policy.
- interface `ToolContentMetadata`: What the record says about a part, whether or not the scorer gets to read it.
- interface `ToolContentPolicy`: The tools a scorer reads, and the content tags it may read them under.
- interface `ToolContentScorer`: A scorer that reads the arguments and results of the tools it names.
- const `toolFailures: Scorer`: How many tool calls failed or were denied, and whether any did.
- interface `TrialAddress`: One trial's coordinates.
- interface `TrialRecord`: One trial, after it ran.
- interface `Variant`: One change to test in an experiment, written as a change over the baseline configuration.
- interface `VariantCatalog`: The code a variant can pick between, by id.
- type `VariantConfig`: The configuration half of a case replay: what a variant produces, and exactly what `replayCase` takes.
- interface `VariantDelta`: A change over the baseline, in the same terms the recipe records.
- interface `VariantDistribution`: One variant's results under one scorer.
- interface `VariantOutcome`: How one variant of an experiment ended, with its planned and finished runs.
- type `VariantState`: How a variant ended.
- interface `WaitingProjection`: A projection the runner waits on, satisfied by any `Projection`.

## @rharvey/whorl/eval/advanced

Advanced. Imported from `@rharvey/whorl/eval/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/eval/advanced.md) has the full comments.

- type `CaseId`: A case's identifier, unique within a tenant.
- type `DatasetId`: A dataset's identifier.
- const `DEFAULT_SCORING_READER: "scores"`: The reader name the scoring reader saves its position under, unless given another.
- function `distributionsOf(execution: ExperimentExecution, records: readonly ScoreRecord[], query: DistributionQuery): readonly VariantDistribution[]`: Groups this execution's score rows by variant, scorer, and scorer version.
- class `ExperimentError`: A declaration this build cannot run, or one that belongs to somebody else.
- type `ExperimentId`: An experiment's identifier, unique within a tenant.
- function `listRecordedRuns(driver: StorageDriver, scope: ConversationScope): Promise<readonly RecordedRun[]>`: Every run recorded in one conversation, with how it ended.
- function `readDeclaration(text: string): ExperimentDeclaration`: Reads a declaration back from the JSON text a store kept.
- function `recipeMatches(expected: Partial<RecipeSummary>): Scorer`: Whether the run was configured the way it was meant to be.
- function `recordId(sourceEventId: string, scorer: Pick<AnyScorer, "id" | "version">): string`: Length-prefixed, like `streamKey`, so no scorer id can be built to collide with another.
- class `ReplayError`: A replay could not be set up.
- function `resolveExperiment(input: ExperimentInput, version: number): ExperimentDeclaration`: Fills in the two defaults and checks the rest.
- function `summarize(records: readonly ScoreRecord[], query: ScoreQuery): readonly ScoreSummary[]`: Adds up whichever rows the query selects.
- function `toolCalled(name: string): Scorer`: Whether the run called a named tool at all, however it turned out.
- function `toolSucceeded(name: string): Scorer`: Whether the run called a named tool and got an answer back.
- class `VariantError`: A variant cannot be turned into a configuration.
- function `wrongTenant(experimentId: string, tenantId: TenantId): ExperimentError`: The refusal names the id the caller already knows and nothing else about it.

## @rharvey/whorl/diagnostics

Stable. Imported from `@rharvey/whorl/diagnostics`. The [reference page](../../docs/reference/api/@rharvey/whorl/diagnostics.md) has the full comments.

- function `callbackSink(write: (record: DiagnosticRecord) => void): DiagnosticSink`: Sends everything to a callback, which is usually a host's logger.
- function `classifyWriteFault(error: unknown): FaultDetail`: Turns a caught error into a fault, for the places the framework hands one back rather than reporting it itself.
- function `contentShape(part: ContentPart): ContentShape`: The four metadata fields, copied off a part by name.
- interface `ContentShape`: One piece of content, as its size, type, hash, and tags.
- function `createDiagnosticsReader(config: DiagnosticsReaderConfig): DiagnosticsReader`: Creates the diagnostics reader.
- interface `DeltaRecord`: One transient event: a token delta, a partial tool argument, or progress.
- function `deltaSink(options: DeltaSinkOptions): TransientSink`: A transient sink that reports deltas and progress to diagnostics.
- interface `DeltaSinkOptions`: The diagnostics sink streamed deltas go to, and the sampler that picks which traces are kept.
- type `DiagnosticRecord`: Any record diagnostics hands to a sink.
- interface `DiagnosticSink`: Where diagnostic records go.
- interface `DiagnosticsReader`: The diagnostics reader.
- interface `DiagnosticsReaderConfig`: What the diagnostics reader needs: the driver, the shared hub, the sink, and an optional sampler.
- interface `FailureDetail`: What a `*.failed` payload carries, copied out because every one of them shares a shape.
- type `FaultDetail`: What went wrong, for each kind of fault diagnostics reports.
- interface `FaultRecord`: Something broke in a place that could not write an event about it.
- function `findStalledRuns(query: StalledRunQuery): Promise<readonly StalledRun[]>`: Every run stream under one conversation whose last record leaves a span open.
- class `JsonlDiagnosticSink`: A sink that writes diagnostic records to a file, one JSON record per line.
- interface `JsonlSinkOptions`: Where a JsonlDiagnosticSink writes, and how it batches.
- interface `LagWatch`: A running check on how far readers are behind.
- interface `LagWatchConfig`: Which readers and streams to watch, where to report, and how often.
- interface `Measurement`: A number measured outside the log, such as a client's time to first token.
- interface `MeasurementRecord`: A number measured somewhere the framework was not.
- function `measurementReporter(config: MeasurementReporterConfig): MeasurementReporter`: Creates a MeasurementReporter.
- interface `MeasurementReporter`: Sends measurements to the diagnostics sink, marked with where they came from.
- interface `MeasurementReporterConfig`: The sink a MeasurementReporter sends to.
- class `MemoryDiagnosticSink`: Collects records in memory.
- const `MODEL_REQUEST_STARTED: "model.request.started"`: The event a stalled run's stream ends on.
- const `NO_DIAGNOSTICS: DiagnosticSink`: Discards everything.
- function `readJsonlTail(path: string, limit: number): Promise<readonly DiagnosticRecord[]>`: The last `limit` records in a file, oldest first.
- function `safeSink(sink: DiagnosticSink): DiagnosticSink`: Wraps a sink so a throw cannot escape into whatever was reporting.
- type `Sampler`: Whether this trace is kept.
- type `Severity`: `error` is something broke, `warn` is something nobody answered, `info` is everything else.
- function `severityOf(type: string): Severity`: The severity of one event type, such as `model.response.failed`.
- interface `StalledRun`: A run stream that ends on an event that should have been followed by more.
- interface `StalledRunQuery`: Which conversation to look in, and which last event types count as stalled.
- function `tee(sinks: readonly TransientSink[], options: TeeOptions): TransientSink`: One sink that feeds several.
- interface `TeeOptions`: Where to report a sink that throws.
- interface `TraceRecord`: One durable event from a sampled trace.
- function `watchReaderLag(config: LagWatchConfig): LagWatch`: Starts sweeping on an interval.

## @rharvey/whorl/diagnostics/advanced

Advanced. Imported from `@rharvey/whorl/diagnostics/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/diagnostics/advanced.md) has the full comments.

- function `messageOf(error: unknown): string`: The message of a thrown value, whether or not it is an `Error`.
- function `sampleRate(rate: number): Sampler`: Keeps `rate` of all traces, as a fraction from 0 to 1.

## @rharvey/whorl/sqlite-stores

Stable. Imported from `@rharvey/whorl/sqlite-stores`. The [reference page](../../docs/reference/api/@rharvey/whorl/sqlite-stores.md) has the full comments.

- interface `AuditQuery`: Filters for reading audit records back from a SqliteAuditStore.
- interface `EvalQuery`: Filters for reading scores back from a SqliteEvalStore.
- interface `MetricsQuery`: Filters for reading metrics rows back from a SqliteMetricsStore.
- class `SqliteAuditStore`: Keeps audit records in a SQLite database.
- class `SqliteDatasetStore`: A dataset store that keeps eval datasets in SQLite.
- class `SqliteEvalStore`: Keeps eval scores in a SQLite database.
- class `SqliteExecutionStore`: An execution store that keeps eval executions in SQLite.
- class `SqliteExperimentStore`: An experiment store that keeps eval experiments in SQLite.
- class `SqliteHostRecordStore`: A host record store that keeps the records a host writes beside its runs in SQLite.
- class `SqliteMetricsStore`: Keeps metrics rows in a SQLite database.
- const `STORE_SCHEMA_VERSION: 1`: Bumped whenever the tables below change shape, together with a new entry in the store migrations that moves a file from the old shape to the new one.

## @rharvey/whorl/http

Stable. Imported from `@rharvey/whorl/http`. The [reference page](../../docs/reference/api/@rharvey/whorl/http.md) has the full comments.

- type `ConversationAccessCheck`: Decides whether a caller may use a conversation.
- interface `ConversationAccessRequest`: One access question: may this caller do this to this conversation?
- type `ConversationAction`: What a request would do to a conversation.
- function `createHttpHost(options: HttpHostOptions): HttpHost`: Builds an HTTP host that serves one or more agents over the client protocol.
- const `DEFAULT_UPLOAD_MEDIA_TYPES: readonly string[]`: The media types a host takes when `uploads.mediaTypes` is unset: the four image types every provider reads, PDF, and plain text, Markdown, CSV and JSON.
- interface `DeltaBus`: Fan-out for transient client events, as an interface so a host can swap in one that crosses processes (Redis, NATS).
- interface `HttpHost`: The same routes in two shapes, sharing one set of handlers, writers and stream tails.
- interface `HttpHostAgent`: One agent a host serves: what each of its turns and resumes runs with.
- interface `HttpHostLog`: What a host reads its log through, handed to its `projections` so they read through the same hub and wake as soon as a run writes.
- type `HttpHostOptions`: Settings for createHttpHost: one agent, or several served side by side.
- interface `HttpHostSharedOptions`: What every host takes, however many agents it serves.
- class `IdentityRejectedError`: Thrown by a resolver to refuse a request.
- interface `IdentityRequest`: The parts of an incoming request a resolver may look at.
- type `IdentityResolver`: Turns a request into an identity, or throws `IdentityRejectedError` to refuse it.
- function `insecureLocalDevIdentity(identity: Partial<ResolvedIdentity>): IdentityResolver`: A resolver that gives every request the same fixed identity and checks nothing.
- interface `MultiAgentHostOptions`: A host that serves several named agents over one driver.
- interface `ResolvedIdentity`: The tenant every read and write of this request is confined to, and the principal recorded as the actor on everything it writes.
- class `RunBus`: A delta bus that hands a run's streamed deltas to every listener in this process.
- type `RunBusListener`: Receives each streamed client event published under a key.
- interface `SingleAgentHostOptions`: A host that serves one agent, given inline.
- const `startedByCaller: ConversationAccessCheck`: A `canAccess` check that keeps each conversation to the person who started it.
- interface `UploadOptions`: Which files a host takes from a client.

## @rharvey/whorl/mcp

Stable. Imported from `@rharvey/whorl/mcp`. The [reference page](../../docs/reference/api/@rharvey/whorl/mcp.md) has the full comments.

- function `compareMcpTools(saved: McpToolList, live: McpToolList): McpToolDrift[]`: Compares a saved list with what the server offers now.
- function `listMcpTools(client: McpClient, options: { signal?: AbortSignal }): Promise<McpToolList>`: Reads every tool the server offers, following the server's pages.
- const `MCP_NAME_SEPARATOR: "__"`: The separator between the server's name and the tool's name.
- interface `McpCallResult`: What a `tools/call` request answers with.
- interface `McpClient`: The two calls Whorl makes on an MCP client.
- interface `McpContentBlock`: One piece of what an MCP tool returned.
- interface `McpToolDrift`: How a live server's tools differ from a saved list, one entry per tool.
- interface `McpToolInfo`: What a server says about one of its tools, as `tools/list` returns it.
- interface `McpToolList`: A server's tools as listMcpTools returns them.
- function `mcpTools(list: McpToolList, options: McpToolsOptions): ToolHandler[]`: Turns a saved tool list into handlers for an agent's `tools`.
- interface `McpToolsOptions`: What mcpTools needs besides the list.

## @rharvey/whorl/browser

Stable. Imported from `@rharvey/whorl/browser`. The [reference page](../../docs/reference/api/@rharvey/whorl/browser.md) has the full comments.

- class `AccessDeniedError`: Any route — `403 {error: 'access-denied'}`.
- interface `ActiveRun`: The run currently answering in a conversation, as the browser client sees it.
- interface `BranchPoint`: Where a branch started, and why: an edit, regenerate, retry or fork.
- interface `CancelResult`: Whether the run was stopped, or had already ended.
- interface `ClientState`: Everything the browser client knows about one conversation at a moment: the connection, the messages, and the active run.
- interface `ConversationClient`: A browser-side handle on one conversation.
- interface `ConversationClientOptions`: Settings for createConversationClient.
- class `ConversationDeletedError`: `POST /conversations/:id/messages` — `410 {error: 'deleted'}`.
- re-export `ConversationListItem`
- re-export `ConversationListPage`
- interface `ConversationTree`: The conversation as the client sees it: every message node, how they connect, and the current head.
- function `createConversationClient(options: ConversationClientOptions): ConversationClient`: Connects to one conversation on a Whorl HTTP host and returns a client that keeps its state current.
- function `currentPath(tree: ConversationTree): readonly ClientMessageNode[]`: The path down to the head — the primary view most consumers want.
- interface `FileUpload`: A file to upload: its bytes, its media type, and the name it goes by.
- function `listConversations(options: ListConversationsOptions): Promise<ConversationListPage>`: Asks the host for a page of the signed-in user's conversations, most recently active first.
- interface `ListConversationsOptions`: Settings for listConversations: where the host is, and which page to ask for.
- re-export `MessageFile`
- class `NoSuchRunError`: `GET /runs/:id` — `404 {error: 'no-such-run'}`.
- class `OtherAgentError`: `409 {error: 'other-agent', agent}`: the conversation belongs to an agent other than the one this message named, or one this host does not serve.
- re-export `parseSkillCall`
- function `pathTo(tree: ConversationTree, node: NodeId | undefined): readonly ClientMessageNode[]`: The messages from a root down to `node`, oldest first.
- type `RequestHeaders`: Headers sent on every request, the event stream included.
- class `RunNotRunningError`: `POST /runs/:id/cancel` — `404 {error: 'not-running'}`.
- interface `SendMessageOptions`: What goes with a message beside its text.
- re-export `SkillCall`
- re-export `SkillListItem`
- class `StaleHeadConflict`: `POST /conversations/:id/messages` — `409 {error: 'stale-head', actualHead}`.
- interface `ToolCallProgress`: Where one tool call stands, as far as the client has seen.
- type `ToolCallStatus`: The last thing that happened to a tool call.
- class `UnsupportedProtocolError`: Any route — `406 {error: 'unsupported-protocol', supported}`.
- re-export `UploadedFile`
- class `WhorlHttpError`: Thrown for any non-2xx response this file doesn't have a specific type for.

## @rharvey/whorl/browser/advanced

Advanced. Imported from `@rharvey/whorl/browser/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl/browser/advanced.md) has the full comments.

- const `EMPTY_TREE: ConversationTree`: The tree of a conversation with no messages.
