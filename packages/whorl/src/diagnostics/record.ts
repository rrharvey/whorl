/**
 * What reaches a diagnostics destination.
 *
 * Four kinds, from the three inputs plus one that arrives from outside. A trace
 * record is a durable event, sampled. A delta record is a transient event,
 * which never enters the log at all. A fault is something that broke and could
 * not become an event. A measurement is a number a client asserts about itself.
 *
 * None of the four carries content bytes. See `content.ts` for why that holds
 * whatever the tags say. A failure's message can quote content, so a trace record
 * leaves it out unless the host asks for it.
 */

import type {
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
import type { StreamId } from '../log/index.js'
import type { ContentShape } from './content.js'
import type { FaultDetail } from './fault.js'
import type { Severity } from './severity.js'

interface RecordBase {
  /** When diagnostics saw this, which is not when the thing happened. */
  readonly at: number
  readonly severity: Severity
}

/**
 * What a `*.failed` payload carries, copied out because every one of them
 * shares a shape. `run.failed`, `step.failed`, and `model.response.failed` all
 * use it, which is what lets a destination render one thing.
 *
 * @stable
 */
export interface FailureDetail {
  readonly code: string
  /**
   * The error's own words. Absent unless the reader was created with
   * `revealErrorMessages`, because a message can quote content.
   */
  readonly message?: string
  readonly retriable?: boolean
}

/**
 * One durable event from a sampled trace.
 *
 * @stable
 */
export interface TraceRecord extends RecordBase {
  readonly kind: 'trace'
  readonly type: string
  readonly eventId: EventId
  readonly traceId: TraceId
  /** The event's own timestamp. Subtract two from one stream and you get latency. */
  readonly ts: number
  readonly seq: number
  readonly stream: StreamId
  readonly tenantId: TenantId
  readonly conversationId: ConversationId
  readonly runId?: RunId
  readonly parentRunId?: RunId
  readonly stepId?: StepId
  readonly toolCallId?: ToolCallId
  readonly causedBy?: EventId
  readonly initiator: Initiator
  readonly principal: PrincipalId
  /** Present on a `*.failed`, absent everywhere else. */
  readonly failure?: FailureDetail
  /** Every piece of content the payload mentioned, as shapes. Often empty. */
  readonly content: readonly ContentShape[]
}

/**
 * One transient event: a token delta, a partial tool argument, or a tool's
 * progress.
 *
 * The text is not here. Deltas are the largest thing diagnostics could produce
 * and almost all of their value is in the timing, so what is kept is when one
 * arrived and how big it was. A destination that wants the text of a response
 * reads the durable event that restates it.
 *
 * @stable
 */
export interface DeltaRecord extends RecordBase {
  readonly kind: 'delta'
  readonly type: string
  readonly eventId: EventId
  readonly traceId: TraceId
  readonly ts: number
  readonly tenantId: TenantId
  readonly conversationId: ConversationId
  readonly runId?: RunId
  readonly stepId?: StepId
  readonly toolCallId?: ToolCallId
  /** Which one this is within its model request, or its tool call for progress, counting from 0. */
  readonly deltaIndex: number
  /** Characters in the delta's text, or in the progress as JSON. Never the content. */
  readonly length: number
}

/**
 * Something broke in a place that could not write an event about it.
 *
 * @stable
 */
export interface FaultRecord extends RecordBase {
  readonly kind: 'fault'
  readonly detail: FaultDetail
  /** Absent when the fault had no trace behind it, which is common. */
  readonly traceId?: TraceId
  readonly stream?: StreamId
  readonly error?: unknown
}

/**
 * A number measured somewhere the framework was not.
 *
 * Client-perceived time to first token is the one this exists for. The metrics
 * projection's own time to first token is measured at the model adapter, one
 * process and one clock; the client's includes the transient channel, the
 * network, and its own render loop. That is a different number, and it arrives
 * here rather than being retrofitted onto the metrics field.
 *
 * It never becomes a log event. The framework did not witness it, and an event
 * is a record of something the framework saw.
 *
 * @stable
 */
export interface MeasurementRecord extends RecordBase {
  readonly kind: 'measurement'
  /** Such as `client.ttft.ms`. */
  readonly name: string
  readonly value: number
  readonly traceId?: TraceId
  readonly conversationId?: ConversationId
  readonly runId?: RunId
  /** Who measured it. Always set, because a number's meaning depends on where it was taken. */
  readonly source: 'client' | 'host'
}

/**
 * Any record diagnostics hands to a sink.
 *
 * @stable
 */
export type DiagnosticRecord = TraceRecord | DeltaRecord | FaultRecord | MeasurementRecord
