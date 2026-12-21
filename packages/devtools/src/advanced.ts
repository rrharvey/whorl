/**
 * The advanced exports that go with `@rharvey/whorl-devtools`: the parts a provider, a store
 * driver or a custom tool runner builds on. They may change in any minor release,
 * so a host that imports them pins its Whorl version.
 *
 * @packageDocumentation
 */

export { resolveTenant, TenantResolutionError } from './tenant.js'
export { type ContentSummary } from './shape.js'
export {
  type ArchivedFilter,
  type ConversationSearchResult,
  type ConversationNodeView,
  type ConversationTreeView,
} from './conversations.js'
export { type ArchiveOutcome } from './archive.js'
export { type DeleteOutcome } from './deletion.js'
export {
  listRuns,
  runTrace,
  type EventEnvelope,
  type TraceEntry,
  type RunTrace,
  type SuspendedCallView,
} from './runs.js'
export {
  type ConversationTimeline,
  type TimelineEvent,
  type TimelineModelCall,
} from './timeline.js'
export {
  type RequestBlock,
  type RequestPart,
  type StepRecord,
  type StepRequest,
  type StepVerification,
  type RunVerification,
  type VerificationStatus,
} from './context.js'
export {
  type RunSlots,
  type SlotMemberText,
  type SlotMemberView,
  type SlotView,
  type StepSlots,
} from './slots.js'
export { type CostReport } from './cost.js'
export {
  conversationReport,
  runReport,
  type Breakdown,
  type ConversationReport,
  type ConversationRunRow,
  type CostRollup,
  type HostRecordsState,
  type ReportNode,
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
export { type HealthReport, type StalledRunView } from './health.js'
export {
  ConversationWriters,
  sendMessage,
  type SendMessageInput,
  type SendMessageOutcome,
} from './send.js'
