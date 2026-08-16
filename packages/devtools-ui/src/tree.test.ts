import { describe, expect, it } from 'vitest'
import { ancestorPath, graphLayout, pathThrough } from './tree.js'

function ids(rows: ReturnType<typeof graphLayout>): string[] {
  return rows.map((row) => row.node.nodeId)
}

describe('graphLayout', () => {
  it('returns an empty list for no nodes', () => {
    expect(graphLayout([])).toEqual([])
  })

  it('keeps a straight line of messages on one column, dots connected', () => {
    const rows = graphLayout([
      { nodeId: 'root' },
      { nodeId: 'child', parentNodeId: 'root' },
      { nodeId: 'grandchild', parentNodeId: 'child' },
    ])
    expect(ids(rows)).toEqual(['root', 'child', 'grandchild'])
    expect(rows.map((row) => row.column)).toEqual([0, 0, 0])
    expect(rows.map((row) => row.enters)).toEqual([false, true, true])
    expect(rows.map((row) => row.exits)).toEqual([[0], [0], []])
    expect(rows.every((row) => row.through.length === 0)).toBe(true)
  })

  it('treats a node with a missing parent as a root', () => {
    const rows = graphLayout([
      { nodeId: 'root' },
      { nodeId: 'orphan', parentNodeId: 'gone' },
      { nodeId: 'orphan-child', parentNodeId: 'orphan' },
    ])
    expect(ids(rows)).toEqual(['root', 'orphan', 'orphan-child'])
    expect(rows.map((row) => row.column)).toEqual([0, 0, 0])
    expect(rows[1]?.enters).toBe(false)
  })

  it('renders the whole first line, then the fork on its own column', () => {
    const rows = graphLayout([
      { nodeId: 'root' },
      { nodeId: 'left', parentNodeId: 'root' },
      { nodeId: 'right', parentNodeId: 'root' },
      { nodeId: 'left-1', parentNodeId: 'left' },
      { nodeId: 'right-1', parentNodeId: 'right' },
    ])
    expect(ids(rows)).toEqual(['root', 'left', 'left-1', 'right', 'right-1'])
    expect(rows.map((row) => row.column)).toEqual([0, 0, 0, 1, 1])
    // The root's row shows both lines leaving it; the rows between the root
    // and the fork's first node show the fork's line passing through.
    expect(rows[0]?.exits).toEqual([0, 1])
    expect(rows[1]?.through).toEqual([1])
    expect(rows[2]?.through).toEqual([1])
    expect(rows[3]?.fork).toEqual({ fromNodeId: 'root', fromColumn: 0 })
  })

  it('gives overlapping forks distinct columns', () => {
    // Two forks: one off "b" (inner), one off "a" (outer). The outer fork's
    // line spans the inner fork's rows, so they cannot share a column.
    const rows = graphLayout([
      { nodeId: 'a' },
      { nodeId: 'b', parentNodeId: 'a' },
      { nodeId: 'c', parentNodeId: 'b' },
      { nodeId: 'inner', parentNodeId: 'b' },
      { nodeId: 'outer', parentNodeId: 'a' },
    ])
    expect(ids(rows)).toEqual(['a', 'b', 'c', 'inner', 'outer'])
    const inner = rows[3]
    const outer = rows[4]
    expect(inner?.column).not.toBe(outer?.column)
    expect(inner?.column).not.toBe(0)
    expect(outer?.column).not.toBe(0)
    expect(inner?.fork?.fromNodeId).toBe('b')
    expect(outer?.fork?.fromNodeId).toBe('a')
  })

  it('a fork of a fork chains off the fork column', () => {
    const rows = graphLayout([
      { nodeId: 'root' },
      { nodeId: 'a', parentNodeId: 'root' },
      { nodeId: 'fork', parentNodeId: 'root' },
      { nodeId: 'fork-a', parentNodeId: 'fork' },
      { nodeId: 'fork-fork', parentNodeId: 'fork' },
    ])
    expect(ids(rows)).toEqual(['root', 'a', 'fork', 'fork-a', 'fork-fork'])
    const forkFork = rows[4]
    expect(forkFork?.fork?.fromNodeId).toBe('fork')
    expect(forkFork?.column).not.toBe(rows[2]?.column)
  })
})

describe('ancestorPath', () => {
  const nodes = [
    { nodeId: 'root' },
    { nodeId: 'mid', parentNodeId: 'root' },
    { nodeId: 'leaf', parentNodeId: 'mid' },
  ]

  it('returns the chain from root to the given node, inclusive', () => {
    expect(ancestorPath(nodes, 'leaf').map((n) => n.nodeId)).toEqual(['root', 'mid', 'leaf'])
  })

  it('returns just the root for a root node', () => {
    expect(ancestorPath(nodes, 'root').map((n) => n.nodeId)).toEqual(['root'])
  })

  it('returns an empty list for an unknown node id', () => {
    expect(ancestorPath(nodes, 'nope')).toEqual([])
  })

  it('stops early when a parent link is missing from the list', () => {
    const withOrphan = [{ nodeId: 'orphan', parentNodeId: 'gone' }, { nodeId: 'root' }]
    expect(ancestorPath(withOrphan, 'orphan').map((n) => n.nodeId)).toEqual(['orphan'])
  })
})

describe('pathThrough', () => {
  // 'main' continues the line from 'fork'; 'side' is a branch off it.
  const nodes = [
    { nodeId: 'root' },
    { nodeId: 'fork', parentNodeId: 'root' },
    { nodeId: 'main', parentNodeId: 'fork' },
    { nodeId: 'main-tip', parentNodeId: 'main' },
    { nodeId: 'side', parentNodeId: 'fork' },
    { nodeId: 'side-tip', parentNodeId: 'side' },
  ]

  it('runs from the root down to the end of the branch the node sits on', () => {
    expect(pathThrough(nodes, 'side').map((n) => n.nodeId)).toEqual([
      'root',
      'fork',
      'side',
      'side-tip',
    ])
  })

  it('follows the first child at a fork', () => {
    expect(pathThrough(nodes, 'fork').map((n) => n.nodeId)).toEqual([
      'root',
      'fork',
      'main',
      'main-tip',
    ])
  })

  it('returns the whole line for a tip, which has nothing below it', () => {
    expect(pathThrough(nodes, 'main-tip').map((n) => n.nodeId)).toEqual([
      'root',
      'fork',
      'main',
      'main-tip',
    ])
  })

  it('returns an empty list for an unknown node id', () => {
    expect(pathThrough(nodes, 'nope')).toEqual([])
  })
})
