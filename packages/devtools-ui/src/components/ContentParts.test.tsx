import type { ConversationTreeView } from '@rrharvey/whorl-devtools'
import { describe, expect, it } from 'vitest'
import { nodePreview } from './ContentParts.jsx'

type Node = ConversationTreeView['nodes'][number]

const call = {
  toolCallId: 'toolu_1',
  name: 'suggest_recipes',
  arguments: {
    kind: 'inline',
    mediaType: 'application/json',
    bytes: 35,
    text: '{"queries":["fall vegetable stew"]}',
  },
} as const

const node = (fields: Partial<Node>): Node => ({
  nodeId: 'n1',
  role: 'assistant',
  parts: [],
  interrupted: false,
  onPath: true,
  ...fields,
})

describe('nodePreview', () => {
  it('is the text of a message that has some', () => {
    const parts = [{ kind: 'inline', mediaType: 'text/plain', bytes: 2, text: 'hi' }] as const
    expect(nodePreview(node({ parts, toolCalls: [call] }))).toBe('hi')
  })

  it('is the calls of a reply that only calls a tool', () => {
    expect(nodePreview(node({ toolCalls: [call] }))).toBe(
      'calls suggest_recipes({"queries":["fall vegetable stew"]})',
    )
  })

  it('is empty for a message with neither', () => {
    expect(nodePreview(node({}))).toBe('')
  })
})
