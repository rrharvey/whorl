/**
 * One durable event, as a trace record.
 *
 * Everything here comes off the envelope, which carries no content by
 * construction, plus two things read out of the payload: the failure block that
 * every `*.failed` shares, and the shape of any content the payload mentioned.
 * The payload itself is never copied.
 */

import type { DurableEvent } from '../events/index.js'
import type { StreamId } from '../log/index.js'
import { contentShapes } from './content.js'
import type { FailureDetail, TraceRecord } from './record.js'
import { severityOf } from './severity.js'

/**
 * An event, the stream it came from, and when diagnostics saw it.
 *
 * @internal
 */
export interface TraceRecordInput {
  readonly event: DurableEvent
  readonly stream: StreamId
  /** When diagnostics saw it, which is not the event's own `ts`. */
  readonly at: number
}

/**
 * Turns a durable event into a trace record, with its severity and the shape of any content.
 *
 * @internal
 */
export function traceRecord(input: TraceRecordInput): TraceRecord {
  const { event, stream, at } = input
  const failure = failureOf(event.payload)
  return {
    kind: 'trace',
    type: event.type,
    eventId: event.id,
    traceId: event.traceId,
    ts: event.ts,
    seq: event.seq,
    stream,
    tenantId: event.tenantId,
    conversationId: event.conversationId,
    ...(event.runId === undefined ? {} : { runId: event.runId }),
    ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
    ...(event.causedBy === undefined ? {} : { causedBy: event.causedBy }),
    initiator: event.initiator,
    principal: event.principal,
    ...(failure === undefined ? {} : { failure }),
    content: contentShapes(event.payload),
    at,
    severity: severityOf(event.type),
  }
}

/**
 * The failure block, when the payload has one.
 *
 * Read by shape rather than by event type, because `run.failed`,
 * `step.failed`, and `model.response.failed` deliberately share it and a newer
 * `*.failed` will too. `message` is a string for a human and is copied as-is;
 * it is the one string from a payload that comes through, and it is written by
 * the framework rather than taken from content.
 */
function failureOf(payload: unknown): FailureDetail | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const candidate = payload as { code?: unknown; message?: unknown; retriable?: unknown }
  if (typeof candidate.code !== 'string' || typeof candidate.message !== 'string') return undefined
  return {
    code: candidate.code,
    message: candidate.message,
    ...(typeof candidate.retriable === 'boolean' ? { retriable: candidate.retriable } : {}),
  }
}
