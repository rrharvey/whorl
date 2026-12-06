/**
 * The dev tools surface: one function library, an HTTP server, and the
 * `whorl` CLI. The server and the CLI both call these functions and compute
 * nothing of their own, so they cannot disagree.
 *
 * Almost everything here is a reader. `resolveTenant`, `listConversations`,
 * `conversationTree`, `listRuns`, `runTrace`, `conversationCost`/`runCost`,
 * `runReport`/`conversationReport`, `scoreRun`, `runSlots`, and `healthReport` all fold projections and stores that already
 * exist for other reasons. `verifyRun`, `runReplay`/`editPrompt`, and
 * `compareRuns` are the "try things" verbs, and the two that run anything
 * live take a `HostOptions` — this package imports no provider package of its
 * own, the same posture `createHttpHost` already takes.
 *
 * @packageDocumentation
 */

export { resolveDatabasePath, openDriver, type DatabaseOptions } from './db.js'

export {
  listTenants,
  resolveTenant,
  TenantResolutionError,
  type ListTenantsOptions,
  type TenantLabeler,
  type TenantListing,
} from './tenant.js'

export { summarizeContent, type ContentSummary } from './shape.js'

export {
  listConversations,
  searchConversations,
  conversationTree,
  lastActivityOf,
  PREVIEW_LENGTH,
  DEFAULT_SEARCH_LIMIT,
  type ConversationListing,
  type ListConversationsOptions,
  type SearchConversationsOptions,
  type ArchivedFilter,
  type DeletedFilter,
  type ConversationSearchResult,
  type ConversationNodeView,
  type ConversationTreeView,
} from './conversations.js'

export { setArchived, conversationExists, type ArchiveOutcome } from './archive.js'

export {
  markForDeletion,
  destroyWhenReady,
  retryDeletions,
  readersSeen,
  NO_PATIENCE,
  type DeletionSettings,
  type DeleteOutcome,
  type DeletionRetry,
  type DestroyPatience,
} from './deletion.js'

export {
  listRuns,
  runTrace,
  suspendedCall,
  type EventEnvelope,
  type RunListing,
  type TraceEntry,
  type RunTrace,
  type SuspendedCallView,
} from './runs.js'
export {
  conversationTimeline,
  type ConversationTimeline,
  type TimelineEvent,
  type TimelineModelCall,
  type TimelineOptions,
  type TimelineRun,
} from './timeline.js'

export {
  stepRequest,
  verifyRun,
  type RequestBlock,
  type RequestPart,
  type StepRecord,
  type HeldTool,
  type StepRequest,
  type VerifyOptions,
  type StepVerification,
  type RunVerification,
  type VerificationStatus,
} from './context.js'

export {
  runSlots,
  type RunSlots,
  type SlotMemberText,
  type SlotMemberView,
  type SlotSource,
  type SlotView,
  type StepSlots,
} from './slots.js'

export { conversationCost, runCost, type CostOptions, type CostReport } from './cost.js'

export {
  buildRunReports,
  conversationReport,
  readHostRecords,
  rootReports,
  runReport,
  summarizeConversation,
  type Breakdown,
  type ConversationReport,
  type ConversationRunRow,
  type CostRollup,
  type HostRecordsState,
  type ReportInput,
  type ReportNode,
  type ReportRunInput,
  type ReportStep,
  type RunReport,
  type RunReportAnswer,
  type RunReportOptions,
  type RunSignals,
  type Span,
  type TimeBucket,
  type TimeSplit,
  type ToolBatchNote,
} from './report.js'

export { scoreRun, type ScoreOptions } from './score.js'

export {
  healthReport,
  type HealthReport,
  type HealthOptions,
  type StalledRunView,
} from './health.js'

export type { ConfigHostOptions, HostOptions } from './host.js'

export {
  conversationHostRecords,
  runHostRecords,
  type HostRecord,
  type HostRecordsProvider,
} from './host-records.js'

export {
  runReplay,
  editPrompt,
  compareRuns,
  type ReplayInput,
  type ReplayResult,
  type RunAddress,
  type RunTaint,
} from './replay.js'

export {
  ConversationWriters,
  resumeSuspendedCall,
  sendMessage,
  type SendMessageInput,
  type SendMessageOutcome,
} from './send.js'

export { createDevtoolsServer, type DevtoolsServer, type DevtoolsServerOptions } from './server.js'

export { runCli, type CliDeps, type CliResult } from './cli.js'
