/**
 * Turns a conversation's recorded events into one readable line: every event
 * that belongs to the path you are following, in the order it happened, with a
 * chooser wherever the tree splits.
 *
 * Nothing here is derived from timestamps or guessed. An event belongs to a
 * message (`message.appended` says which node it created) or to a run, and a
 * run says which message it read from, so every event has a place in the tree
 * on the record's own terms. Framework-free and unit-tested.
 */

export interface StreamNode {
  readonly nodeId: string
  readonly parentNodeId?: string | undefined
  readonly role: string
  readonly interrupted?: boolean
  readonly ts?: number | undefined
}

export interface StreamRun {
  readonly runId: string
  readonly outcome: string
  /** The message the run read from — where it sits in the tree. */
  readonly headNodeId?: string | undefined
}

export interface StreamEvent {
  readonly seq: number
  readonly ts: number
  readonly type: string
  readonly runId?: string | undefined
  readonly nodeId?: string | undefined
  readonly payload: unknown
}

/** One way forward from a fork, and what a reader needs to pick between them. */
export interface BranchOption {
  /** The first message on this side of the fork. */
  readonly nodeId: string
  /** Why the branch exists (`edit`, `regenerate`, `retry`); absent on the original line. */
  readonly reason?: string
  /** The first message that actually differs from the other options — what to show. */
  readonly showsNodeId: string
  /** The head still stands somewhere down this way. */
  readonly live: boolean
  readonly chosen: boolean
  readonly messages: number
  readonly runs: number
  /** Runs down here that failed or were cancelled. */
  readonly troubled: number
  /** A message down here was cut off mid-answer. */
  readonly interrupted: boolean
  /** When this side started — the first message's append time. */
  readonly startedAt?: number
}

export type StreamItem<E extends StreamEvent = StreamEvent> =
  | { readonly kind: 'event'; readonly event: E }
  | { readonly kind: 'fork'; readonly atNodeId: string; readonly options: readonly BranchOption[] }

export interface StreamInput<E extends StreamEvent = StreamEvent> {
  readonly nodes: readonly StreamNode[]
  readonly runs: readonly StreamRun[]
  readonly events: readonly E[]
  readonly head?: string | undefined
  /** Which side of each fork to follow, keyed by the node the fork sits at. */
  readonly choices?: ReadonlyMap<string, string>
  /** How to read a message for comparison — the view knows how to render parts. */
  readonly previewOf?: (node: StreamNode) => string
  /** Why each branch was cut, keyed by the node it was cut from. */
  readonly reasons?: ReadonlyMap<string, readonly string[]>
}

export interface StreamView<E extends StreamEvent = StreamEvent> {
  readonly items: readonly StreamItem<E>[]
  /** The messages on the path being followed, root first. */
  readonly path: readonly StreamNode[]
}

/** Every message below `nodeId`, including it. */
function subtreeOf(
  nodeId: string,
  childrenOf: ReadonlyMap<string, StreamNode[]>,
): { readonly ids: Set<string>; readonly nodes: StreamNode[] } {
  const ids = new Set<string>([nodeId])
  const nodes: StreamNode[] = []
  const queue = [nodeId]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined) continue
    for (const child of childrenOf.get(current) ?? []) {
      if (ids.has(child.nodeId)) continue
      ids.add(child.nodeId)
      nodes.push(child)
      queue.push(child.nodeId)
    }
  }
  return { ids, nodes }
}

/**
 * Walks from the root down one path, stopping at every node with more than one
 * child to describe the ways forward. The side that holds the head is followed
 * unless a choice says otherwise.
 */
export function buildStream<E extends StreamEvent>(input: StreamInput<E>): StreamView<E> {
  const byId = new Map(input.nodes.map((node) => [node.nodeId, node]))
  const childrenOf = new Map<string, StreamNode[]>()
  const roots: StreamNode[] = []
  for (const node of input.nodes) {
    const parentId = node.parentNodeId
    if (parentId === undefined || !byId.has(parentId)) {
      roots.push(node)
      continue
    }
    const siblings = childrenOf.get(parentId)
    if (siblings === undefined) childrenOf.set(parentId, [node])
    else siblings.push(node)
  }

  const preview = input.previewOf ?? ((node: StreamNode): string => node.nodeId)
  const choices = input.choices ?? new Map<string, string>()
  const runsByHead = new Map<string, StreamRun[]>()
  for (const run of input.runs) {
    const at = run.headNodeId
    if (at === undefined) continue
    const group = runsByHead.get(at)
    if (group === undefined) runsByHead.set(at, [run])
    else group.push(run)
  }

  const describe = (
    start: StreamNode,
    chosen: boolean,
    reason: string | undefined,
  ): BranchOption => {
    const { ids, nodes } = subtreeOf(start.nodeId, childrenOf)
    const all = [start, ...nodes]
    let runs = 0
    let troubled = 0
    for (const id of ids) {
      for (const run of runsByHead.get(id) ?? []) {
        runs += 1
        if (run.outcome !== 'completed') troubled += 1
      }
    }
    return {
      nodeId: start.nodeId,
      ...(reason === undefined ? {} : { reason }),
      showsNodeId: start.nodeId,
      live: input.head !== undefined && ids.has(input.head),
      chosen,
      messages: all.length,
      runs,
      troubled,
      interrupted: all.some((node) => node.interrupted === true),
      ...(start.ts === undefined ? {} : { startedAt: start.ts }),
    }
  }

  // Follow one line down, collecting the forks passed on the way.
  const path: StreamNode[] = []
  const forks: { atNodeId: string; options: BranchOption[]; followed: string }[] = []
  let current = roots[0]
  while (current !== undefined) {
    path.push(current)
    const children = childrenOf.get(current.nodeId) ?? []
    if (children.length === 0) break
    if (children.length === 1) {
      current = children[0]
      continue
    }
    // Oldest first: that one is the original line, and each branch cut here
    // follows in the order the branches were recorded.
    const ordered = children.toSorted((a, b) => (a.ts ?? 0) - (b.ts ?? 0))
    const reasons = input.reasons?.get(current.nodeId) ?? []
    const picked = pick(ordered, choices.get(current.nodeId), input.head, childrenOf)
    const options = ordered.map((child, index) =>
      describe(child, child.nodeId === picked.nodeId, index === 0 ? undefined : reasons[index - 1]),
    )
    forks.push({
      atNodeId: current.nodeId,
      options: withDiscriminators(options, byId, preview, childrenOf),
      followed: picked.nodeId,
    })
    current = picked
  }

  const pathIds = new Set(path.map((node) => node.nodeId))
  const runById = new Map(input.runs.map((run) => [run.runId, run]))
  const onPath = (event: StreamEvent): boolean => {
    const runId = event.runId ?? runIdInPayload(event.payload)
    if (runId !== undefined) {
      const head = runById.get(runId)?.headNodeId
      return head === undefined || pathIds.has(head)
    }
    if (event.nodeId !== undefined) return pathIds.has(event.nodeId)
    return true
  }

  const kept = input.events.filter(onPath)
  const items: StreamItem<E>[] = kept.map((event) => ({ kind: 'event', event }))

  // Each fork sits just before the first event on the side being followed.
  for (const fork of forks.toReversed()) {
    const { ids } = subtreeOf(fork.followed, childrenOf)
    const at = items.findIndex(
      (item) => item.kind === 'event' && belongsTo(item.event, ids, runById),
    )
    const marker: StreamItem<E> = { kind: 'fork', atNodeId: fork.atNodeId, options: fork.options }
    if (at === -1) items.push(marker)
    else items.splice(at, 0, marker)
  }

  return { items, path }
}

/** The child to follow: the chosen one, else the one the head is under, else the first. */
function pick(
  children: readonly StreamNode[],
  chosen: string | undefined,
  head: string | undefined,
  childrenOf: ReadonlyMap<string, StreamNode[]>,
): StreamNode {
  const first = children[0]
  if (first === undefined) throw new Error('pick called with no children')
  const byChoice = children.find((child) => child.nodeId === chosen)
  if (byChoice !== undefined) return byChoice
  if (head !== undefined) {
    const holdsHead = children.find((child) => subtreeOf(child.nodeId, childrenOf).ids.has(head))
    if (holdsHead !== undefined) return holdsHead
  }
  return first
}

/**
 * Where two sides of a fork open with the same message — a retry of the same
 * ask, say — the first message is no help, so point each option at the first
 * message that actually differs.
 */
function withDiscriminators(
  options: readonly BranchOption[],
  byId: ReadonlyMap<string, StreamNode>,
  preview: (node: StreamNode) => string,
  childrenOf: ReadonlyMap<string, StreamNode[]>,
): BranchOption[] {
  const texts = options.map((option) => {
    const node = byId.get(option.nodeId)
    return node === undefined ? '' : preview(node)
  })
  const same = texts.every((text) => text === texts[0])
  if (!same) return [...options]
  return options.map((option) => {
    const next = childrenOf.get(option.nodeId)?.[0]
    return next === undefined ? option : Object.assign({}, option, { showsNodeId: next.nodeId })
  })
}

function belongsTo(
  event: StreamEvent,
  ids: ReadonlySet<string>,
  runById: ReadonlyMap<string, StreamRun>,
): boolean {
  const runId = event.runId ?? runIdInPayload(event.payload)
  if (runId !== undefined) {
    const head = runById.get(runId)?.headNodeId
    return head !== undefined && ids.has(head)
  }
  return event.nodeId !== undefined && ids.has(event.nodeId)
}

/** Some conversation-stream events name a run in their payload rather than the envelope. */
function runIdInPayload(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const runId = (payload as { readonly runId?: unknown }).runId
  return typeof runId === 'string' ? runId : undefined
}
