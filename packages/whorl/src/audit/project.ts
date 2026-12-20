/**
 * One durable event in, one audit record out — or nothing, when the event is
 * outside the filter's scope.
 *
 * **The `switch` below defaults to keeping the record and dropping the
 * detail.** An event the filter admitted but this build has no reader for still
 * becomes a record: who acted, when, under which trace and run, and what type
 * it was. That is most of what audit is for, and the log is retained, so a
 * later build can re-project the same events with the details filled in.
 *
 * The payload does not pass through unread. `packages/client` also drops what
 * it does not recognize, and the reason there is that forwarding an unknown
 * shape to the least trusted consumer would leak the moment the vocabulary
 * grows. The reason here is different: audit is kept the longest of any sink,
 * so a raw payload copied into it would still be sitting there after the
 * conversation it came from was deleted. Two files, the same behaviour, and
 * they are not the same rule — one is about who is reading, the other about how
 * long the copy lives.
 */

import {
  CONVERSATION_DELETION_MARKED,
  type ConversationDeletionMarkedPayload,
} from '../conversation/index.js'
import type { DurableEvent } from '../events/index.js'
import {
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type Failure,
  type ToolCallAuthorizedPayload,
  type ToolCallCompletedPayload,
  type ToolCallExpiredPayload,
  type ToolCallFailedPayload,
  type ToolCallRequestedPayload,
  type ToolCallStartedPayload,
} from '../run/index.js'
import { DEFAULT_AUDIT_FILTER, type AuditFilter } from './filter.js'
import { contentRef, type AuditDetails, type AuditRecord } from './record.js'

/**
 * The name a projection saves its checkpoints under when nothing says otherwise.
 *
 * @internal
 */
export const DEFAULT_AUDIT_READER = 'audit'

/**
 * Which reader name and filter to use when turning events into audit records.
 *
 * @internal
 */
export interface AuditRecordOptions {
  /** Defaults to {@link DEFAULT_AUDIT_READER}. */
  readonly reader?: string
  /** Defaults to {@link DEFAULT_AUDIT_FILTER}. */
  readonly filter?: AuditFilter
}

// oxlint-disable-next-line eslint/complexity -- one case per type audit reads; splitting it hides the whole scope
function detailsFor(event: DurableEvent): AuditDetails | undefined {
  switch (event.type) {
    case TOOL_CALL_REQUESTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallRequestedPayload
      return {
        kind: 'tool.call.requested',
        name: payload.name,
        arguments: contentRef(payload.arguments),
        ...(payload.candidateIds === undefined ? {} : { candidateIds: payload.candidateIds }),
      }
    }

    case TOOL_CALL_AUTHORIZED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallAuthorizedPayload
      return { kind: 'tool.call.authorized', decidedBy: payload.decidedBy }
    }

    case TOOL_CALL_DENIED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as Failure
      return {
        kind: 'tool.call.denied',
        code: payload.code,
        message: payload.message,
        ...(payload.retriable === undefined ? {} : { retriable: payload.retriable }),
      }
    }

    case TOOL_CALL_STARTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallStartedPayload
      return {
        kind: 'tool.call.started',
        name: payload.name,
        idempotencyKey: payload.idempotencyKey,
        effectful: payload.effectful,
        honorsIdempotencyKey: payload.honorsIdempotencyKey,
      }
    }

    case TOOL_CALL_COMPLETED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallCompletedPayload
      return {
        kind: 'tool.call.completed',
        name: payload.name,
        result: contentRef(payload.result),
        isError: payload.isError,
        durationMs: payload.durationMs,
        fulfilledBy: payload.fulfilledBy.kind,
        ...(payload.endTurn === undefined ? {} : { endTurn: contentRef(payload.endTurn) }),
      }
    }

    case TOOL_CALL_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallFailedPayload
      return {
        kind: 'tool.call.failed',
        name: payload.name,
        durationMs: payload.durationMs,
        code: payload.code,
        message: payload.message,
        ...(payload.retriable === undefined ? {} : { retriable: payload.retriable }),
      }
    }

    case TOOL_CALL_EXPIRED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallExpiredPayload
      return {
        kind: 'tool.call.expired',
        name: payload.name,
        runId: payload.runId,
        waitedMs: payload.waitedMs,
        timeoutMs: payload.timeoutMs,
      }
    }

    case CONVERSATION_DELETION_MARKED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ConversationDeletionMarkedPayload
      return { kind: 'conversation.deletion.marked', reason: payload.reason }
    }

    default:
      // In scope, but this build has no reader for the payload. The envelope
      // still becomes a record; see the note at the top of this file.
      return undefined
  }
}

/**
 * Turns one durable event into an audit record, or `undefined` when the filter
 * leaves it out.
 *
 * @internal
 */
export function toAuditRecord(
  event: DurableEvent,
  options: AuditRecordOptions = {},
): AuditRecord | undefined {
  const filter = options.filter ?? DEFAULT_AUDIT_FILTER
  if (!filter.includes(event)) return undefined

  const details = detailsFor(event)
  return {
    id: event.id,
    reader: options.reader ?? DEFAULT_AUDIT_READER,
    auditFilterVersion: filter.version,
    type: event.type,
    v: event.v,
    seq: event.seq,
    ts: event.ts,
    tenantId: event.tenantId,
    conversationId: event.conversationId,
    traceId: event.traceId,
    ...(event.runId === undefined ? {} : { runId: event.runId }),
    ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
    initiator: event.initiator,
    principal: event.principal,
    ...(event.fulfilledBy === undefined
      ? {}
      : { fulfilledBy: { kind: event.fulfilledBy.kind, principal: event.fulfilledBy.principal } }),
    ...(event.causedBy === undefined ? {} : { causedBy: event.causedBy }),
    ...(details === undefined ? {} : { details }),
  }
}
