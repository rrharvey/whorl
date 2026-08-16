import { describe, expect, it } from 'vitest'
import { ancestorPath, orderTree } from './tree.js'

function ids(ordered: ReturnType<typeof orderTree>): string[] {
  return ordered.map((entry) => entry.node.nodeId)
}

describe('orderTree', () => {
  it('returns an empty list for no nodes', () => {
    expect(orderTree([])).toEqual([])
  })

  it('puts every parent before its children, siblings in input order', () => {
    const ordered = orderTree([
      { nodeId: 'root' },
      { nodeId: 'b', parentNodeId: 'root' },
      { nodeId: 'a', parentNodeId: 'root' },
      { nodeId: 'a1', parentNodeId: 'a' },
    ])
    expect(ids(ordered)).toEqual(['root', 'b', 'a', 'a1'])
  })

  it('computes depth from the root', () => {
    const ordered = orderTree([
      { nodeId: 'root' },
      { nodeId: 'child', parentNodeId: 'root' },
      { nodeId: 'grandchild', parentNodeId: 'child' },
    ])
    expect(ordered.map((entry) => entry.depth)).toEqual([0, 1, 2])
  })

  it('treats a node with a missing parent as a root', () => {
    const ordered = orderTree([
      { nodeId: 'root' },
      { nodeId: 'orphan', parentNodeId: 'gone' },
      { nodeId: 'orphan-child', parentNodeId: 'orphan' },
    ])
    expect(ids(ordered)).toEqual(['root', 'orphan', 'orphan-child'])
    expect(ordered.map((entry) => entry.depth)).toEqual([0, 0, 1])
  })

  it('keeps branching siblings under their own parents', () => {
    const ordered = orderTree([
      { nodeId: 'root' },
      { nodeId: 'left', parentNodeId: 'root' },
      { nodeId: 'right', parentNodeId: 'root' },
      { nodeId: 'left-1', parentNodeId: 'left' },
      { nodeId: 'right-1', parentNodeId: 'right' },
    ])
    expect(ids(ordered)).toEqual(['root', 'left', 'left-1', 'right', 'right-1'])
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
