/**
 * The audit projection: what happened, and on whose authority.
 *
 * Audit is a reader of the log like any other, not a second place events are
 * written to. What belongs in the trail is a versioned filter over the fold
 * (`filter.ts`), so scope can be widened later and re-run over the log — a
 * choice an emit-time decision can never take back.
 *
 * It is also the first reader here that saves its place. `projection.ts` folds
 * a stream, makes its records durable, and only then moves the checkpoint;
 * `lag.ts` says how far behind a reader is, which is what keeps a dead one from
 * quietly holding up every deletion behind it.
 *
 * Diagnostics is a different system with different retention and different
 * failure behaviour. Audit answers "what did it do"; diagnostics answers "why
 * is it broken". Collapsing them is a mistake people make often.
 *
 * @packageDocumentation
 */

export {
  APPROVAL_PREFIX,
  AUDIT_FILTER_VERSION,
  CONFIG_CHANGED,
  createAuditFilter,
  DEFAULT_AUDIT_FILTER,
  DEFAULT_AUDIT_TYPES,
  type AuditFilter,
  type AuditFilterSpec,
} from './filter.js'

export { readerLag, type ReaderLag, type ReaderLagOptions } from './lag.js'

export { DEFAULT_AUDIT_READER, toAuditRecord, type AuditRecordOptions } from './project.js'

export {
  AuditStoppedError,
  createAuditProjection,
  UnreadableRecordError,
  type AuditProjection,
  type AuditProjectionConfig,
} from './projection.js'

export {
  contentRef,
  type AuditActor,
  type AuditContentRef,
  type AuditDetails,
  type AuditRecord,
  type ConversationDeletionMarkedDetails,
  type ToolCallAuthorizedDetails,
  type ToolCallCompletedDetails,
  type ToolCallDeniedDetails,
  type ToolCallExpiredDetails,
  type ToolCallFailedDetails,
  type ToolCallRequestedDetails,
  type ToolCallStartedDetails,
} from './record.js'

export { MemoryAuditStore, type AuditBatch, type AuditStore } from './store.js'
