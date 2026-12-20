/**
 * One metrics record: what something cost, and how long it took.
 *
 * Four kinds, and one rule that keeps them simple — **one durable event
 * produces at most one record**, always the event that closed the thing being
 * measured. That is what lets a store key on the source event's id and
 * overwrite, so folding the same stream twice leaves one row rather than two.
 * At-least-once delivery with dedupe on `id` is what makes a meter billable,
 * and it costs nothing here because the key was already there.
 *
 * A record never holds content. This projection resolves no `ContentPart` and
 * reads no tool arguments, tool results, or model output — which is why its
 * security review is cheap. The one place carelessness would leak is real:
 * `model.response.failed` and `run.cancelled` both carry `parts`, so the fold
 * reads every field by name and never spreads a payload.
 *
 * Cost is not on the event and never will be. Prices change, providers issue
 * corrections, and hosts negotiate private rates, so a dollar figure baked into
 * a permanent event is wrong the first time any of that happens with no legal
 * way to fix it. Tokens are facts and dollars are a policy applied to facts, so
 * the figure is computed here and stamped with the sheet that produced it.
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
} from '../events/index.js'
import type { EvalProvenance, NormalizedUsage, RunKind, StopReason } from '../run/index.js'

/**
 * The version of the derivation rules this build ships.
 *
 * Not the same thing as `AUDIT_FILTER_VERSION`, though it rhymes. Audit's
 * number versions a filter, because what audit keeps is its interesting
 * variable. Metrics reads a fixed set of event types and its interesting
 * variable is the arithmetic — what time-to-first-token means, how tokens per
 * second is computed, which usage fields are priced. So this versions the
 * rules, and it moves whenever the same events would come out as different
 * numbers.
 *
 * Version 2 stopped pricing the `spend` a tool call's outcome event carried in
 * logs from whorl 0.1 to 0.4. A tool-call row now carries no cost.
 *
 * @stable
 */
export const METRICS_VERSION = 2

/**
 * Where a row's token counts came from.
 *
 * @stable
 */
export type UsageBasis =
  /** The provider said so. */
  | 'reported'
  /** A host-supplied estimator filled in for a provider that reported nothing. */
  | 'estimated'
  /** Nobody could say. The row still carries everything else it knows. */
  | 'absent'

/**
 * What a figure cost, split into input, output, cache and other meters.
 *
 * @stable
 */
export interface CostBreakdown {
  readonly input: number
  readonly output: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  /** Quantities that are not tokens, priced per meter name. Only on a figure from `priceSpend`. */
  readonly meters?: Readonly<Record<string, number>>
}

/**
 * What a call cost, or why nobody can say.
 *
 * A union rather than an optional number, because an absent figure and a zero
 * figure are the same thing to a `SUM`, and "we could not price this" quietly
 * added up as nothing is exactly the misbilling that keeping cost out of the
 * events was meant to prevent.
 *
 * @stable
 */
export type CostFigure =
  | {
      readonly state: 'priced'
      readonly priceSheetVersion: string
      /** ISO 4217, on the row so no sum has to guess. */
      readonly currency: string
      readonly amount: number
      readonly breakdown: CostBreakdown
    }
  | {
      readonly state: 'unpriced'
      readonly reason: UnpricedReason
      /** Set whenever a sheet was in force, so "which sheet had no entry" is answerable. */
      readonly priceSheetVersion?: string
      /** Which usage field, or which meter, had no rate, on `missing-rate`. */
      readonly field?: string
    }

/**
 * Why a figure has no cost.
 *
 * @stable
 */
export type UnpricedReason =
  /** No sheet was configured. Tokens and timings still landed. */
  | 'no-price-sheet'
  /** The sheet was asked and had no entry for this provider and model. */
  | 'no-entry'
  /** The sheet priced some fields and not one that was actually used. */
  | 'missing-rate'
  /** The provider reported no usage and no estimator filled in. */
  | 'no-usage'
  /** Nothing said which model this was, so no sheet could be asked. */
  | 'unknown-model'

/**
 * The fields every metrics row carries.
 *
 * @stable
 */
export interface MetricsRecordCommon {
  /**
   * The id of the event that closed the span.
   *
   * The same id on purpose. A crash between writing a record and moving the
   * checkpoint makes a restart fold those events again, so a store keys on this
   * and overwrites rather than appending a second copy. Key on
   * {@link MetricsRecordCommon.reader} too — a rebuild under a second name is
   * meant to produce its own rows for the same events.
   */
  readonly id: EventId
  /** Which projection wrote this. `metrics` unless a rebuild is running beside it. */
  readonly reader: string
  /** The derivation rules this row's numbers were computed under. */
  readonly metricsVersion: number
  /** Position in this record's own stream. */
  readonly seq: number
  readonly ts: number

  readonly tenantId: TenantId
  readonly conversationId: ConversationId
  readonly traceId: TraceId
  /**
   * On a `tool.call.expired` row this comes from the payload rather than the
   * envelope: that event is conversation-scoped, because a suspension can
   * outlive the run that started the call.
   */
  readonly runId?: RunId
  /** Set on a sub-agent run. This is the link that rolls a compaction into its parent's bill. */
  readonly parentRunId?: RunId
  readonly stepId?: StepId
  /** Always a stand-in id the host issued. This is what answers "which customer spent this". */
  readonly principal: PrincipalId

  /** From `run.started` at seq 1 of this stream. Absent on a conversation-scoped row. */
  readonly runKind?: RunKind
  /**
   * From `run.started`: the agent that ran, when the host named one. Absent on
   * a conversation-scoped row and on a run whose host named no agent. This is
   * what answers "what did each agent spend".
   */
  readonly agent?: string
  /** Copied whole. `experimentRef` is what makes an experiment's cost a query. */
  readonly eval?: EvalProvenance
}

/**
 * One model call's tokens, timing, outcome and cost.
 *
 * @stable
 */
export interface ModelCallMetrics extends MetricsRecordCommon {
  readonly kind: 'model-call'
  /** `abandoned`: the process that sent the request died, and recovery closed it later. */
  readonly outcome: 'completed' | 'failed' | 'abandoned'
  /** From `model.request.started`, the only event that states them. */
  readonly providerId?: string
  readonly model?: string
  readonly requestedAt?: number
  /** Response minus request. Absent when the opening event was out of reach. */
  readonly latencyMs?: number
  /** Attempts that failed and were retried before this outcome. Absent means none. */
  readonly retryCount?: number
  /** Time spent waiting between attempts. It sits inside `latencyMs`, and is what explains an inflated one. */
  readonly retryWaitMs?: number
  /** Provider time to first token: one process, one clock, so no skew. */
  readonly ttftMs?: number
  readonly outputTokensPerSecond?: number
  readonly stopReason?: StopReason
  readonly failureCode?: string
  /** Absent on an abandoned request. The process that saw its deltas is gone, and no record says. */
  readonly deltaCount?: number
  readonly usage?: NormalizedUsage
  readonly usageBasis: UsageBasis
  readonly cost: CostFigure
}

/**
 * One tool call's outcome and timing.
 *
 * @stable
 */
export interface ToolCallMetrics extends MetricsRecordCommon {
  readonly kind: 'tool-call'
  readonly outcome: 'completed' | 'failed' | 'expired'
  readonly name: string
  readonly toolCallId: ToolCallId
  /** Off the payload. This one needs no join, and the event says so. */
  readonly durationMs?: number
  /** The tool answered "no". Still a completion, not a failure. */
  readonly isError?: boolean
  readonly fulfilledBy?: 'tool' | 'client' | 'system'
  readonly failureCode?: string
  /** On an expiry: how long the call waited, and what it was allowed. */
  readonly waitedMs?: number
  readonly timeoutMs?: number
}

/**
 * One step's outcome and timing.
 *
 * @stable
 */
export interface StepMetrics extends MetricsRecordCommon {
  readonly kind: 'step'
  readonly outcome: 'completed' | 'failed'
  readonly stepIndex: number
  readonly startedAt?: number
  readonly durationMs?: number
  readonly failureCode?: string
}

/**
 * One run's outcome, timing, step count and cost.
 *
 * @stable
 */
export interface RunMetrics extends MetricsRecordCommon {
  readonly kind: 'run'
  readonly outcome: 'completed' | 'failed' | 'cancelled'
  readonly startedAt?: number
  readonly durationMs?: number
  readonly stepCount?: number
  /**
   * Off `run.completed`: the tool call whose result ended the run with text
   * the host wrote. Such a run made one model call fewer than its answer
   * would suggest, and the model-call rows count only the calls that happened.
   */
  readonly endedBy?: ToolCallId
  readonly failureCode?: string
  /** A cancellation's partial spend, priced against the request it interrupted. */
  readonly providerId?: string
  readonly model?: string
  readonly usage?: NormalizedUsage
  readonly usageBasis?: UsageBasis
  readonly cost?: CostFigure
}

/**
 * Any metrics row: a model call, a tool call, a step or a run.
 *
 * @stable
 */
export type MetricsRecord = ModelCallMetrics | ToolCallMetrics | StepMetrics | RunMetrics
