/**
 * One durable event, as a trace record.
 *
 * Everything here comes off the envelope, which carries no content by
 * construction, plus two things read out of the payload: the failure block that
 * every `*.failed` shares, and the shape of any content the payload mentioned.
 * The failure's message stays behind unless the host asks for it, because it can
 * quote content. The rest of the payload is never copied.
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
  /** Whether a failure's message is copied out beside its code. Defaults to false. */
  readonly revealErrorMessages?: boolean
}

/**
 * Turns a durable event into a trace record, with its severity and the shape of any content.
 *
 * @internal
 */
export function traceRecord(input: TraceRecordInput): TraceRecord {
  const { event, stream, at } = input
  const failure = failureOf(event.payload, input.revealErrorMessages === true)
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
 * `*.failed` will too.
 *
 * `message` is free text with no content tags, and it can quote content: a
 * reply that was not valid JSON is quoted by the parser's error, and a tool can
 * put anything in its own. So only the code goes out unless the host asks for
 * the message too.
 */
function failureOf(payload: unknown, revealMessage: boolean): FailureDetail | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const candidate = payload as { code?: unknown; message?: unknown; retriable?: unknown }
  if (typeof candidate.code !== 'string' || typeof candidate.message !== 'string') return undefined
  return {
    code: candidate.code,
    ...(revealMessage ? { message: candidate.message } : {}),
    ...(typeof candidate.retriable === 'boolean' ? { retriable: candidate.retriable } : {}),
  }
}
