import { describe, expect, it } from 'vitest'
import { modelNode, recordNode, report, rollup, toolNode } from './fixtures.test-support.js'
import { conversationCost, costGaps, findReport, findToolCall, recordsOf } from './run-report.js'

// A run whose tool call started a run beneath it, and that run made a tool
// call of its own with a host record under it.
const deep = report('r1-child', 20, 40, [
  [
    toolNode('t2', 'lookup', 22, 30, {
      children: [recordNode({ id: 'late', runId: 'r1-child', toolCallId: 't2', ts: 25 })],
    }),
  ],
])
const root = report('r1', 0, 100, [
  [
    modelNode(1, 10),
    toolNode('t1', 'forecast', 12, 50, {
      children: [
        recordNode({ id: 'early', runId: 'r1', toolCallId: 't1', ts: 13 }),
        { kind: 'sub-run', report: deep },
      ],
    }),
  ],
])

describe('findReport', () => {
  it('finds a root report and a run beneath at any depth', () => {
    expect(findReport([root], 'r1')).toBe(root)
    expect(findReport([root], 'r1-child')).toBe(deep)
    expect(findReport([root], 'r9')).toBeUndefined()
    expect(findReport(undefined, 'r1')).toBeUndefined()
  })
})

describe('findToolCall', () => {
  it('finds a tool call inside a run beneath another', () => {
    expect(findToolCall([root], 't2')?.name).toBe('lookup')
  })
})

describe('recordsOf', () => {
  it('collects every record in the tree, oldest first', () => {
    expect(recordsOf([root]).map((record) => record.id)).toStrictEqual(['early', 'late'])
  })
})

describe('costGaps', () => {
  it('names nothing for a complete figure', () => {
    expect(costGaps(rollup({ amount: 1 }))).toStrictEqual([])
  })

  it('names each thing a floor leaves out', () => {
    expect(
      costGaps(
        rollup({
          amount: 1,
          complete: false,
          unpricedModelCalls: 2,
          unmeteredModelCalls: 1,
          hostRecords: { priced: 0, stated: 0, unpriced: 1, uncosted: 0 },
          apart: [{ currency: 'USD', amount: 0.25, records: 1 }],
        }),
      ),
    ).toStrictEqual([
      '2 model calls with no price',
      '1 request that died before reporting usage',
      '1 host record with no price',
      '0.250000 USD the host stated, not added',
    ])
  })
})

describe('conversationCost', () => {
  it('adds the root reports, and is a floor when any of them is', () => {
    const a = report('a', 0, 1, [], { cost: rollup({ amount: 0.5 }) })
    const b = report('b', 2, 3, [], { cost: rollup({ amount: 0.25, complete: false }) })
    expect(conversationCost([a])).toStrictEqual({ amount: 0.5, currency: 'USD', complete: true })
    expect(conversationCost([a, b])).toStrictEqual({
      amount: 0.75,
      currency: 'USD',
      complete: false,
    })
  })

  it('answers undefined when no run has a total', () => {
    expect(conversationCost([report('a', 0, 1, [])])).toBeUndefined()
  })
})
