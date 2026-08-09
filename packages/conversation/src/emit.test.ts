import { nodeId, toolCallId, type ContentPart } from '@rharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { tagAtEmit, tagNodeAtEmit } from './emit.js'
import type { MessageNode } from './node.js'

const part = (data: string, tags: ContentPart['tags'] = []): ContentPart => ({
  kind: 'inline',
  mediaType: 'text/plain',
  bytes: data.length,
  hash: `sha256:${'0'.repeat(64)}`,
  tags,
  data,
})

describe('tagAtEmit', () => {
  it('tags an untagged part with what its role implies', () => {
    expect(tagAtEmit(part('hi'), 'user-content').tags).toStrictEqual(['user-content'])
  })

  it('leaves a part the caller already tagged exactly as it came', () => {
    // Hosts may be stricter than the framework and never looser.
    expect(tagAtEmit(part('hi', ['internal']), 'user-content').tags).toStrictEqual(['internal'])
  })

  it('drops a secret, keeping the size and the hash as proof', () => {
    const dropped = tagAtEmit(part('sk-live-1234', ['secret']), 'tool-io')
    expect(dropped.kind).toBe('dropped')
    expect(dropped.bytes).toBe(12)
    expect(dropped).not.toHaveProperty('data')
  })
})

describe('tagNodeAtEmit', () => {
  it('tags the body by role and the reasoning block as internal', () => {
    const node: MessageNode = {
      nodeId: nodeId('n1'),
      role: 'assistant',
      parts: [part('the answer')],
      reasoning: { provider: 'anthropic', block: part('{"type":"thinking"}') },
    }
    const tagged = tagNodeAtEmit(node)
    expect(tagged.parts[0]?.tags).toStrictEqual(['model-output'])
    // Internal whatever the role: reasoning is never the answer the user saw.
    expect(tagged.reasoning?.block.tags).toStrictEqual(['internal'])
  })

  it('tags tool call arguments as tool-io', () => {
    const node: MessageNode = {
      nodeId: nodeId('n1'),
      role: 'assistant',
      parts: [],
      toolCalls: [
        { toolCallId: toolCallId('c1'), name: 'clock', arguments: part('{"zone":"UTC"}') },
      ],
    }
    expect(tagNodeAtEmit(node).toolCalls?.[0]?.arguments.tags).toStrictEqual(['tool-io'])
  })

  it('drops a secret in tool arguments before it reaches the log', () => {
    // Tools are supposed to inject credentials from host config and never take
    // them as arguments. "Supposed to" is not a mechanism; this is.
    const node: MessageNode = {
      nodeId: nodeId('n1'),
      role: 'assistant',
      parts: [],
      toolCalls: [
        {
          toolCallId: toolCallId('c1'),
          name: 'charge',
          arguments: part('{"key":"sk-live"}', ['secret']),
        },
      ],
    }
    expect(tagNodeAtEmit(node).toolCalls?.[0]?.arguments.kind).toBe('dropped')
  })

  it('leaves a node with no calls and no reasoning otherwise untouched', () => {
    const node: MessageNode = {
      nodeId: nodeId('n1'),
      role: 'tool',
      parts: [part('12:00')],
      toolCallId: toolCallId('c1'),
      isError: true,
    }
    const tagged = tagNodeAtEmit(node)
    expect(tagged.toolCallId).toBe('c1')
    expect(tagged.isError).toBe(true)
    expect(tagged.parts[0]?.tags).toStrictEqual(['tool-io'])
  })
})
