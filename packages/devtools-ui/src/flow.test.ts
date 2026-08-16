import { describe, expect, it } from 'vitest'
import { assembleFlow, splitBranches } from './flow.js'
import { graphLayout } from './tree.js'

const rows = graphLayout([
  { nodeId: 'user-1', ts: 100 },
  { nodeId: 'reply-1', parentNodeId: 'user-1', ts: 250 },
  { nodeId: 'user-2', parentNodeId: 'reply-1', ts: 400 },
  { nodeId: 'reply-2', parentNodeId: 'user-2', ts: 620 },
])

function kinds(items: ReturnType<typeof assembleFlow>): string[] {
  return items.map((item) => (item.kind === 'message' ? item.row.node.nodeId : item.run.runId))
}

describe('assembleFlow', () => {
  it('with no runs, the flow is just the messages in order', () => {
    expect(kinds(assembleFlow(rows, []))).toEqual(['user-1', 'reply-1', 'user-2', 'reply-2'])
  })

  it('places a run right before the message it produced', () => {
    const items = assembleFlow(rows, [
      { runId: 'run-a', startedAt: 150, endedAt: 300 },
      { runId: 'run-b', startedAt: 450, endedAt: 700 },
    ])
    expect(kinds(items)).toEqual(['user-1', 'run-a', 'reply-1', 'user-2', 'run-b', 'reply-2'])
    const runA = items[1]
    expect(runA?.kind === 'run' && runA.anchorNodeId).toBe('reply-1')
  })

  it('a run that produced no message comes last, unanchored', () => {
    const items = assembleFlow(rows, [{ runId: 'run-dry', startedAt: 900, endedAt: 950 }])
    expect(kinds(items)).toEqual(['user-1', 'reply-1', 'user-2', 'reply-2', 'run-dry'])
    const dry = items[4]
    expect(dry?.kind === 'run' && dry.anchorNodeId === undefined).toBe(true)
  })

  it('a run with no recorded window also comes last', () => {
    const items = assembleFlow(rows, [{ runId: 'run-open' }])
    expect(kinds(items).at(-1)).toBe('run-open')
  })

  it('two runs anchored to the same message keep their listed order', () => {
    const items = assembleFlow(rows, [
      { runId: 'parent-run', startedAt: 150, endedAt: 300 },
      { runId: 'sub-run', startedAt: 160, endedAt: 200 },
    ])
    expect(kinds(items)).toEqual([
      'user-1',
      'parent-run',
      'sub-run',
      'reply-1',
      'user-2',
      'reply-2',
    ])
  })
})

describe('splitBranches', () => {
  const forked = graphLayout([
    { nodeId: 'user-1', ts: 100 },
    { nodeId: 'reply-1', parentNodeId: 'user-1', ts: 250 },
    { nodeId: 'main-2', parentNodeId: 'reply-1', ts: 400 },
    { nodeId: 'side-2', parentNodeId: 'reply-1', ts: 800 },
    { nodeId: 'side-3', parentNodeId: 'side-2', ts: 900 },
  ])

  it('a conversation with no forks is one stretch', () => {
    const segments = splitBranches(assembleFlow(rows, []))
    expect(segments).toHaveLength(1)
    expect(segments[0]?.fork).toBeUndefined()
    expect(segments[0]?.messages).toBe(4)
    expect(segments[0]?.tipNodeId).toBe('reply-2')
  })

  it('starts a new stretch at each branch, with where it split from', () => {
    const segments = splitBranches(assembleFlow(forked, []))
    expect(segments).toHaveLength(2)
    expect(segments[0]?.fork).toBeUndefined()
    expect(segments[0]?.messages).toBe(3)
    expect(segments[1]?.fork?.fromNodeId).toBe('reply-1')
    expect(segments[1]?.messages).toBe(2)
    expect(segments[1]?.tipNodeId).toBe('side-3')
  })

  it('keeps a run with the message it leads into', () => {
    const segments = splitBranches(
      assembleFlow(forked, [{ runId: 'run-side', startedAt: 700, endedAt: 850 }]),
    )
    expect(kinds(segments[1]?.items ?? [])).toEqual(['run-side', 'side-2', 'side-3'])
  })

  it('returns nothing for an empty flow', () => {
    expect(splitBranches([])).toEqual([])
  })
})
