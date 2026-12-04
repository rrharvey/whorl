/**
 * One run as a table: a row for each model call and each tool call, in the
 * order they started, with what each sent, got back, cost and took.
 *
 * Every row also carries when it started and ended, so the table can draw the
 * rows as bars on one shared time axis. A reader sees at a glance which call
 * the run spent its time in, and whether two tool calls ran side by side.
 *
 * Built from the events of the path on screen and the per-call costs the
 * timeline carries. Framework-free and unit-tested.
 */

import type { TimelineModelCall } from '@rrharvey/whorl-devtools'
import type { Thing } from './chat.js'
import type { FoldEvent } from './folds.js'

/** A call's price with a figure per usage field, or the reason it has none. */
export type CostFigure = TimelineModelCall['cost']

/** What the trace needs off an event: the fold fields, and its place in its stream. */
export type TraceEvent = FoldEvent & { readonly seq: number }

/** A stretch of a model call spent waiting to send the request again. */
export interface RetryWait {
  readonly startTs: number
  readonly endTs: number
}

export interface TraceRow {
  readonly kind: 'model' | 'tool'
  /** What opening this row puts in the side panel. */
  readonly thing: Thing
  /** The model for a model call, the tool's name for a tool call. */
  readonly name: string
  readonly stepIndex?: number
  /**
   * How the row came out, in the record's own word. A model call shows its
   * `stopReason`, or `failed`. A tool call shows how its last event ended it.
   * `open` means nothing has ended it yet.
   */
  readonly outcome: string
  /** The row ended badly: a failed call, an error result, a denial or an expiry. */
  readonly bad: boolean
  /** Times the request was sent again. Zero on a tool call. */
  readonly retries: number
  readonly inputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly outputTokens?: number
  /** The call's own price. Absent on a tool call, and on a model call the timeline did not price. */
  readonly cost?: CostFigure
  readonly startTs: number
  /** Absent while the row is still open. */
  readonly endTs?: number
  readonly tookMs?: number
  readonly waits: readonly RetryWait[]
}

export interface TraceTotals {
  readonly inputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly outputTokens: number
  /** The priced calls added up. Absent when no call was priced. */
  readonly cost?: { readonly amount: number; readonly currency: string }
  /** Model calls that reported usage and have no price. */
  readonly unpriced: number
}

export interface RunTrace {
  readonly runId: string
  readonly rows: readonly TraceRow[]
  /** The run's first and last event on this path, which are the ends of the time axis. */
  readonly startTs: number
  readonly endTs: number
  readonly totals: TraceTotals
}

const TOOL_ENDINGS: Readonly<Record<string, string>> = {
  'tool.call.completed': 'ok',
  'tool.call.failed': 'failed',
  'tool.call.denied': 'denied',
  'tool.call.expired': 'expired',
  'tool.call.cancelled': 'cancelled',
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const found: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) found[key] = entry
  return found
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

interface ModelDraft {
  stepIndex: number
  model?: string
  startTs: number
  endTs?: number
  outcome: string
  bad: boolean
  retries: number
  usage: Record<string, unknown>
  cost?: CostFigure
  waits: RetryWait[]
}

interface ToolDraft {
  toolCallId: string
  name: string
  stepIndex?: number
  startTs: number
  endTs?: number
  outcome: string
  bad: boolean
  tookMs?: number
}

/**
 * The trace of one run. Events of other runs are skipped, so the caller can
 * pass the whole path.
 */
export function buildTrace(
  events: readonly TraceEvent[],
  runId: string,
  calls: readonly TimelineModelCall[] = [],
): RunTrace {
  const priced = new Map<number, TimelineModelCall>()
  for (const call of calls) if (String(call.runId) === runId) priced.set(call.seq, call)

  const models = new Map<number, ModelDraft>()
  const tools = new Map<string, ToolDraft>()
  let startTs: number | undefined
  let endTs = 0

  for (const event of events) {
    if (event.runId !== runId) continue
    startTs ??= event.ts
    endTs = Math.max(endTs, event.ts)
    const payload = fields(event.payload)

    if (event.type.startsWith('model.') && event.stepIndex !== undefined) {
      let draft = models.get(event.stepIndex)
      if (draft === undefined) {
        draft = {
          stepIndex: event.stepIndex,
          startTs: event.ts,
          outcome: 'open',
          bad: false,
          retries: 0,
          usage: {},
          waits: [],
        }
        models.set(event.stepIndex, draft)
      }
      if (event.type === 'model.request.started') {
        draft.startTs = event.ts
        const model = text(payload['model'])
        if (model !== undefined) draft.model = model
      } else if (event.type === 'model.request.retried') {
        draft.retries += 1
        // The event is written when an attempt fails. The run then waits
        // `delayMs` before it sends the request again.
        const delay = count(payload['delayMs'])
        if (delay !== undefined && delay > 0) {
          draft.waits.push({ startTs: event.ts, endTs: event.ts + delay })
        }
      } else if (
        event.type === 'model.response.completed' ||
        event.type === 'model.response.failed'
      ) {
        const failed = event.type === 'model.response.failed'
        draft.endTs = event.ts
        // A response whose request is off the path still has a length: the
        // trace stamps it with how long the call took.
        if (draft.startTs === event.ts && event.durationMs !== undefined) {
          draft.startTs = event.ts - event.durationMs
        }
        draft.outcome = failed ? 'failed' : (text(payload['stopReason']) ?? 'completed')
        draft.bad = failed
        draft.usage = fields(fields(payload['usage'])['normalized'])
        const cost = priced.get(event.seq)?.cost
        if (cost !== undefined) draft.cost = cost
      }
      continue
    }

    if (event.type.startsWith('tool.call.') && event.toolCallId !== undefined) {
      let draft = tools.get(event.toolCallId)
      if (draft === undefined) {
        draft = {
          toolCallId: event.toolCallId,
          name: event.name ?? 'tool',
          startTs: event.ts,
          outcome: 'open',
          bad: false,
        }
        tools.set(event.toolCallId, draft)
      }
      if (event.name !== undefined) draft.name = event.name
      if (event.stepIndex !== undefined) draft.stepIndex ??= event.stepIndex
      // The call's bar starts when the tool began to run. The request before
      // it is the model's doing and sits inside the model call's own bar.
      if (event.type === 'tool.call.started') draft.startTs = event.ts
      const ending = TOOL_ENDINGS[event.type]
      if (ending !== undefined) {
        const isError = payload['isError'] === true
        draft.endTs = event.ts
        draft.outcome = ending === 'ok' && isError ? 'error result' : ending
        draft.bad = ending !== 'ok' || isError
        const took = count(payload['durationMs']) ?? event.durationMs
        if (took !== undefined) draft.tookMs = took
      }
    }
  }

  const rows: TraceRow[] = []
  for (const draft of models.values()) {
    const inputTokens = count(draft.usage['inputTokens'])
    const cacheReadTokens = count(draft.usage['cacheReadTokens'])
    const cacheWriteTokens = count(draft.usage['cacheWriteTokens'])
    const outputTokens = count(draft.usage['outputTokens'])
    rows.push({
      kind: 'model',
      thing: { kind: 'call', runId, stepIndex: draft.stepIndex },
      name: draft.model ?? 'model call',
      stepIndex: draft.stepIndex,
      outcome: draft.outcome,
      bad: draft.bad,
      retries: draft.retries,
      ...(inputTokens === undefined ? {} : { inputTokens }),
      ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
      ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
      ...(outputTokens === undefined ? {} : { outputTokens }),
      ...(draft.cost === undefined ? {} : { cost: draft.cost }),
      startTs: draft.startTs,
      ...(draft.endTs === undefined
        ? {}
        : { endTs: draft.endTs, tookMs: draft.endTs - draft.startTs }),
      waits: draft.waits,
    })
  }
  for (const draft of tools.values()) {
    const tookMs =
      draft.tookMs ?? (draft.endTs === undefined ? undefined : draft.endTs - draft.startTs)
    rows.push({
      kind: 'tool',
      thing: { kind: 'tool', toolCallId: draft.toolCallId },
      name: draft.name,
      ...(draft.stepIndex === undefined ? {} : { stepIndex: draft.stepIndex }),
      outcome: draft.outcome,
      bad: draft.bad,
      retries: 0,
      startTs: draft.startTs,
      ...(draft.endTs === undefined ? {} : { endTs: draft.endTs }),
      ...(tookMs === undefined ? {} : { tookMs }),
      waits: [],
    })
  }
  // By start time. A model call sorts ahead of a tool call that started in the
  // same millisecond, because the model asked for the tool.
  rows.sort(
    (a, b) => a.startTs - b.startTs || (a.kind === b.kind ? 0 : a.kind === 'model' ? -1 : 1),
  )

  return { runId, rows, startTs: startTs ?? 0, endTs, totals: totalsOf(rows) }
}

function totalsOf(rows: readonly TraceRow[]): TraceTotals {
  let inputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let amount = 0
  let currency: string | undefined
  let unpriced = 0
  for (const row of rows) {
    if (row.kind !== 'model') continue
    inputTokens += row.inputTokens ?? 0
    cacheReadTokens += row.cacheReadTokens ?? 0
    cacheWriteTokens += row.cacheWriteTokens ?? 0
    outputTokens += row.outputTokens ?? 0
    if (row.cost?.state === 'priced') {
      amount += row.cost.amount
      currency ??= row.cost.currency
    } else if (row.inputTokens !== undefined || row.outputTokens !== undefined) {
      unpriced += 1
    }
  }
  return {
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    ...(currency === undefined ? {} : { cost: { amount, currency } }),
    unpriced,
  }
}

/** Where a stretch of time sits on the axis, as percentages of the axis's length. */
export interface Span {
  readonly left: number
  readonly width: number
}

/**
 * Places a stretch on an axis. A stretch too short to see still gets a sliver,
 * so a 3 ms tool call in a 40 second run stays visible as a mark.
 */
export function spanOn(
  axis: { readonly startTs: number; readonly endTs: number },
  startTs: number,
  endTs: number,
): Span {
  const length = Math.max(1, axis.endTs - axis.startTs)
  const left = Math.min(100, Math.max(0, ((startTs - axis.startTs) / length) * 100))
  const width = Math.max(0.6, ((Math.max(endTs, startTs) - startTs) / length) * 100)
  return { left, width: Math.min(width, 100 - left) }
}
