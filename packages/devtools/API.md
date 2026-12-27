# @rharvey/whorl-devtools API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rharvey/whorl-devtools.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- interface `AgentsHostOptions`: Several agents over one database, with the key they share.
- interface `CliDeps`: What the `whorl` CLI needs from outside: how to open the log, and the host's config.
- interface `CliResult`: What a CLI command produced: its exit code and the text for standard output.
- interface `ConfigHostOptions`: A host as a `--config` or `--host-module` file gives it.
- interface `ConversationListing`: One conversation in a list: its counts, when it was last active, and a preview of its first message.
- function `createDevtoolsServer(options: DevtoolsServerOptions): DevtoolsServer`: Creates the dev tools HTTP server.
- interface `DatabaseOptions`: Which SQLite database the dev tools open.
- interface `DevtoolsServer`: The dev tools HTTP server: a request listener, and a way to start listening.
- interface `DevtoolsServerOptions`: What the dev tools server reads and runs: the driver, and the host's agent when it should send, replay or rebuild.
- interface `HostAgentOptions`: One agent of several a dev tools server runs: its run options, and the value its tools read as `host`.
- interface `HostOptions`: The agent's run options, plus the key every conversation write needs.
- re-export `HostRecord`
- re-export `HostRecordsProvider`
- function `listConversations(driver: StorageDriver, tenantId: TenantId, options: ListConversationsOptions): Promise<readonly ConversationListing[]>`: Most recently active first, unless `order: 'id'` asks for a page instead.
- interface `ListConversationsOptions`: Filters, order and paging for listing conversations.
- function `listTenants(driver: StorageDriver, options: ListTenantsOptions): Promise<readonly TenantListing[]>`: Every tenant the driver holds a stream for, in the driver's order (by id), each with its label from the host and when it was last active.
- interface `ListTenantsOptions`: How to label each tenant.
- function `openDriver(options: DatabaseOptions): SqliteDriver`: Opens the reference driver on the resolved path.
- re-export `ReplayResult`
- re-export `RunAddress`
- function `runCli(argv: readonly string[], deps: CliDeps): Promise<CliResult>`: Runs one `whorl` command and returns its exit code and output.
- interface `RunListing`: One run in a list: when it started and ended, its kind, agent and outcome.
- interface `RunLogLine`: One line about a run, for a terminal.
- re-export `RunTaint`
- type `TenantLabeler`: Names a tenant for a person reading the dev tools.
- interface `TenantListing`: One tenant in a list, with the host's label and when it was last active.
- interface `TimelineRun`: One run in a conversation timeline, with the report the dev tools show for it.

## @rharvey/whorl-devtools/advanced

Advanced. Imported from `@rharvey/whorl-devtools/advanced`. The [reference page](../../docs/reference/api/@rharvey/whorl-devtools/advanced.md) has the full comments.

- type `ArchivedFilter`: Which conversations a search keeps by whether they are archived: `exclude` leaves archived ones out, `include` keeps every one, and `only` keeps only archived ones.
- type `ArchiveOutcome`: What archiving or unarchiving answered.
- interface `Breakdown`: Where the money and time went, by model, by tool and by kind of host record.
- type `ContentSummary`: A content part as the dev tools show it: inline text, a stored reference, or a dropped secret.
- interface `ConversationNodeView`: One message node as the dev tools show it, with content summarized.
- function `conversationReport(driver: StorageDriver, scope: ConversationScope, options: RunReportOptions): Promise<ConversationReport>`: Reads every run in a conversation, asks the host for their records, and adds the conversation up.
- interface `ConversationReport`: The whole conversation added up, from the reports of the runs no other run started.
- interface `ConversationRunRow`: One row of the conversation report: a run no other run started, with everything beneath it.
- interface `ConversationSearchResult`: The rows a search kept, and how many matched before the limit cut them.
- interface `ConversationTimeline`: Everything that happened in a conversation, in order: its events, its runs and each model call's cost.
- interface `ConversationTreeView`: A conversation's tree as the dev tools show it.
- class `ConversationWriters`: The writers this server has open, one per conversation, kept for the life of the process.
- interface `CostReport`: What a conversation or run spent.
- interface `CostRollup`: What a run, a tool call or a conversation cost, with the parts that add up to it and the gaps that keep it from being a bill.
- type `DeleteOutcome`: How a delete ended.
- interface `EventEnvelope`: The envelope fields an event carries beside its payload that say who it is from and which rules read it.
- interface `HealthReport`: How far behind each reader is, which runs look stalled, and which suspended tool calls have expired.
- type `HostRecordsState`: Whether the host's records were read, so a missing figure never looks like a zero.
- function `listRuns(driver: StorageDriver, scope: ConversationScope): Promise<readonly RunListing[]>`: Every run recorded in a conversation, the order `listRecordedRuns` lists their streams in.
- type `ReportNode`: One line in a step of a run report: the time before the request, a model call, a tool call, or a run beneath it.
- interface `ReportStep`: One step of a run report, with its time and the lines inside it.
- interface `RequestBlock`: One block of the request, in the order the renderer received it.
- interface `RequestPart`: One part of a block, as the text the renderer was handed.
- function `resolveTenant(driver: StorageDriver, explicit?: string): Promise<TenantId>`: An explicit tenant wins.
- function `runReport(driver: StorageDriver, scope: ConversationScope, runId: RunId, options: RunReportOptions): Promise<RunReportAnswer | undefined>`: Reads a run and every run beneath it, asks the host for their records, and builds the run's report.
- interface `RunReport`: One run's time and cost, with its steps and every run beneath it.
- interface `RunReportAnswer`: What `GET /runs/:id/report` and `whorl runs report` answer with.
- interface `RunReportOptions`: The price sheet and the host's records to include in a run report.
- interface `RunSignals`: Counts over this run's own events, not the runs beneath it.
- interface `RunSlots`: Every slot each step of a run recorded.
- function `runTrace(driver: StorageDriver, scope: ConversationScope, runId: RunId): Promise<RunTrace>`: A run's stream, folded into an ordered trace with a duration on every call that has one.
- interface `RunTrace`: Everything a run did, in order, with counts of steps, model calls and tool calls.
- interface `RunVerification`: Whether each step of a run can be rebuilt from the log to the same bytes it sent.
- interface `ScoreOptions`: The scorers to run.
- function `scoreRun(driver: StorageDriver, scope: ConversationScope, runId: RunId, options: ScoreOptions): Promise<readonly ScoreRecord[]>`: Every row this run's own set of scorers wrote for it.
- function `sendMessage(driver: StorageDriver, writers: ConversationWriters, host: HostOptions | AgentsHostOptions, scope: ConversationScope, context: CommandContext, input: SendMessageInput): Promise<SendMessageOutcome>`: Appends the message — or, with `fork`, cuts a branch at an older node and appends there — and starts a run, then answers without waiting for it.
- interface `SendMessageInput`: A message to send from the dev tools, with the head it follows.
- type `SendMessageOutcome`: Whether the message was written, and if not, why.
- type `SlotMemberText`: How a member's text was found.
- interface `SlotMemberView`: One member of a slot, with its text when it can be found.
- interface `SlotView`: One slot as a step recorded it, with its members.
- interface `Span`: When something started and ended.
- interface `StalledRunView`: A run stream that stopped mid-request, with its last event type and how long ago it was written.
- interface `StepRecord`: What a step's `context.assembled` record states about the request, read straight off the record.
- type `StepRequest`: One step's request, rebuilt from the record: the exact bytes the renderer would send, as text, and the blocks they were rendered from.
- type `StepSlots`: The slots one step recorded, or why they cannot be shown.
- type `StepVerification`: Whether one step's request could be rebuilt to the same bytes, and if not, why.
- interface `SuspendedCallView`: A client-side tool call a run is waiting on.
- class `TenantResolutionError`: No tenant is findable, or more than one exists and none was named.
- interface `TimeBucket`: Time spent on one kind of work, and how much of it a host record covers.
- interface `TimelineEvent`: One event on a conversation's timeline.
- interface `TimelineModelCall`: What one model call spent, priced on its own.
- interface `TimeSplit`: Where a run's time went: elapsed, active, and each kind of work.
- interface `ToolBatchNote`: The calls of one step that ran at the same time, as `tool.call.started` states them.
- interface `TraceEntry`: One entry in a run's trace, in the order it was written.
- type `VerificationStatus`: The one-word answer a caller gates on.
