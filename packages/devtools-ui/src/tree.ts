/**
 * Pure helpers that lay a conversation tree out like a commit graph: one
 * vertical line per branch, a dot per message, elbows where a fork splits
 * off. Kept framework-free so they can be unit-tested in a plain node
 * environment.
 */

export interface TreeNodeRef {
  readonly nodeId: string
  readonly parentNodeId?: string | undefined
}

export interface GraphRow<T> {
  readonly node: T
  /** Which vertical line this node's dot sits on. */
  readonly column: number
  /** Columns whose lines pass straight through this row on their way down. */
  readonly through: readonly number[]
  /** A line comes in from above into this node's dot. */
  readonly enters: boolean
  /** Columns that leave this row downward: the node's own column when a child follows, plus one per fork that splits off here. */
  readonly exits: readonly number[]
  /** Set on the first node of a fork: the node it split from and that node's column. */
  readonly fork?: { readonly fromNodeId: string; readonly fromColumn: number }
}

/**
 * Rows in reading order: each branch's chain of messages stays together
 * (first child continues the line), and every fork renders after the line it
 * split from, on its own column so no two lines ever overlap. Nodes whose
 * parent is missing from the input are treated as roots, so a partial tree
 * still renders instead of disappearing.
 */
export function graphLayout<T extends TreeNodeRef>(nodes: readonly T[]): GraphRow<T>[] {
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

  // Depth-first order. A node's first child renders right under it, so a
  // branch's chain of messages occupies contiguous rows; later siblings are
  // forks whose subtrees render after the whole chain before them.
  const order: T[] = []
  const rowOf = new Map<string, number>()
  const forkParentOf = new Map<string, string>()
  const visit = (node: T): void => {
    rowOf.set(node.nodeId, order.length)
    order.push(node)
    const children = childrenOf.get(node.nodeId) ?? []
    children.forEach((child, index) => {
      if (index > 0) forkParentOf.set(child.nodeId, node.nodeId)
      visit(child)
    })
  }
  for (const root of roots) visit(root)

  // Each branch starts at a root or a fork child and runs down first
  // children to its last message. Give it the leftmost column that is free
  // for every row its line touches — from its parent's row (where the elbow
  // leaves) down to the end of its chain.
  const starts: T[] = [...roots]
  for (const id of forkParentOf.keys()) {
    const node = byId.get(id)
    if (node !== undefined) starts.push(node)
  }
  starts.sort((a, b) => (rowOf.get(a.nodeId) ?? 0) - (rowOf.get(b.nodeId) ?? 0))
  const columnOf = new Map<string, number>()
  const occupied: [number, number][][] = []
  for (const start of starts) {
    const chain: T[] = []
    let current: T | undefined = start
    while (current !== undefined) {
      chain.push(current)
      current = childrenOf.get(current.nodeId)?.[0]
    }
    const parentId = forkParentOf.get(start.nodeId)
    const from =
      parentId === undefined ? (rowOf.get(start.nodeId) ?? 0) : (rowOf.get(parentId) ?? 0)
    const to = rowOf.get(chain[chain.length - 1]?.nodeId ?? start.nodeId) ?? from
    let column = 0
    while (occupied[column]?.some(([a, b]) => a <= to && from <= b) === true) column += 1
    ;(occupied[column] ??= []).push([from, to])
    for (const node of chain) columnOf.set(node.nodeId, column)
  }

  // A fork's line travels down its own column from its parent's row to its
  // first node — every row in between shows it passing through.
  const through = new Map<number, number[]>()
  for (const [startId, parentId] of forkParentOf) {
    const column = columnOf.get(startId) ?? 0
    const parentRow = rowOf.get(parentId) ?? 0
    const startRow = rowOf.get(startId) ?? 0
    for (let row = parentRow + 1; row < startRow; row += 1) {
      const lines = through.get(row)
      if (lines === undefined) through.set(row, [column])
      else lines.push(column)
    }
  }

  return order.map((node, row): GraphRow<T> => {
    const column = columnOf.get(node.nodeId) ?? 0
    const children = childrenOf.get(node.nodeId) ?? []
    const exits: number[] = []
    if (children.length > 0) exits.push(column)
    for (const child of children.slice(1)) exits.push(columnOf.get(child.nodeId) ?? 0)
    const forkParent = forkParentOf.get(node.nodeId)
    const base: GraphRow<T> = {
      node,
      column,
      through: through.get(row) ?? [],
      enters: node.parentNodeId !== undefined && byId.has(node.parentNodeId),
      exits,
    }
    if (forkParent === undefined) return base
    return Object.assign(base, {
      fork: { fromNodeId: forkParent, fromColumn: columnOf.get(forkParent) ?? 0 },
    })
  })
}

/**
 * The single line of messages that runs through `nodeId`: everything above it
 * back to the root, then everything below it down to the end of its branch.
 * Where a node has more than one child, the first one continues the line —
 * the server lists the live path's child first, so that is the line you get.
 */
export function pathThrough<T extends TreeNodeRef>(nodes: readonly T[], nodeId: string): T[] {
  const path = ancestorPath(nodes, nodeId)
  if (path.length === 0) return path

  const childrenOf = new Map<string, T[]>()
  for (const node of nodes) {
    const parentId = node.parentNodeId
    if (parentId === undefined) continue
    const siblings = childrenOf.get(parentId)
    if (siblings === undefined) childrenOf.set(parentId, [node])
    else siblings.push(node)
  }

  let current = childrenOf.get(nodeId)?.[0]
  while (current !== undefined) {
    path.push(current)
    current = childrenOf.get(current.nodeId)?.[0]
  }
  return path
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
