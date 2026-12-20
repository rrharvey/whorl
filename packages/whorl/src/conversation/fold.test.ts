import {
  conversationId,
  nodeId,
  principalId,
  tenantId,
  traceId,
  type ConversationScopedEvent,
  type DurableEvent,
  type NodeId,
} from '../events/index.js'
import { eventId } from '../events/ids.js'
import { describe, expect, it } from 'vitest'
import { BRANCH_CREATED, MESSAGE_APPENDED, PATH_MOVED } from './events.js'
import {
  applyEvent,
  currentPath,
  EMPTY_TREE,
  pathTo,
  selectByPath,
  type ConversationTree,
} from './fold.js'
import type { MessageNode } from './node.js'

let nextSeq = 0

function event<TPayload>(type: string, payload: TPayload): DurableEvent<string, TPayload> {
  nextSeq += 1
  const built: ConversationScopedEvent<string, TPayload> = {
    id: eventId(`ev_${nextSeq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: conversationId('conv_1'),
    ts: 1_700_000_000_000,
    traceId: traceId('trace_1'),
    tenantId: tenantId('acme'),
    initiator: 'user',
    principal: principalId('usr_1'),
    durability: 'durable',
    seq: nextSeq,
    payload,
  }
  return built
}

const node = (id: string, parent?: string): MessageNode => ({
  nodeId: nodeId(id),
  ...(parent === undefined ? {} : { parentNodeId: nodeId(parent) }),
  role: 'user',
  parts: [],
})

const appended = (id: string, parent?: string): DurableEvent =>
  event(MESSAGE_APPENDED, node(id, parent))

/** a → b → c, with the head on c. */
function chain(): ConversationTree {
  let tree = EMPTY_TREE
  for (const e of [appended('a'), appended('b', 'a'), appended('c', 'b')]) {
    tree = applyEvent(tree, e)
  }
  return tree
}

const ids = (nodes: readonly MessageNode[]): NodeId[] => nodes.map((n) => n.nodeId)

describe('message.appended', () => {
  it('adds a root and moves the head to it', () => {
    const tree = applyEvent(EMPTY_TREE, appended('a'))
    expect(tree.head).toBe('a')
    expect(tree.roots).toStrictEqual(['a'])
    expect(tree.nodes.size).toBe(1)
  })

  it('moves the head, so a normal send is one event and not two', () => {
    expect(chain().head).toBe('c')
  })

  it('records the child under its parent, in append order', () => {
    const tree = applyEvent(chain(), appended('d', 'a'))
    expect(tree.children.get(nodeId('a'))).toStrictEqual(['b', 'd'])
  })
})

describe('branch.created', () => {
  it('records the fork point and moves nothing', () => {
    const tree = applyEvent(chain(), event(BRANCH_CREATED, { fromNodeId: 'a', reason: 'edit' }))
    expect(tree.branches).toStrictEqual([{ fromNodeId: 'a', reason: 'edit' }])
    expect(tree.head).toBe('c')
  })

  it('keeps a reason this build does not know, rather than dropping the fork', () => {
    // Must-ignore, applied to a value rather than a field. A fifth reason added
    // later must not make an older reader lose the branch point.
    const tree = applyEvent(chain(), event(BRANCH_CREATED, { fromNodeId: 'a', reason: 'rewind' }))
    expect(tree.branches[0]?.reason).toBe('rewind')
  })
})

describe('path.moved', () => {
  it('moves the head without appending', () => {
    const tree = applyEvent(chain(), event(PATH_MOVED, { fromNodeId: 'c', toNodeId: 'a' }))
    expect(tree.head).toBe('a')
    expect(tree.nodes.size).toBe(3)
  })
})

describe('the fold ignores what it cannot apply', () => {
  it('ignores an unknown event type', () => {
    const tree = chain()
    expect(applyEvent(tree, event('quantum.entangled', { anything: true }))).toBe(tree)
  })

  it('ignores a duplicate nodeId', () => {
    const tree = chain()
    expect(applyEvent(tree, appended('b', 'a'))).toBe(tree)
  })

  it('ignores a message whose parent is not here', () => {
    const tree = chain()
    expect(applyEvent(tree, appended('z', 'missing'))).toBe(tree)
  })

  it('ignores a path.moved to a node that does not exist', () => {
    const tree = chain()
    expect(applyEvent(tree, event(PATH_MOVED, { toNodeId: 'missing' }))).toBe(tree)
  })

  it('ignores a branch.created from a node that does not exist', () => {
    const tree = chain()
    expect(applyEvent(tree, event(BRANCH_CREATED, { fromNodeId: 'missing', reason: 'edit' }))).toBe(
      tree,
    )
  })

  it('ignores a payload that is not a node at all', () => {
    const tree = chain()
    expect(applyEvent(tree, event(MESSAGE_APPENDED, { role: 'wizard', parts: [] }))).toBe(tree)
    expect(applyEvent(tree, event(MESSAGE_APPENDED, 'not an object'))).toBe(tree)
  })

  it('keeps a node field this build does not know about', () => {
    const tree = applyEvent(EMPTY_TREE, event(MESSAGE_APPENDED, { ...node('a'), mood: 'wistful' }))
    expect(tree.nodes.get(nodeId('a'))).toHaveProperty('mood', 'wistful')
  })
})

describe('pathTo', () => {
  it('walks parents from a root, oldest first', () => {
    expect(ids(currentPath(chain()))).toStrictEqual(['a', 'b', 'c'])
  })

  it('gives the line that led to a node, not the branches beside it', () => {
    const tree = applyEvent(chain(), appended('d', 'a'))
    expect(ids(pathTo(tree, nodeId('d')))).toStrictEqual(['a', 'd'])
  })

  it('is empty for a node that is not in the tree', () => {
    expect(pathTo(chain(), nodeId('missing'))).toStrictEqual([])
  })

  it('is empty for a conversation with no head', () => {
    expect(currentPath(EMPTY_TREE)).toStrictEqual([])
  })
})

interface Anchored {
  readonly anchor?: NodeId
  readonly label: string
}

const at = (id: string, label: string): Anchored => ({ anchor: nodeId(id), label })
const unanchored = (label: string): Anchored => ({ label })

describe('selectByPath', () => {
  it('keeps items anchored on the path, in path order', () => {
    const tree = chain()
    const items = [at('c', 'third'), at('a', 'first'), at('b', 'second')]
    expect(selectByPath(tree, nodeId('c'), items).map((i) => i.label)).toStrictEqual([
      'first',
      'second',
      'third',
    ])
  })

  it('preserves original order between two items anchored on the same node', () => {
    const tree = chain()
    const items = [at('a', 'first add'), at('a', 'second add'), at('b', 'later')]
    expect(selectByPath(tree, nodeId('c'), items).map((i) => i.label)).toStrictEqual([
      'first add',
      'second add',
      'later',
    ])
  })

  it('excludes an item anchored on a node the viewpoint never reached', () => {
    // d forks from a, so folding at d's viewpoint must not see b's anchor.
    const tree = applyEvent(chain(), appended('d', 'a'))
    const items = [at('a', 'before the fork'), at('b', 'on the abandoned branch')]
    expect(selectByPath(tree, nodeId('d'), items).map((i) => i.label)).toStrictEqual([
      'before the fork',
    ])
  })

  it('excludes everything anchored when the viewpoint is undefined', () => {
    const tree = chain()
    expect(selectByPath(tree, undefined, [at('a', 'x')])).toStrictEqual([])
  })

  it('keeps an item with no anchor, ordered before every anchored item', () => {
    const tree = chain()
    const items = [at('b', 'anchored'), unanchored('from the start')]
    expect(selectByPath(tree, nodeId('c'), items).map((i) => i.label)).toStrictEqual([
      'from the start',
      'anchored',
    ])
  })
})
