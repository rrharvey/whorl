import type { TimelineModelCall } from '@rrharvey/whorl-devtools'
import { describe, expect, it } from 'vitest'
import { buildTrace, spanOn, type TraceEvent } from './trace.js'

const event = (
  seq: number,
  ts: number,
  type: string,
  extra: Partial<TraceEvent> = {},
  payload: unknown = {},
): TraceEvent => ({ seq, ts, type, payload, ...extra })

const usage = (normalized: Record<string, number>) => ({ usage: { normalized } })

// One run of two steps. Step 0 is sent twice and asks for two tools that run
// side by side. Step 1 answers.
const events: readonly TraceEvent[] = [
  event(1, 100, 'run.started', { runId: 'r1' }),
  event(2, 110, 'step.started', { runId: 'r1', stepIndex: 0 }),
  event(3, 120, 'model.request.started', { runId: 'r1', stepIndex: 0 }, { model: 'nimbus-large' }),
  event(4, 150, 'model.request.retried', { runId: 'r1', stepIndex: 0 }, { delayMs: 40 }),
  event(
    5,
    300,
    'model.response.completed',
    { runId: 'r1', stepIndex: 0 },
    {
      stopReason: 'tool-use',
      ...usage({ inputTokens: 900, outputTokens: 40, cacheWriteTokens: 600 }),
    },
  ),
  event(6, 301, 'tool.call.requested', {
    runId: 'r1',
    stepIndex: 0,
    toolCallId: 't1',
    name: 'forecast',
  }),
  event(7, 301, 'tool.call.requested', {
    runId: 'r1',
    stepIndex: 0,
    toolCallId: 't2',
    name: 'tides',
  }),
  event(8, 310, 'tool.call.started', { runId: 'r1', stepIndex: 0, toolCallId: 't1' }),
  event(9, 312, 'tool.call.started', { runId: 'r1', stepIndex: 0, toolCallId: 't2' }),
  event(
    10,
    340,
    'tool.call.completed',
    { runId: 'r1', stepIndex: 0, toolCallId: 't2' },
    { durationMs: 27, isError: true },
  ),
  event(11, 360, 'tool.call.completed', { runId: 'r1', stepIndex: 0, toolCallId: 't1' }),
  event(12, 370, 'model.request.started', { runId: 'r1', stepIndex: 1 }, { model: 'nimbus-large' }),
  event(
    13,
    500,
    'model.response.completed',
    { runId: 'r1', stepIndex: 1 },
    { stopReason: 'end', ...usage({ inputTokens: 100, outputTokens: 60, cacheReadTokens: 1500 }) },
  ),
  event(14, 510, 'run.completed', { runId: 'r1' }),
  // Another run's call, which the trace of r1 leaves out.
  event(3, 900, 'model.request.started', { runId: 'r2', stepIndex: 0 }, { model: 'nimbus-small' }),
]

const priced = (seq: number, amount: number): TimelineModelCall => ({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a run id is a branded string the browser never mints
  runId: 'r1' as TimelineModelCall['runId'],
  seq,
  cost: {
    state: 'priced',
    priceSheetVersion: 'sheet-1',
    currency: 'USD',
    amount,
    breakdown: { input: amount / 2, output: amount / 2 },
  },
})

describe('buildTrace', () => {
  const trace = buildTrace(events, 'r1', [priced(5, 0.002)])

  it('lists model calls and tool calls in the order they started', () => {
    expect(trace.rows.map((row) => `${row.kind} ${row.name} ${row.startTs}`)).toStrictEqual([
      'model nimbus-large 120',
      'tool forecast 310',
      'tool tides 312',
      'model nimbus-large 370',
    ])
  })

  it('takes the ends of the time axis from the run, not from its calls', () => {
    expect([trace.startTs, trace.endTs]).toStrictEqual([100, 510])
  })

  it("shows each row's outcome in the record's own word", () => {
    expect(trace.rows.map((row) => [row.outcome, row.bad])).toStrictEqual([
      ['tool-use', false],
      ['ok', false],
      ['error result', true],
      ['end', false],
    ])
  })

  it('counts a retry and marks the wait that followed it', () => {
    const first = trace.rows[0]
    expect(first?.retries).toBe(1)
    expect(first?.waits).toStrictEqual([{ startTs: 150, endTs: 190 }])
    expect(first?.tookMs).toBe(180)
  })

  it("prefers a tool call's own durationMs over the gap between its events", () => {
    expect(trace.rows.map((row) => row.tookMs)).toStrictEqual([180, 50, 27, 130])
  })

  it('adds up every usage field, and counts the calls that have no price', () => {
    expect(trace.totals).toStrictEqual({
      inputTokens: 1000,
      cacheReadTokens: 1500,
      cacheWriteTokens: 600,
      outputTokens: 100,
      cost: { amount: 0.002, currency: 'USD' },
      unpriced: 1,
    })
  })

  it('leaves a call that has not ended open, with no end and no duration', () => {
    const open = buildTrace(events, 'r2').rows
    expect(open).toHaveLength(1)
    expect(open[0]?.outcome).toBe('open')
    expect(open[0]?.endTs).toBeUndefined()
    expect(open[0]?.tookMs).toBeUndefined()
  })

  it('marks a failed call and a denied tool call as bad', () => {
    const rows = buildTrace(
      [
        event(1, 10, 'model.request.started', { runId: 'r3', stepIndex: 0 }),
        event(2, 20, 'model.response.failed', { runId: 'r3', stepIndex: 0 }),
        event(3, 30, 'tool.call.requested', { runId: 'r3', toolCallId: 't9', name: 'send' }),
        event(4, 40, 'tool.call.denied', { runId: 'r3', toolCallId: 't9' }),
      ],
      'r3',
    ).rows
    expect(rows.map((row) => [row.name, row.outcome, row.bad])).toStrictEqual([
      ['model call', 'failed', true],
      ['send', 'denied', true],
    ])
  })

  it('gives a response whose request is off the path the length the trace measured', () => {
    const rows = buildTrace(
      [event(5, 400, 'model.response.completed', { runId: 'r4', stepIndex: 2, durationMs: 150 })],
      'r4',
    ).rows
    expect([rows[0]?.startTs, rows[0]?.endTs, rows[0]?.tookMs]).toStrictEqual([250, 400, 150])
  })
})

describe('spanOn', () => {
  const axis = { startTs: 1000, endTs: 2000 }

  it('places a stretch as percentages of the axis', () => {
    expect(spanOn(axis, 1250, 1750)).toStrictEqual({ left: 25, width: 50 })
  })

  it('gives a stretch too short to see a sliver', () => {
    expect(spanOn(axis, 1500, 1501)).toStrictEqual({ left: 50, width: 0.6 })
  })

  it('keeps a stretch inside the axis', () => {
    expect(spanOn(axis, 1900, 2400)).toStrictEqual({ left: 90, width: 10 })
    expect(spanOn(axis, 2000, 2000)).toStrictEqual({ left: 100, width: 0 })
  })

  it('copes with an axis of no length', () => {
    expect(spanOn({ startTs: 5, endTs: 5 }, 5, 5)).toStrictEqual({ left: 0, width: 0.6 })
  })
})
