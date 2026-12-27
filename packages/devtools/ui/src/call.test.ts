import type { TimelineModelCall } from '../../dist/advanced.js'
import { describe, expect, it } from 'vitest'
import { callDetail, guardrailCheck, inputTotal, stepEventLines, usageLines } from './call.js'
import type { TraceEvent } from './call.js'

const event = (
  seq: number,
  ts: number,
  type: string,
  extra: Partial<TraceEvent> = {},
  payload: unknown = {},
): TraceEvent => ({ seq, ts, type, payload, ...extra })

const step = { runId: 'r1', stepIndex: 0 }

// One model call that is rate limited once, waits, then streams an answer.
const events: readonly TraceEvent[] = [
  event(1, 100, 'run.started', { runId: 'r1' }),
  event(2, 110, 'step.started', step),
  event(3, 120, 'context.assembled', step, { model: 'nimbus-large', providerId: 'nimbus' }),
  event(4, 130, 'model.request.started', step, {
    providerId: 'nimbus',
    model: 'nimbus-large',
    renderedBytes: 420,
  }),
  event(5, 180, 'model.request.retried', step, {
    attempt: 1,
    code: 'rate-limited',
    message: 'slow down',
    status: 429,
    retryAfterMs: 80,
    delayMs: 100,
  }),
  event(6, 400, 'model.response.completed', step, {
    stopReason: 'tool-use',
    usage: {
      normalized: { inputTokens: 300, outputTokens: 50, cacheReadTokens: 1200 },
      provider: { prompt_tokens: 1500 },
    },
    firstTokenAt: 320,
    lastTokenAt: 390,
    deltaCount: 9,
  }),
  event(
    2,
    405,
    'message.appended',
    { causedByRunId: 'r1', stepIndex: 0, nodeId: 'n2' },
    {
      role: 'assistant',
    },
  ),
  event(7, 410, 'tool.call.requested', { ...step, toolCallId: 't1', name: 'forecast' }),
  event(8, 420, 'guardrail.evaluated', step),
  event(9, 500, 'step.started', { runId: 'r1', stepIndex: 1 }),
]

const CALL: TimelineModelCall = {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a run id is a branded string the browser never mints
  runId: 'r1' as TimelineModelCall['runId'],
  seq: 6,
  cost: {
    state: 'priced',
    priceSheetVersion: 'sheet-1',
    currency: 'USD',
    amount: 0.00124,
    breakdown: { input: 0.0006, output: 0.0004, cacheRead: 0.00024 },
  },
  rates: { inputPerMillion: 2, outputPerMillion: 8, cacheReadPerMillion: 0.2 },
}

describe('callDetail', () => {
  const call = callDetail(events, 'r1', 0, [CALL])

  it('is undefined for a step the path does not hold', () => {
    expect(callDetail(events, 'r1', 7)).toBeUndefined()
    expect(callDetail(events, 'r9', 0)).toBeUndefined()
  })

  it("gathers the step's own events and leaves the next step's out", () => {
    expect(call?.events.map((each) => each.seq)).toStrictEqual([2, 3, 4, 5, 6, 7, 8])
  })

  it('reads what was asked and how it was answered off the record', () => {
    expect(call).toMatchObject({
      model: 'nimbus-large',
      providerId: 'nimbus',
      renderedBytes: 420,
      stopReason: 'tool-use',
      deltaCount: 9,
      failed: false,
      usage: { inputTokens: 300, outputTokens: 50, cacheReadTokens: 1200 },
      providerUsage: { prompt_tokens: 1500 },
      latencyMs: 270,
      replyNodeId: 'n2',
      toolCallIds: ['t1'],
    })
    expect(call?.guardrails).toHaveLength(1)
    expect(call?.priced).toBe(CALL)
  })

  it('keeps every field of a retry', () => {
    expect(call?.retries).toStrictEqual([
      {
        ts: 180,
        attempt: 1,
        code: 'rate-limited',
        message: 'slow down',
        status: 429,
        retryAfterMs: 80,
        delayMs: 100,
      },
    ])
  })

  it('splits the time into stretches that add up to the whole step', () => {
    expect(call?.phases.map((phase) => [phase.kind, phase.label, phase.ms])).toStrictEqual([
      ['assembly', 'getting the request ready', 20],
      ['attempt', 'attempt 1, rate-limited', 50],
      ['wait', 'wait before attempt 2', 100],
      ['first-token', 'to first token', 40],
      ['streaming', 'streaming', 70],
      ['closing', 'after last token', 10],
    ])
    expect(call?.phases.at(3)?.from).toBe('end of the last wait → first token')
  })

  it('shows one stretch from request to response when no token times were recorded', () => {
    const plain = callDetail(
      [
        event(1, 10, 'model.request.started', step),
        event(2, 90, 'model.response.completed', step, { stopReason: 'end' }),
      ],
      'r1',
      0,
    )
    expect(plain?.phases.map((phase) => [phase.label, phase.from, phase.ms])).toStrictEqual([
      ['request to response', 'request sent → end of the answer', 80],
    ])
    // Drawn as an answer. Only an attempt that failed is drawn as one.
    expect(plain?.phases[0]?.kind).toBe('response')
    expect(plain?.usage).toBeUndefined()
  })

  it('leaves out a token time that falls outside the last attempt', () => {
    const odd = callDetail(
      [
        event(1, 10, 'model.request.started', step),
        event(2, 90, 'model.response.completed', step, { firstTokenAt: 5 }),
      ],
      'r1',
      0,
    )
    expect(odd?.phases.map((phase) => phase.kind)).toStrictEqual(['response'])
  })

  it('carries the failure of a call that failed', () => {
    const failed = callDetail(
      [
        event(1, 10, 'model.request.started', step),
        event(2, 30, 'model.response.failed', step, {
          code: 'overloaded',
          message: 'try later',
          status: 529,
        }),
      ],
      'r1',
      0,
    )
    expect(failed?.failed).toBe(true)
    expect(failed?.failure).toStrictEqual({ code: 'overloaded', message: 'try later', status: 529 })
    expect(failed?.phases.at(-1)?.from).toBe('request sent → failure')
  })

  it('has no response and no latency while the call is open', () => {
    const open = callDetail([event(1, 10, 'model.request.started', step)], 'r1', 0)
    expect(open?.response).toBeUndefined()
    expect(open?.latencyMs).toBeUndefined()
    expect(open?.phases).toStrictEqual([])
  })
})

describe('usageLines', () => {
  it('pairs each usage field with its rate and its share of the cost', () => {
    const call = callDetail(events, 'r1', 0, [CALL])
    expect(call === undefined ? [] : usageLines(call)).toStrictEqual([
      { field: 'inputTokens', tokens: 300, ratePerMillion: 2, cost: 0.0006 },
      { field: 'cacheReadTokens', tokens: 1200, ratePerMillion: 0.2, cost: 0.00024 },
      { field: 'cacheWriteTokens' },
      { field: 'outputTokens', tokens: 50, ratePerMillion: 8, cost: 0.0004 },
    ])
  })

  it('lists the counts alone when the call has no price', () => {
    const call = callDetail(events, 'r1', 0)
    expect(call === undefined ? [] : usageLines(call)).toStrictEqual([
      { field: 'inputTokens', tokens: 300 },
      { field: 'cacheReadTokens', tokens: 1200 },
      { field: 'cacheWriteTokens' },
      { field: 'outputTokens', tokens: 50 },
    ])
  })
})

describe('inputTotal', () => {
  it('adds fresh input, cache reads and cache writes', () => {
    expect(inputTotal({ inputTokens: 300, cacheReadTokens: 1200, cacheWriteTokens: 64 })).toBe(1564)
    expect(inputTotal(undefined)).toBe(0)
  })
})

describe('stepEventLines', () => {
  it('times each event from the one before it and from the first', () => {
    const lines = stepEventLines(events.slice(1, 4))
    expect(lines.map((line) => [line.event.type, line.offsetMs, line.gapMs])).toStrictEqual([
      ['step.started', 0, undefined],
      ['context.assembled', 10, 10],
      ['model.request.started', 20, 10],
    ])
  })
})

describe('guardrailCheck', () => {
  it('reads what the check was given and what it decided', () => {
    const withheld = { kind: 'inline', data: 'See example.com.', tags: ['internal'] }
    const check = guardrailCheck(
      event(
        8,
        420,
        'guardrail.evaluated',
        { runId: 'r1', stepIndex: 0 },
        {
          guardrailId: 'no-links',
          guardrailVersion: '2',
          verdict: 'replace',
          reasons: ['link'],
          durationMs: 35,
          headNodeId: 'n1',
          toolCallIds: ['t1'],
          withheld,
        },
      ),
    )
    expect(check).toMatchObject({
      guardrailId: 'no-links',
      guardrailVersion: '2',
      verdict: 'replace',
      reasons: ['link'],
      durationMs: 35,
      headNodeId: 'n1',
      toolCallIds: ['t1'],
      withheld,
    })
  })

  it('reads an event an older build wrote, with only its verdict', () => {
    const check = guardrailCheck(event(8, 420, 'guardrail.evaluated', {}, { verdict: 'allow' }))
    expect(check).toMatchObject({ verdict: 'allow', reasons: [], toolCallIds: [] })
    expect(check.durationMs).toBeUndefined()
    expect(check.headNodeId).toBeUndefined()
  })
})
