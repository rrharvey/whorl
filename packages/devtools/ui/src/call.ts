/**
 * Everything the record says about one model call, gathered from the events
 * of its step: what was asked, how it was answered, what it used and how the
 * time went.
 *
 * Nothing here is estimated. A figure the record does not hold is left out,
 * and a figure worked out from two timestamps names both, so a reader can
 * check it against the events. Framework-free and unit-tested.
 */

import type { TimelineModelCall } from '../../dist/advanced.js'
import type { FoldEvent } from './folds.js'

/** What reading a call needs off an event: the fold fields, and its place in its stream. */
export type TraceEvent = FoldEvent & { readonly seq: number }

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

/** One attempt that failed and was sent again, as `model.request.retried` recorded it. */
export interface Retry {
  readonly ts: number
  readonly attempt?: number
  readonly code?: string
  readonly message?: string
  /** The provider's HTTP status. Absent when the failure had no response. */
  readonly status?: number
  /** How long the provider asked to wait. */
  readonly retryAfterMs?: number
  /** How long the run did wait before the next attempt. */
  readonly delayMs?: number
}

/**
 * One stretch of a call's time. `from` names the two recorded moments the
 * stretch runs between.
 */
export interface Phase {
  readonly kind:
    | 'assembly'
    | 'attempt'
    | 'response'
    | 'wait'
    | 'first-token'
    | 'streaming'
    | 'closing'
  readonly label: string
  readonly from: string
  readonly startTs: number
  readonly endTs: number
  readonly ms: number
}

export interface Usage {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  /** The part of `outputTokens` spent reasoning, where the provider reported it. */
  readonly reasoningTokens?: number
}

export interface CallDetail<E extends TraceEvent = TraceEvent> {
  readonly runId: string
  readonly stepIndex: number
  /** Every event of the step on this path, in order. */
  readonly events: readonly E[]
  readonly assembled?: E
  readonly request?: E
  /** `model.response.completed` or `model.response.failed`. Absent while the call is open. */
  readonly response?: E
  readonly failed: boolean
  readonly model?: string
  readonly providerId?: string
  /** The size of the request body, off `model.request.started`. */
  readonly renderedBytes?: number
  readonly stopReason?: string
  readonly deltaCount?: number
  /** The provider's token counts in whorl's own field names. Absent when none were reported. */
  readonly usage?: Usage
  /** The provider's usage object as it sent it. */
  readonly providerUsage?: unknown
  /** On a failed or abandoned call: the failure's code, message, HTTP status and whether it could be retried. */
  readonly failure?: {
    readonly code?: string
    readonly message?: string
    readonly status?: number
    readonly retriable?: boolean
  }
  /** The process that sent the request died, and recovery closed it later. */
  readonly abandoned?: true
  /** On a failed call: the output that streamed before it failed, as recorded. */
  readonly partial?: readonly unknown[]
  /** Set when the model wrote something shaped like a tool call that could not be read as one. */
  readonly missedToolCall?: unknown
  /** Set when the step had a reply schema and the reply missed it: the text, and what was wrong. */
  readonly invalidReply?: unknown
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
  readonly retries: readonly Retry[]
  /** The message the step appended with the model's answer. */
  readonly replyNodeId?: string
  /** The step's `guardrail.evaluated` events. */
  readonly guardrails: readonly E[]
  /** The step's tool call ids, in the order the model asked for them. */
  readonly toolCallIds: readonly string[]
  /** Request sent to response recorded. */
  readonly latencyMs?: number
  readonly phases: readonly Phase[]
  /** The call's price and the rates behind it, when the timeline carried them. */
  readonly priced?: TimelineModelCall
}

/**
 * Gathers one step's model call. `undefined` when the path holds no event of
 * that step, which is a step down a way the screen is not following.
 */
export function callDetail<E extends TraceEvent>(
  events: readonly E[],
  runId: string,
  stepIndex: number,
  calls: readonly TimelineModelCall[] = [],
): CallDetail<E> | undefined {
  const own: E[] = []
  let replyNodeId: string | undefined
  for (const event of events) {
    if (event.runId === runId && event.stepIndex === stepIndex) {
      own.push(event)
      continue
    }
    // The answer is a conversation event. It carries the run that caused it
    // and the step, and no run id of its own.
    if (
      event.type === 'message.appended' &&
      event.causedByRunId === runId &&
      event.stepIndex === stepIndex &&
      event.nodeId !== undefined &&
      fields(event.payload)['role'] === 'assistant'
    ) {
      replyNodeId ??= event.nodeId
    }
  }
  if (own.length === 0) return undefined

  const find = (type: string): E | undefined => own.find((event) => event.type === type)
  const assembled = find('context.assembled')
  const request = find('model.request.started')
  const response =
    own.findLast(
      (event) =>
        event.type === 'model.response.completed' ||
        event.type === 'model.response.failed' ||
        event.type === 'model.request.abandoned',
    ) ?? undefined
  const abandoned = response?.type === 'model.request.abandoned'
  const failed = response?.type === 'model.response.failed' || abandoned
  const asked = fields(request?.payload)
  const answered = fields(response?.payload)
  const usageFields = fields(fields(answered['usage'])['normalized'])
  const usage = usageOf(usageFields)

  const retries: Retry[] = []
  for (const event of own) {
    if (event.type !== 'model.request.retried') continue
    const payload = fields(event.payload)
    retries.push({
      ts: event.ts,
      ...kept('attempt', count(payload['attempt'])),
      ...kept('code', text(payload['code'])),
      ...kept('message', text(payload['message'])),
      ...kept('status', count(payload['status'])),
      ...kept('retryAfterMs', count(payload['retryAfterMs'])),
      ...kept('delayMs', count(payload['delayMs'])),
    })
  }

  const firstTokenAt = count(answered['firstTokenAt'])
  const lastTokenAt = count(answered['lastTokenAt'])
  const toolCallIds: string[] = []
  for (const event of own) {
    if (event.type !== 'tool.call.requested' || event.toolCallId === undefined) continue
    if (!toolCallIds.includes(event.toolCallId)) toolCallIds.push(event.toolCallId)
  }
  const priced =
    response === undefined
      ? undefined
      : calls.find((call) => String(call.runId) === runId && call.seq === response.seq)

  const parts: unknown = answered['parts']
  const streamed: readonly unknown[] = Array.isArray(parts) ? parts : []
  const failureCode = text(answered['code'])
  const failureMessage = text(answered['message'])
  const failureStatus = count(answered['status'])

  return {
    runId,
    stepIndex,
    events: own,
    ...kept('assembled', assembled),
    ...kept('request', request),
    ...kept('response', response),
    failed,
    ...kept('model', text(asked['model']) ?? text(fields(assembled?.payload)['model'])),
    ...kept(
      'providerId',
      text(asked['providerId']) ?? text(fields(assembled?.payload)['providerId']),
    ),
    ...kept('renderedBytes', count(asked['renderedBytes'])),
    ...kept('stopReason', text(answered['stopReason'])),
    ...kept('deltaCount', count(answered['deltaCount'])),
    ...kept('usage', usage),
    ...kept('providerUsage', fields(answered['usage'])['provider']),
    ...(failed
      ? {
          failure: {
            ...kept('code', failureCode),
            ...kept('message', failureMessage),
            ...kept('status', failureStatus),
            ...kept(
              'retriable',
              typeof answered['retriable'] === 'boolean' ? answered['retriable'] : undefined,
            ),
          },
        }
      : {}),
    ...(abandoned ? { abandoned: true as const } : {}),
    ...(response?.type === 'model.response.failed' && streamed.length > 0
      ? { partial: streamed }
      : {}),
    ...kept('missedToolCall', answered['missedToolCall']),
    ...kept('invalidReply', answered['invalidReply']),
    ...kept('firstTokenAt', firstTokenAt),
    ...kept('lastTokenAt', lastTokenAt),
    retries,
    ...kept('replyNodeId', replyNodeId),
    guardrails: own.filter((event) => event.type === 'guardrail.evaluated'),
    toolCallIds,
    ...kept(
      'latencyMs',
      request === undefined || response === undefined ? undefined : response.ts - request.ts,
    ),
    phases: phasesOf(own, request, response, retries, firstTokenAt, lastTokenAt),
    ...kept('priced', priced),
  }
}

function usageOf(normalized: Record<string, unknown>): Usage | undefined {
  const usage: Usage = {
    ...kept('inputTokens', count(normalized['inputTokens'])),
    ...kept('outputTokens', count(normalized['outputTokens'])),
    ...kept('cacheReadTokens', count(normalized['cacheReadTokens'])),
    ...kept('cacheWriteTokens', count(normalized['cacheWriteTokens'])),
    ...kept('reasoningTokens', count(normalized['reasoningTokens'])),
  }
  return Object.keys(usage).length === 0 ? undefined : usage
}

/** Leaves a field out altogether when the record did not carry it. */
function kept<K extends string, T>(key: K, value: T | undefined): { [P in K]?: T } {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an object with the one key, or none
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: T }
}

/**
 * Splits a call's time into the stretches the record can tell apart.
 *
 * Before the request there is assembly: the step starting to the request
 * going out. Each failed attempt is a stretch, and so is the wait after it.
 * The last attempt splits at the first and last token when the provider
 * reported them. A stretch whose ends were not both recorded is left out, and
 * a stretch that would run backwards, from a clock that was adjusted, is left
 * out as well.
 */
function phasesOf(
  own: readonly TraceEvent[],
  request: TraceEvent | undefined,
  response: TraceEvent | undefined,
  retries: readonly Retry[],
  firstTokenAt: number | undefined,
  lastTokenAt: number | undefined,
): readonly Phase[] {
  const phases: Phase[] = []
  const add = (
    kind: Phase['kind'],
    label: string,
    from: string,
    startTs: number,
    endTs: number,
  ): void => {
    if (endTs < startTs) return
    phases.push({ kind, label, from, startTs, endTs, ms: endTs - startTs })
  }

  const stepStarted = own.find((event) => event.type === 'step.started')
  if (stepStarted !== undefined && request !== undefined) {
    add(
      'assembly',
      'getting the request ready',
      'step start → request sent',
      stepStarted.ts,
      request.ts,
    )
  }
  if (request === undefined) return phases

  let attemptStart = request.ts
  for (const [index, retry] of retries.entries()) {
    const number = retry.attempt ?? index + 1
    add(
      'attempt',
      `attempt ${number}, ${retry.code ?? 'failed'}`,
      index === 0 ? 'request sent → failed' : 'end of the wait → failed',
      attemptStart,
      retry.ts,
    )
    const delay = retry.delayMs ?? 0
    if (delay > 0) {
      add(
        'wait',
        `wait before attempt ${number + 1}`,
        'the planned wait',
        retry.ts,
        retry.ts + delay,
      )
    }
    attemptStart = retry.ts + delay
  }
  if (response === undefined) return phases

  const sent = retries.length === 0 ? 'request sent' : 'end of the last wait'
  const closed = response.type === 'model.response.completed' ? 'end of the answer' : 'failure'
  const inside = (at: number | undefined): at is number =>
    at !== undefined && at >= attemptStart && at <= response.ts
  if (inside(firstTokenAt)) {
    add('first-token', 'to first token', `${sent} → first token`, attemptStart, firstTokenAt)
    if (inside(lastTokenAt) && lastTokenAt >= firstTokenAt) {
      add('streaming', 'streaming', 'first token → last token', firstTokenAt, lastTokenAt)
      add('closing', 'after last token', `last token → ${closed}`, lastTokenAt, response.ts)
    } else {
      add('streaming', 'streaming', `first token → ${closed}`, firstTokenAt, response.ts)
    }
  } else {
    add(
      // An attempt is drawn as a failure, so one that was answered is not one.
      response.type === 'model.response.completed' ? 'response' : 'attempt',
      retries.length === 0 ? 'request to response' : `attempt ${retries.length + 1}`,
      `${sent} → ${closed}`,
      attemptStart,
      response.ts,
    )
  }
  return phases
}

/**
 * One guardrail check, read off its `guardrail.evaluated`. It says what the
 * check was given and what it decided. A model call the host made inside the
 * check is not here, because whorl never saw it.
 */
export interface GuardrailCheck<E extends TraceEvent = TraceEvent> {
  readonly event: E
  readonly guardrailId?: string
  readonly guardrailVersion?: string
  /** `allow`, `replace`, `edit`, `error` or `retry`, or a verdict a newer build wrote. */
  readonly verdict: string
  readonly reasons: readonly string[]
  readonly durationMs?: number
  /** On a retry: the note the host wrote for the model, as the event recorded it. */
  readonly note?: unknown
  /** On a retry: what the loop did with it. */
  readonly retry?: GuardrailRetryFacts
  /**
   * Set when the check judged the text a tool's result offered to end the
   * turn with: the call whose result offered it. Absent on a reply check.
   */
  readonly fromToolCall?: string
  /** The last node of the path the check read. */
  readonly headNodeId?: string
  /** The calls the model asked for beside the text. */
  readonly toolCallIds: readonly string[]
  /** What the model wrote, kept off the conversation, on a replace, an edit or an error. */
  readonly withheld?: unknown
}

/**
 * What the loop did with a retry, off the event's `retry` field. `retried`
 * ran the step again with the note. `fallback` used the verdict in `applied`,
 * for the reason in `fallbackReason`.
 */
export interface GuardrailRetryFacts {
  readonly outcome: string
  readonly retriesUsed?: number
  readonly maxRetries?: number
  readonly fallbackReason?: string
  readonly applied?: string
}

function retryFacts(value: unknown): GuardrailRetryFacts | undefined {
  const retry = fields(value)
  const outcome = text(retry['outcome'])
  if (outcome === undefined) return undefined
  return {
    outcome,
    ...kept('retriesUsed', count(retry['retriesUsed'])),
    ...kept('maxRetries', count(retry['maxRetries'])),
    ...kept('fallbackReason', text(retry['fallbackReason'])),
    ...kept('applied', text(retry['applied'])),
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

export function guardrailCheck<E extends TraceEvent>(event: E): GuardrailCheck<E> {
  const payload = fields(event.payload)
  const guardrailId = text(payload['guardrailId'])
  const guardrailVersion = text(payload['guardrailVersion'])
  const durationMs = count(payload['durationMs'])
  const headNodeId = text(payload['headNodeId'])
  return {
    event,
    ...kept('guardrailId', guardrailId),
    ...kept('guardrailVersion', guardrailVersion),
    verdict: text(payload['verdict']) ?? 'unknown',
    reasons: strings(payload['reasons']),
    ...kept('durationMs', durationMs),
    ...kept('headNodeId', headNodeId),
    toolCallIds: strings(payload['toolCallIds']),
    ...(payload['withheld'] === undefined ? {} : { withheld: payload['withheld'] }),
    ...(payload['note'] === undefined ? {} : { note: payload['note'] }),
    ...kept('retry', retryFacts(payload['retry'])),
    ...kept(
      'fromToolCall',
      payload['subject'] === 'ending' ? text(payload['fromToolCall']) : undefined,
    ),
  }
}

/** One step event with how long after the event before it, for the Timing tab's list. */
export interface StepEventLine<E extends TraceEvent = TraceEvent> {
  readonly event: E
  /** Milliseconds since the previous event of the step. Absent on the first. */
  readonly gapMs?: number
  /** Milliseconds since the step's first event. */
  readonly offsetMs: number
}

export function stepEventLines<E extends TraceEvent>(events: readonly E[]): StepEventLine<E>[] {
  const first = events[0]?.ts ?? 0
  return events.map((event, index) => {
    const before = events[index - 1]
    return {
      event,
      ...(before === undefined ? {} : { gapMs: event.ts - before.ts }),
      offsetMs: event.ts - first,
    }
  })
}

/** One line of the usage table: a token count, its rate, and what it cost. */
export interface UsageLine {
  /** The usage field's name. */
  readonly field: 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens'
  readonly tokens?: number
  /** The price sheet's rate per million tokens. */
  readonly ratePerMillion?: number
  readonly cost?: number
}

/**
 * The four priced usage fields as a table. Every adapter reports `inputTokens`
 * without cache reads and cache writes, so the three input rows add up to
 * everything the request sent. `reasoningTokens` is not a row, because it is
 * part of `outputTokens` and has no price of its own.
 */
export function usageLines(call: CallDetail): readonly UsageLine[] {
  const usage = call.usage ?? {}
  const rates = call.priced?.rates
  const cost = call.priced?.cost
  const breakdown = cost?.state === 'priced' ? cost.breakdown : undefined
  const line = (
    field: UsageLine['field'],
    tokens: number | undefined,
    ratePerMillion: number | undefined,
    spent: number | undefined,
  ): UsageLine => ({
    field,
    ...kept('tokens', tokens),
    ...kept('ratePerMillion', ratePerMillion),
    ...kept('cost', spent),
  })
  return [
    line('inputTokens', usage.inputTokens, rates?.inputPerMillion, breakdown?.input),
    line(
      'cacheReadTokens',
      usage.cacheReadTokens,
      rates?.cacheReadPerMillion,
      breakdown?.cacheRead,
    ),
    line(
      'cacheWriteTokens',
      usage.cacheWriteTokens,
      rates?.cacheWritePerMillion,
      breakdown?.cacheWrite,
    ),
    line('outputTokens', usage.outputTokens, rates?.outputPerMillion, breakdown?.output),
  ]
}

/** Everything the request sent: fresh input, cache reads and cache writes. */
export function inputTotal(usage: Usage | undefined): number {
  return (usage?.inputTokens ?? 0) + (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0)
}
