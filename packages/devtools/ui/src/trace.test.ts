import { describe, expect, it } from 'vitest'
import { modelNode, recordNode, report, rollup, tokens, toolNode } from './fixtures.test-support.js'
import { buildTrace, runRow, spanOn } from './trace.js'

// A run of two steps. Step 0 sends its request twice and asks for a forecast.
// The forecast tool makes two outside calls the host recorded, and starts a
// run beneath it. Step 1 answers.
const child = report('r1-child', 330, 350, [[modelNode(332, 348, { amount: 0.0005 })]], {
  cost: rollup({ amount: 0.0005 }),
  tokens: { modelCalls: tokens({ inputTokens: 100, outputTokens: 10 }), hostRecords: tokens() },
})

const run = report(
  'r1',
  100,
  510,
  [
    [
      {
        kind: 'before-request',
        span: { startTs: 100, endTs: 120, tookMs: 20 },
        deviations: 1,
        children: [],
      },
      modelNode(120, 300, {
        amount: 0.002,
        stopReason: 'tool-use',
        retryCount: 1,
        retryWaitMs: 40,
        usage: { inputTokens: 900, outputTokens: 40, cacheWriteTokens: 600 },
      }),
      toolNode('t1', 'forecast', 310, 360, {
        outsideMs: 15,
        ownMs: 15,
        cost: rollup({
          amount: 0.0045,
          parts: { modelCalls: 0, hostRecords: 0.002, hostStated: 0.002, subRuns: 0.0005 },
        }),
        children: [
          recordNode(
            {
              id: 'rec-search',
              runId: 'r1',
              toolCallId: 't1',
              label: 'forecast search',
              ts: 312,
              endedTs: 322,
            },
            {
              basis: 'priced',
              figure: {
                state: 'priced',
                currency: 'USD',
                amount: 0.002,
                priceSheetVersion: 'test@1',
                breakdown: { input: 0, output: 0 },
              },
            },
          ),
          recordNode(
            {
              id: 'rec-tile',
              runId: 'r1',
              toolCallId: 't1',
              label: 'map tile',
              ts: 324,
              endedTs: 329,
            },
            { basis: 'stated', currency: 'USD', amount: 0.002 },
          ),
          { kind: 'sub-run', report: child },
        ],
      }),
    ],
    [
      modelNode(370, 500, {
        amount: 0.001,
        usage: { inputTokens: 100, outputTokens: 60, cacheReadTokens: 1500 },
      }),
      {
        kind: 'guardrail',
        span: { startTs: 500, endTs: 505, tookMs: 5 },
        guardrailId: 'tone',
        verdict: 'allow',
        children: [],
      },
    ],
  ],
  {
    cost: rollup({
      amount: 0.0075,
      parts: { modelCalls: 0.003, hostRecords: 0.002, hostStated: 0.002, subRuns: 0.0005 },
    }),
    tokens: {
      modelCalls: tokens({
        inputTokens: 1100,
        outputTokens: 110,
        cacheReadTokens: 1500,
        cacheWriteTokens: 600,
      }),
      hostRecords: tokens(),
    },
  },
)

describe('buildTrace', () => {
  const trace = buildTrace(run)

  it('lays the report out as rows, each nested where it ran', () => {
    expect(
      trace.rows.map((row) => `${'  '.repeat(row.depth)}${row.kind} ${row.name}`),
    ).toStrictEqual([
      'model nimbus-large',
      'tool forecast',
      '  record forecast search',
      '  record map tile',
      '  run started by this run',
      '    model nimbus-large',
      'model nimbus-large',
      'guardrail tone',
    ])
  })

  it('opens each row on its call, its tool call or its run, and a record by its id', () => {
    expect(trace.rows.map((row) => row.thing ?? row.recordId)).toStrictEqual([
      { kind: 'call', runId: 'r1', stepIndex: 0 },
      { kind: 'tool', toolCallId: 't1' },
      'rec-search',
      'rec-tile',
      { kind: 'run', runId: 'r1-child' },
      { kind: 'call', runId: 'r1-child', stepIndex: 0 },
      { kind: 'call', runId: 'r1', stepIndex: 1 },
      { kind: 'call', runId: 'r1', stepIndex: 1 },
    ])
  })

  it('takes the ends of the time axis from the run', () => {
    expect([trace.startTs, trace.endTs]).toStrictEqual([100, 510])
  })

  it("shows each row's outcome in the record's own word", () => {
    expect(trace.rows.map((row) => row.outcome)).toStrictEqual([
      'tool-use',
      'ok',
      'completed',
      'completed',
      'succeeded',
      'end',
      'end',
      'allow',
    ])
  })

  it('carries the retries and the wait the adapter planned', () => {
    const first = trace.rows[0]
    expect([first?.retries, first?.retryWaitMs, first?.tookMs]).toStrictEqual([1, 40, 180])
  })

  it('gives a tool call its outside time, its own time and everything under it', () => {
    const tool = trace.rows[1]
    expect([tool?.outsideMs, tool?.ownMs]).toStrictEqual([15, 15])
    expect(tool?.cost?.kind === 'rollup' ? tool.cost.cost.total?.amount : undefined).toBe(0.0045)
  })

  it("totals the run's complete cost and every token, runs beneath included", () => {
    expect(trace.cost.total?.amount).toBe(0.0075)
    expect(trace.tokens).toStrictEqual({
      inputTokens: 1100,
      outputTokens: 110,
      cacheReadTokens: 1500,
      cacheWriteTokens: 600,
    })
  })

  it('leaves an open run open, stretching its axis to the last thing seen', () => {
    const open = buildTrace(
      report('r2', 900, undefined, [
        [modelNode(910, 950, { outcome: 'open', span: { startTs: 910 } })],
      ]),
    )
    expect(open.rows[0]?.outcome).toBe('open')
    expect(open.rows[0]?.endTs).toBeUndefined()
    expect(open.endTs).toBe(910)
  })

  it('marks a failed call, an error result and a denied call as bad', () => {
    const rows = buildTrace(
      report('r3', 0, 100, [
        [
          modelNode(10, 20, { outcome: 'failed' }),
          toolNode('t8', 'tides', 30, 40, { isError: true }),
          toolNode('t9', 'send', 50, 60, { outcome: 'denied' }),
        ],
      ]),
    ).rows
    expect(rows.map((row) => [row.name, row.outcome, row.bad])).toStrictEqual([
      ['nimbus-large', 'failed', true],
      ['tides', 'error result', true],
      ['send', 'denied', true],
    ])
  })

  it('says a call and its run are waiting when the run stopped for an answer', () => {
    const waiting = report(
      'r6',
      0,
      undefined,
      [[toolNode('t1', 'send', 10, 20, { outcome: 'open', span: { startTs: 10 } })]],
      { waitingOnToolCallId: 't1' },
    )
    expect(buildTrace(waiting).rows[0]?.outcome).toBe('waiting')
    expect(runRow(waiting, 0, 'run').outcome).toBe('waiting')
  })

  it('puts work done before a request in front of its model call', () => {
    const compaction = report('r7-child', 5, 20, [[modelNode(6, 19)]], { runKind: 'compaction' })
    const rows = buildTrace(
      report('r7', 0, 60, [
        [
          {
            kind: 'before-request',
            span: { startTs: 0, endTs: 25, tookMs: 25 },
            deviations: 0,
            children: [{ kind: 'sub-run', report: compaction }],
          },
          modelNode(25, 60),
        ],
      ]),
    ).rows
    expect(rows.map((row) => [row.kind, row.name, row.depth])).toStrictEqual([
      ['run', 'compaction', 0],
      ['model', 'nimbus-large', 1],
      ['model', 'nimbus-large', 0],
    ])
  })

  it('keeps a row for a step that never sent its request', () => {
    const rows = buildTrace(
      report('r8', 0, 10, [
        [
          {
            kind: 'before-request',
            span: { startTs: 0, endTs: 10, tookMs: 10 },
            deviations: 0,
            children: [],
          },
        ],
      ]),
    ).rows
    expect(rows.map((row) => [row.kind, row.name, row.outcome])).toStrictEqual([
      ['model', 'model call', 'not sent'],
    ])
    expect(rows[0]?.thing).toStrictEqual({ kind: 'call', runId: 'r8', stepIndex: 0 })
  })

  it('marks a model call that used the same model as the one before it in its run', () => {
    const rows = buildTrace(
      report('r9', 0, 90, [
        [modelNode(0, 10)],
        [modelNode(20, 30)],
        [modelNode(40, 50, { model: 'nimbus-small' })],
      ]),
    ).rows
    expect(rows.map((row) => row.sameModel)).toStrictEqual([undefined, true, undefined])
  })

  it('says a tool call a replay answered ran no handler', () => {
    const rows = buildTrace(
      report('r4', 0, 100, [[toolNode('t1', 'forecast', 10, 20, { fulfilledBy: 'system' })]]),
    ).rows
    expect(rows[0]?.outcome).toBe('not run')
  })

  it('places each call of a batch in it, and leaves a call that ran alone without one', () => {
    const batch = { toolCallIds: ['t1', 't2'], concurrency: 4 }
    const rows = buildTrace(
      report('r5', 0, 100, [
        [
          toolNode('t1', 'forecast', 10, 40, { batch }),
          toolNode('t2', 'forecast', 10, 25, { batch }),
          toolNode('t3', 'tides', 45, 50),
        ],
      ]),
    ).rows
    expect(rows.map((row) => row.batch)).toStrictEqual([
      { index: 0, size: 2, concurrency: 4 },
      { index: 1, size: 2, concurrency: 4 },
      undefined,
    ])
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
