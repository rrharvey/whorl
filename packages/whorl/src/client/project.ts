/**
 * The client-stream projection: one raw event in, one client-safe event out —
 * or nothing, when the event has no business reaching a client at all.
 *
 * Two redactions happen here, and they are different kinds. `projectContent`
 * (`content.ts`) redacts *content* by tag. This file redacts *shape*: which
 * event types reach the client, and which internal fields get stripped off an
 * otherwise-visible one (an idempotency key, a raw provider usage object, an
 * eval fixture reference — none of it content-tagged, all of it not the
 * client's business).
 *
 * `context.assembled` and `model.request.started` never reach the client at
 * all — they are the internal assembly recipe, not something a UI renders.
 * `guardrail.evaluated` never reaches the client either. It holds the text a
 * guardrail withheld and the host's reasons, and the client only ever sees the
 * text the guardrail let through, on the assistant message.
 * `context.state.*` events never reach the client either. They hold the slot
 * state the model sees, which is internal to the agent.
 *
 * **The `switch` below defaults to dropping, not forwarding.** Every other
 * reader in this codebase treats a type or field it does not recognize as
 * safe to keep. That is what lets the framework add event types without
 * breaking older readers. A redaction boundary has to read backwards: a type this
 * build has never heard of must be *excluded*, not passed through unredacted,
 * because forwarding an unrecognized type by default is exactly how something
 * sensitive would reach the client the moment the event vocabulary grows.
 * Both rules say "handle what you don't recognize" — one just means "keep
 * as-is," the other means "drop it."
 */

import {
  BRANCH_CREATED,
  MESSAGE_APPENDED,
  PATH_MOVED,
  type MessageNode,
} from '../conversation/index.js'
import type {
  ConversationId,
  Durability,
  EventId,
  RunId,
  StepId,
  ToolCallId,
  WhorlEvent,
} from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import {
  CONTEXT_COMPACTED,
  MODEL_OUTPUT_DELTA,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  RUN_STATUS_CHANGED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  TOOL_PROGRESS,
  type Failure,
  type ModelResponseCompletedPayload,
  type ModelResponseFailedPayload,
  type NormalizedUsage,
  type RunCancelledPayload,
  type RunStartedPayload,
  type ToolCallCompletedPayload,
  type ToolCallFailedPayload,
  type ToolCallRequestedPayload,
  type ToolCallStartedPayload,
} from '../run/index.js'
import { DEFAULT_REVEAL_TAGS, projectContent, type ClientContent } from './content.js'
import { projectArguments, projectMessageNode, type ClientMessageNode } from './message.js'

/**
 * A redacted envelope. The full field list a client ever sees.
 *
 * @stable
 */
export interface ClientEvent {
  readonly id: EventId
  readonly type: string
  readonly durability: Durability
  readonly ts: number
  readonly conversationId: ConversationId
  readonly runId?: RunId
  readonly stepId?: StepId
  readonly toolCallId?: ToolCallId
  /** Durable events only — a transient event never took one. */
  readonly seq?: number
  readonly causedBy?: EventId
  readonly payload: unknown
}

/**
 * Which content tags a client may see.
 *
 * @stable
 */
export interface ClientProjectionOptions {
  /** Defaults to {@link DEFAULT_REVEAL_TAGS}. */
  readonly revealTags?: ReadonlySet<ContentTag>
  /**
   * Whether the client sees the arguments of calls to the tool with this name.
   * A yes shows the arguments of that tool's calls and nothing else tagged
   * `tool-io`, so its results stay hidden. Content tagged `secret` has no
   * bytes on the log and stays hidden either way. Left out, `revealTags` alone
   * decides.
   */
  readonly showArguments?: (toolName: string) => boolean
}

function envelope(event: WhorlEvent, payload: unknown): ClientEvent {
  return {
    id: event.id,
    type: event.type,
    durability: event.durability,
    ts: event.ts,
    conversationId: event.conversationId,
    ...(event.runId === undefined ? {} : { runId: event.runId }),
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
    ...(event.seq === undefined ? {} : { seq: event.seq }),
    ...(event.causedBy === undefined ? {} : { causedBy: event.causedBy }),
    payload,
  }
}

/**
 * What a client receives in `run.started`.
 *
 * @stable
 */
export interface ClientRunStartedPayload {
  readonly runKind: RunStartedPayload['runKind']
}

/**
 * What a client receives in `run.cancelled`.
 *
 * @stable
 */
export interface ClientRunCancelledPayload {
  readonly parts: readonly ClientContent[]
  readonly deltaCount: number
  readonly usage?: NormalizedUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
}

/**
 * What a client receives in `model.response.completed`.
 *
 * @stable
 */
export interface ClientModelResponseCompletedPayload {
  readonly stopReason: ModelResponseCompletedPayload['stopReason']
  readonly usage: NormalizedUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
  readonly deltaCount: number
}

/**
 * Why a model response failed, as a client sees it.
 *
 * @stable
 */
export interface ClientModelResponseFailedPayload extends Failure {
  readonly parts: readonly ClientContent[]
  readonly deltaCount: number
  readonly usage?: NormalizedUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
}

/**
 * What a client receives in `tool.call.requested`.
 *
 * @stable
 */
export interface ClientToolCallRequestedPayload {
  readonly name: string
  readonly arguments: ClientContent
  readonly candidateIds?: readonly string[]
}

/**
 * What a client receives in `tool.call.started`.
 *
 * @stable
 */
export interface ClientToolCallStartedPayload {
  readonly name: string
}

/**
 * What a client receives in `tool.call.completed`.
 *
 * @stable
 */
export interface ClientToolCallCompletedPayload {
  readonly name: string
  readonly result: ClientContent
  readonly isError: boolean
  readonly durationMs: number
  readonly fulfilledBy: { readonly kind: ToolCallCompletedPayload['fulfilledBy']['kind'] }
  /** The answer the result offered to end the turn with. */
  readonly endTurn?: ClientContent
}

/**
 * Why a tool call failed, as a client sees it.
 *
 * @stable
 */
export interface ClientToolCallFailedPayload extends Failure {
  readonly name: string
  readonly durationMs: number
  readonly fulfilledBy?: { readonly kind: ToolCallCompletedPayload['fulfilledBy']['kind'] }
}

/**
 * Turns one raw event into what the client-stream sink may forward, or
 * `undefined` when the event is not client surface at all.
 *
 * @stable
 */
// oxlint-disable-next-line eslint/complexity -- one dispatch per event type; splitting it loses the point of having one place that decides
export function toClientEvent(
  event: WhorlEvent,
  options: ClientProjectionOptions = {},
): ClientEvent | undefined {
  const revealTags = options.revealTags ?? DEFAULT_REVEAL_TAGS
  const { showArguments } = options

  switch (event.type) {
    // ── Reused unchanged: no ContentPart inside, nothing internal to strip ──
    case RUN_COMPLETED:
    case RUN_FAILED:
    case RUN_PAUSED:
    case STEP_STARTED:
    case STEP_COMPLETED:
    case STEP_FAILED:
    case CONTEXT_COMPACTED:
    case TOOL_CALL_AUTHORIZED:
    case TOOL_CALL_DENIED:
    case TOOL_CALL_EXPIRED:
    case BRANCH_CREATED:
    case PATH_MOVED:
    case MODEL_OUTPUT_DELTA:
    // A tool's handler wrote its progress for the client, so it goes as written.
    case TOOL_PROGRESS:
    case RUN_STATUS_CHANGED:
      return envelope(event, event.payload)

    case RUN_STARTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as RunStartedPayload
      const projected: ClientRunStartedPayload = { runKind: payload.runKind }
      return envelope(event, projected)
    }

    case RUN_CANCELLED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as RunCancelledPayload
      // The same three fields the two `model.response.*` arms below pass
      // through. Counts and timestamps, never content, so the client learns
      // what a cancelled turn cost without a second rule about who may see it.
      const projected: ClientRunCancelledPayload = {
        parts: payload.parts.map((part) => projectContent(part, revealTags)),
        deltaCount: payload.deltaCount,
        ...(payload.usage === undefined ? {} : { usage: payload.usage.normalized }),
        ...(payload.firstTokenAt === undefined ? {} : { firstTokenAt: payload.firstTokenAt }),
        ...(payload.lastTokenAt === undefined ? {} : { lastTokenAt: payload.lastTokenAt }),
      }
      return envelope(event, projected)
    }

    case MODEL_RESPONSE_COMPLETED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ModelResponseCompletedPayload
      const projected: ClientModelResponseCompletedPayload = {
        stopReason: payload.stopReason,
        usage: payload.usage.normalized,
        ...(payload.firstTokenAt === undefined ? {} : { firstTokenAt: payload.firstTokenAt }),
        ...(payload.lastTokenAt === undefined ? {} : { lastTokenAt: payload.lastTokenAt }),
        deltaCount: payload.deltaCount,
      }
      return envelope(event, projected)
    }

    case MODEL_RESPONSE_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ModelResponseFailedPayload
      const projected: ClientModelResponseFailedPayload = {
        code: payload.code,
        message: payload.message,
        ...(payload.retriable === undefined ? {} : { retriable: payload.retriable }),
        parts: payload.parts.map((part) => projectContent(part, revealTags)),
        deltaCount: payload.deltaCount,
        ...(payload.usage === undefined ? {} : { usage: payload.usage.normalized }),
        ...(payload.firstTokenAt === undefined ? {} : { firstTokenAt: payload.firstTokenAt }),
        ...(payload.lastTokenAt === undefined ? {} : { lastTokenAt: payload.lastTokenAt }),
      }
      return envelope(event, projected)
    }

    case TOOL_CALL_REQUESTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallRequestedPayload
      const projected: ClientToolCallRequestedPayload = {
        name: payload.name,
        arguments: projectArguments(payload, revealTags, showArguments),
        ...(payload.candidateIds === undefined ? {} : { candidateIds: payload.candidateIds }),
      }
      return envelope(event, projected)
    }

    case TOOL_CALL_STARTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallStartedPayload
      const projected: ClientToolCallStartedPayload = { name: payload.name }
      return envelope(event, projected)
    }

    case TOOL_CALL_COMPLETED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallCompletedPayload
      const projected: ClientToolCallCompletedPayload = {
        name: payload.name,
        result: projectContent(payload.result, revealTags),
        isError: payload.isError,
        durationMs: payload.durationMs,
        fulfilledBy: { kind: payload.fulfilledBy.kind },
        ...(payload.endTurn === undefined
          ? {}
          : { endTurn: projectContent(payload.endTurn, revealTags) }),
      }
      return envelope(event, projected)
    }

    case TOOL_CALL_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallFailedPayload
      // `fulfilledBy` is cut down to its kind here for the reason
      // `tool.call.completed` cuts it: the eval fixture block it may carry
      // says which recorded run a replay read the answer from, and that is
      // not the client's business.
      const projected: ClientToolCallFailedPayload = {
        code: payload.code,
        message: payload.message,
        ...(payload.retriable === undefined ? {} : { retriable: payload.retriable }),
        name: payload.name,
        durationMs: payload.durationMs,
        ...(payload.fulfilledBy === undefined
          ? {}
          : { fulfilledBy: { kind: payload.fulfilledBy.kind } }),
      }
      return envelope(event, projected)
    }

    case MESSAGE_APPENDED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const node = event.payload as MessageNode
      const projected: ClientMessageNode = projectMessageNode(node, revealTags, showArguments)
      return envelope(event, projected)
    }

    default:
      // Includes `context.assembled`, `model.request.started`,
      // `model.reasoning.delta`, `tool.arguments.delta`, `context.state.*`,
      // and anything a newer producer wrote that this build has never heard
      // of. See the note at the top of this file for why "unrecognized"
      // means "drop" here, not "forward".
      return undefined
  }
}
