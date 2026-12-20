import type { ClientEvent } from '../client/index.js'
import { conversationId, nodeId } from '../events/index.js'
import { eventId } from '../events/ids.js'
import { describe, expect, it } from 'vitest'
import { applyClientEvent, currentPath, EMPTY_TREE, pathTo } from './fold.js'

const CONVO = conversationId('conv_1')

let eventCounter = 0
function freshEventId(): string {
  eventCounter += 1
  return `evt_${eventCounter}`
}

interface MessageInput {
  readonly nodeId: string
  readonly parentNodeId?: string
  readonly role?: string
}

function messageAppended(input: MessageInput): ClientEvent {
  return {
    id: eventId(freshEventId()),
    type: 'message.appended',
    durability: 'durable',
    ts: 0,
    conversationId: CONVO,
    seq: eventCounter,
    payload: {
      nodeId: input.nodeId,
      role: input.role ?? 'user',
      parts: [],
      ...(input.parentNodeId === undefined ? {} : { parentNodeId: input.parentNodeId }),
    },
  }
}

function branchCreated(fromNodeId: string, reason = 'edit'): ClientEvent {
  return {
    id: eventId(freshEventId()),
    type: 'branch.created',
    durability: 'durable',
    ts: 0,
    conversationId: CONVO,
    seq: eventCounter,
    payload: { fromNodeId, reason },
  }
}

function pathMoved(toNodeId: string, fromNodeId?: string): ClientEvent {
  return {
    id: eventId(freshEventId()),
    type: 'path.moved',
    durability: 'durable',
    ts: 0,
    conversationId: CONVO,
    seq: eventCounter,
    payload: { toNodeId, ...(fromNodeId === undefined ? {} : { fromNodeId }) },
  }
}

describe('applyClientEvent', () => {
  it('builds a path from a chain of appended messages', () => {
    let tree = EMPTY_TREE
    tree = applyClientEvent(tree, messageAppended({ nodeId: 'n1', role: 'user' }))
    tree = applyClientEvent(
      tree,
      messageAppended({ nodeId: 'n2', parentNodeId: 'n1', role: 'assistant' }),
    )

    expect(currentPath(tree).map((node) => node.nodeId)).toEqual(['n1', 'n2'])
    expect(tree.roots).toEqual([nodeId('n1')])
  })

  it('ignores a duplicate delivery of the same node', () => {
    const event = messageAppended({ nodeId: 'n1' })
    let tree = applyClientEvent(EMPTY_TREE, event)
    tree = applyClientEvent(tree, event)
    expect(tree.nodes.size).toBe(1)
  })

  it('ignores a message whose parent has not been seen yet', () => {
    const tree = applyClientEvent(EMPTY_TREE, messageAppended({ nodeId: 'n2', parentNodeId: 'n1' }))
    expect(tree.nodes.size).toBe(0)
  })

  it('never throws on a malformed payload, and leaves the tree unchanged', () => {
    const bogus: ClientEvent = {
      id: eventId(freshEventId()),
      type: 'message.appended',
      durability: 'durable',
      ts: 0,
      conversationId: CONVO,
      seq: eventCounter,
      payload: { nope: true },
    }
    expect(() => applyClientEvent(EMPTY_TREE, bogus)).not.toThrow()
    expect(applyClientEvent(EMPTY_TREE, bogus)).toBe(EMPTY_TREE)
  })

  it('ignores an unrecognized event type', () => {
    const event: ClientEvent = {
      id: eventId(freshEventId()),
      type: 'run.completed',
      durability: 'durable',
      ts: 0,
      conversationId: CONVO,
      seq: eventCounter,
      payload: {},
    }
    expect(applyClientEvent(EMPTY_TREE, event)).toBe(EMPTY_TREE)
  })

  it('records a branch point without moving the head', () => {
    let tree = applyClientEvent(EMPTY_TREE, messageAppended({ nodeId: 'n1' }))
    tree = applyClientEvent(tree, branchCreated('n1', 'edit'))
    expect(tree.head).toBe(nodeId('n1'))
    expect(tree.branches).toEqual([{ fromNodeId: nodeId('n1'), reason: 'edit' }])
  })

  it('a fork produces two children, each reachable on its own path via pathTo', () => {
    let tree = applyClientEvent(EMPTY_TREE, messageAppended({ nodeId: 'n1' }))
    tree = applyClientEvent(tree, messageAppended({ nodeId: 'n2', parentNodeId: 'n1' }))
    tree = applyClientEvent(tree, branchCreated('n1', 'edit'))
    tree = applyClientEvent(tree, messageAppended({ nodeId: 'n3', parentNodeId: 'n1' }))

    expect(tree.children.get(nodeId('n1'))).toEqual([nodeId('n2'), nodeId('n3')])
    expect(currentPath(tree).map((n) => n.nodeId)).toEqual(['n1', 'n3'])
    expect(pathTo(tree, nodeId('n2')).map((n) => n.nodeId)).toEqual(['n1', 'n2'])
  })

  it('path.moved switches the head to an existing node without appending', () => {
    let tree = applyClientEvent(EMPTY_TREE, messageAppended({ nodeId: 'n1' }))
    tree = applyClientEvent(tree, messageAppended({ nodeId: 'n2', parentNodeId: 'n1' }))
    tree = applyClientEvent(tree, pathMoved('n1', 'n2'))
    expect(tree.head).toBe(nodeId('n1'))
    expect(tree.nodes.size).toBe(2)
  })

  it('path.moved to an unseen node is ignored', () => {
    const tree = applyClientEvent(EMPTY_TREE, pathMoved('ghost'))
    expect(tree.head).toBeUndefined()
  })

  it('currentPath is empty until the first message lands', () => {
    expect(currentPath(EMPTY_TREE)).toEqual([])
  })
})
