/**
 * One audit record: what happened, and on whose authority.
 *
 * A record keeps the whole chain of actors the envelope already carries — the
 * kind of actor, the stand-in id it acted for, the run and the run above it —
 * because a tool call is never one person's doing. The chain runs from a user,
 * through an agent, maybe through a sub-agent, to a tool and then to something
 * outside. Recording only the user at the end of it is what fails a security
 * review.
 *
 * A record never keeps content. Where the event carried a `ContentPart`, the
 * record keeps an {@link AuditContentRef} instead: media type, size, hash, and
 * tags. That is enough to prove what was there after the content itself has
 * been deleted, and it means an audit trail that outlives a conversation is
 * not a copy of the conversation.
 */

import type {
  ContentHash,
  ContentPart,
  ConversationId,
  EventId,
  Initiator,
  PrincipalId,
  RunId,
  StepId,
  TenantId,
  ToolCallId,
  TraceId,
} from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import type { Failure } from '../run/index.js'

/**
 * Proof that a piece of content was what it was, holding none of it.
 *
 * @stable
 */
export interface AuditContentRef {
  readonly mediaType: string
  readonly bytes: number
  readonly hash: ContentHash
  readonly tags: readonly ContentTag[]
}

/**
 * Strips a `ContentPart` down to proof. Every variant loses its data the same way.
 *
 * @internal
 */
export function contentRef(part: ContentPart): AuditContentRef {
  return {
    mediaType: part.mediaType,
    bytes: part.bytes,
    hash: part.hash,
    tags: part.tags,
  }
}

/**
 * Who resolved a call that was waiting on someone.
 *
 * @stable
 */
export interface AuditActor {
  readonly kind: Initiator
  readonly principal: PrincipalId
}

/**
 * What an audit record keeps from `tool.call.requested`.
 *
 * @stable
 */
export interface ToolCallRequestedDetails {
  readonly kind: 'tool.call.requested'
  readonly name: string
  readonly arguments: AuditContentRef
  readonly candidateIds?: readonly string[]
}

/**
 * What an audit record keeps from `tool.call.authorized`.
 *
 * @stable
 */
export interface ToolCallAuthorizedDetails {
  readonly kind: 'tool.call.authorized'
  readonly decidedBy: 'policy' | 'human'
}

/**
 * Why a tool call was denied, as the audit record keeps it.
 *
 * @stable
 */
export interface ToolCallDeniedDetails extends Failure {
  readonly kind: 'tool.call.denied'
}

/**
 * What an audit record keeps from `tool.call.started`.
 *
 * @stable
 */
export interface ToolCallStartedDetails {
  readonly kind: 'tool.call.started'
  readonly name: string
  readonly idempotencyKey: string
  /** True on a tool that changes something outside the conversation. */
  readonly effectful: boolean
  readonly honorsIdempotencyKey: boolean
}

/**
 * What an audit record keeps from `tool.call.completed`.
 *
 * @stable
 */
export interface ToolCallCompletedDetails {
  readonly kind: 'tool.call.completed'
  readonly name: string
  readonly result: AuditContentRef
  /** The tool answered "no". Still a completion, not a failure. */
  readonly isError: boolean
  readonly durationMs: number
  readonly fulfilledBy: 'tool' | 'client' | 'system'
  /** The answer the result offered to end the turn with, when it offered one. */
  readonly endTurn?: AuditContentRef
}

/**
 * Why a tool call failed, as the audit record keeps it.
 *
 * @stable
 */
export interface ToolCallFailedDetails extends Failure {
  readonly kind: 'tool.call.failed'
  readonly name: string
  readonly durationMs: number
}

/**
 * What an audit record keeps from `tool.call.expired`.
 *
 * @stable
 */
export interface ToolCallExpiredDetails {
  readonly kind: 'tool.call.expired'
  readonly name: string
  /** The run that started it. A suspension can outlive its run, so this is not on the envelope. */
  readonly runId: RunId
  readonly waitedMs: number
  readonly timeoutMs: number
}

/**
 * A conversation was deleted.
 *
 * This record outlives the conversation it names, and after destruction it is
 * the only thing that does. Who asked is the record's `principal`, so the
 * payload adds only why. There is no matching "and then it was destroyed"
 * record: that step destroys the stream such an event would have to live on.
 *
 * @stable
 */
export interface ConversationDeletionMarkedDetails {
  readonly kind: 'conversation.deletion.marked'
  /**
   * `user-request`, `retention`, or `admin` when this build wrote it. Kept as
   * a plain string because a newer producer may have a reason this build has
   * never heard of, and dropping it would lose the only thing that tells three
   * very different deletions apart.
   */
  readonly reason: string
}

/**
 * What audit pulled out of the payload, or `undefined` when it has no reader
 * for this type yet.
 *
 * The discriminant is the event type itself rather than a separate audit verb.
 * A second vocabulary for the same facts is a thing to maintain and a thing to
 * get out of step.
 *
 * @stable
 */
export type AuditDetails =
  | ToolCallRequestedDetails
  | ToolCallAuthorizedDetails
  | ToolCallDeniedDetails
  | ToolCallStartedDetails
  | ToolCallCompletedDetails
  | ToolCallFailedDetails
  | ToolCallExpiredDetails
  | ConversationDeletionMarkedDetails

/**
 * One audit record: who did what, and when, for one event the filter kept.
 *
 * @stable
 */
export interface AuditRecord {
  /**
   * The id of the event this came from.
   *
   * The same id on purpose. A crash between writing a record and moving the
   * checkpoint makes a restart fold the same events again, so a store keys on
   * this and overwrites rather than appending a second copy. Key on
   * {@link AuditRecord.reader} too — a rebuild under a second reader name is
   * meant to produce its own records for the same events.
   */
  readonly id: EventId
  /** Which projection wrote this. `audit` unless a rebuild is running beside it. */
  readonly reader: string
  /** The filter version that let this event through. See `filter.ts`. */
  readonly auditFilterVersion: number

  readonly type: string
  /** The payload version {@link AuditRecord.details} was read from. */
  readonly v: number
  /** Position in this record's own stream: the run's when `runId` is set, the conversation's when not. */
  readonly seq: number
  readonly ts: number

  readonly tenantId: TenantId
  readonly conversationId: ConversationId
  readonly traceId: TraceId
  readonly runId?: RunId
  /** Set on a sub-agent run. This is the link that makes "acting on behalf of" readable. */
  readonly parentRunId?: RunId
  readonly stepId?: StepId
  readonly toolCallId?: ToolCallId

  readonly initiator: Initiator
  /** Always a stand-in id the host issued. The mapping to a person lives outside the log. */
  readonly principal: PrincipalId
  readonly fulfilledBy?: AuditActor
  readonly causedBy?: EventId

  readonly details?: AuditDetails
}
