/**
 * Pure helpers for laying out a conversation tree as a flat list. Kept
 * framework-free so they can be unit-tested in a plain node environment.
 */

export interface TreeNodeRef {
  readonly nodeId: string
  readonly parentNodeId?: string | undefined
}

export interface OrderedNode<T> {
  readonly node: T
  readonly depth: number
}

/**
 * Orders nodes so every parent comes right before its children (depth-first,
 * siblings in input order) and tags each with its depth. Nodes whose parent
 * is missing from the input are treated as roots, so a partial tree still
 * renders instead of disappearing.
 */
export function orderTree<T extends TreeNodeRef>(nodes: readonly T[]): OrderedNode<T>[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const childrenOf = new Map<string, T[]>()
  const roots: T[] = []
  for (const node of nodes) {
    const parentId = node.parentNodeId
    if (parentId === undefined || !byId.has(parentId)) {
      roots.push(node)
      continue
    }
    const siblings = childrenOf.get(parentId)
    if (siblings === undefined) childrenOf.set(parentId, [node])
    else siblings.push(node)
  }

  const ordered: OrderedNode<T>[] = []
  const visit = (node: T, depth: number): void => {
    ordered.push({ node, depth })
    for (const child of childrenOf.get(node.nodeId) ?? []) visit(child, depth + 1)
  }
  for (const root of roots) visit(root, 0)
  return ordered
}

/**
 * The chain from the tree's root down to `nodeId`, inclusive — the actual
 * context a run at that point would have assembled. Stops early (without
 * reaching a root) if a parent link points outside `nodes`.
 */
export function ancestorPath<T extends TreeNodeRef>(nodes: readonly T[], nodeId: string): T[] {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const path: T[] = []
  let current = byId.get(nodeId)
  while (current !== undefined) {
    path.unshift(current)
    current = current.parentNodeId === undefined ? undefined : byId.get(current.parentNodeId)
  }
  return path
}
