/**
 * The event envelope.
 *
 * Every event is an envelope plus a typed payload. The payload types arrive
 * with the stage that emits them. This file fixes only the fields that cannot
 * be added later. Events are never edited, so if an event goes out without
 * saying who acted or which conversation it belongs to, that answer is lost.
 */

import type {
  ConversationId,
  EventId,
  PrincipalId,
  RunId,
  StepId,
  TenantId,
  ToolCallId,
  TraceId,
} from './ids.js'

/**
 * The envelope version this build writes and can read.
 *
 * Bump it only when the rules for *reading* a record change: a field's meaning
 * shifts, a required field goes away, or scopes stop being told apart by
 * `runId`. Adding an optional field never bumps it, because consumers already
 * ignore fields they do not recognize.
 *
 * That last case is why the field exists at all. An event's scope is worked out
 * from whether `runId` is present. Change how that works and every consumer
 * misreads all of history, with no error to show for it.
 *
 * @internal
 */
export const ENVELOPE_VERSION = 1

/**
 * `durable` events go through the durable log. They are the only source of
 * state.
 *
 * `transient` events skip the log and ride a channel that is allowed to drop
 * them. That is safe for one of two reasons. A token delta or a partial tool
 * argument turns up again in a later durable event. A tool's progress is
 * advisory: nothing repeats it, and nothing depends on it.
 *
 * You could work this out from `type`, but then every subscriber would need
 * the whole type list just to filter.
 *
 * @stable
 */
export type Durability = 'durable' | 'transient'

/**
 * The *kind* of actor. Which one is `principal`.
 *
 * @stable
 */
export type Initiator = 'model' | 'user' | 'system'

/**
 * Kind plus principal — used for the actor that resolved a suspended call.
 *
 * @advanced
 */
export interface Actor {
  readonly kind: Initiator
  readonly principal: PrincipalId
}

interface EnvelopeCommon<TType extends string> {
  readonly id: EventId
  /** The discriminant. Consumers must ignore types they do not recognize. */
  readonly type: TType
  /**
   * Envelope version: which rules read this record. See
   * {@link ENVELOPE_VERSION}. A reader that meets a version above its own must
   * refuse the record instead of guessing. This is the one case where
   * must-ignore does not apply.
   *
   * Short like `id`, `ts`, and `seq`, for the same reason: it rides on every
   * event ever written. Sitting next to `v` is the point.
   */
  readonly ev: number
  /**
   * Schema version of this type's payload, not of the stream and not of the
   * envelope. Starts at 1.
   */
  readonly v: number
  /**
   * Required on every event, in both scopes. Run-scoped events could look it
   * up from `runId`, but conversation-scoped events have no `runId` — and
   * nothing can add it afterwards.
   */
  readonly conversationId: ConversationId
  /**
   * Wall clock, epoch milliseconds. Never used for ordering; `seq` does that.
   * Subtract two timestamps from one stream and you get latency, which is how
   * the metrics projection works. Compare across streams and you get the usual
   * clock-skew problems.
   */
  readonly ts: number
  readonly traceId: TraceId
  readonly tenantId: TenantId
  readonly initiator: Initiator
  /**
   * The specific actor. On model-initiated events this is the root of the
   * chain: the identity the run acts for. Always a stand-in id the host issued.
   */
  readonly principal: PrincipalId
  /**
   * The event that triggered this one. It may point at nothing. Cause and
   * effect cross streams, but the no-gaps guarantee holds only inside one
   * stream, so a pointer to an event that never became durable is legal — and
   * is itself a sign that a tail was lost. Consumers have to cope with it.
   */
  readonly causedBy?: EventId
  readonly fulfilledBy?: Actor
}

/**
 * Correlation fields for events inside a run. Every run gets its own sequence
 * space and its own durable log stream, sub-agent runs included, so no run
 * ever waits on a sibling to become durable.
 */
interface RunRefs {
  readonly runId: RunId
  /** Set on a sub-agent run. Find children by index on this, never by scanning payloads. */
  readonly parentRunId?: RunId
  readonly stepId?: StepId
  readonly toolCallId?: ToolCallId
}

/**
 * Correlation fields for events that happen with no run in flight: a user
 * edits a message while idle, an approver answers an hour later, a suspension
 * expires after the client is gone. These are permanent facts with no run to
 * belong to, and the schema says so rather than wrapping them in a fake one.
 *
 * `toolCallId` is still allowed. A suspension can outlive its run, and
 * `tool.call.expired` has to name the call that expired.
 */
interface ConversationRefs {
  readonly runId?: never
  readonly parentRunId?: never
  readonly stepId?: never
  readonly toolCallId?: ToolCallId
}

interface Sequenced<TPayload> {
  readonly durability: 'durable'
  /**
   * Climbs by one within its scope. The single writer assigns it at the
   * durable log: per-run when `runId` is set, per-conversation when it is not.
   * Starts at 1. Scopes have no order between them and nothing needs one.
   */
  readonly seq: number
  readonly payload: TPayload
}

/**
 * A durable event belonging to a run.
 *
 * @stable
 */
export type RunScopedEvent<
  TType extends string = string,
  TPayload = unknown,
> = EnvelopeCommon<TType> & RunRefs & Sequenced<TPayload>

/**
 * A durable event belonging to a conversation, with no run in flight.
 *
 * @stable
 */
export type ConversationScopedEvent<
  TType extends string = string,
  TPayload = unknown,
> = EnvelopeCommon<TType> & ConversationRefs & Sequenced<TPayload>

/**
 * A token delta, a partial tool argument, or a tool's progress.
 *
 * These never enter the durable log and never take a sequence number. Both
 * halves matter. The log has no gaps, because nothing droppable ever took a
 * number. And a writer can recover the next `seq` by reading the durable tail,
 * because that tail holds every number ever issued.
 *
 * Ordering is local only. A delta's payload carries its own anchor and index,
 * and a progress payload counts within its tool call.
 *
 * @stable
 */
export type TransientEvent<
  TType extends string = string,
  TPayload = unknown,
> = EnvelopeCommon<TType> &
  RunRefs & {
    readonly durability: 'transient'
    readonly seq?: never
    readonly payload: TPayload
  }

/**
 * An event the log keeps, on a run's stream or a conversation's.
 *
 * @stable
 */
export type DurableEvent<TType extends string = string, TPayload = unknown> =
  | RunScopedEvent<TType, TPayload>
  | ConversationScopedEvent<TType, TPayload>

/**
 * Any event, durable or transient.
 *
 * @stable
 */
export type WhorlEvent<TType extends string = string, TPayload = unknown> =
  | DurableEvent<TType, TPayload>
  | TransientEvent<TType, TPayload>
