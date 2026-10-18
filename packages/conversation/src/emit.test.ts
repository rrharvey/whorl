import { nodeId, toolCallId, type ContentPart } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import type { SecretHasher } from './content.js'
import { dropSecretAtEmit, tagAtEmit, tagNodeAtEmit } from './emit.js'
import type { MessageNode } from './node.js'

// Readable stand-in for the real keyed hash, which `content.test.ts` covers.
const hashSecret: SecretHasher = (hash) => `hmac-sha256:test:${hash}`

const PLAIN = `sha256:${'0'.repeat(64)}` as const

const part = (data: string, tags: ContentPart['tags'] = []): ContentPart => ({
  kind: 'inline',
  mediaType: 'text/plain',
  bytes: data.length,
  hash: PLAIN,
  tags,
  data,
})

describe('tagAtEmit', () => {
  it('tags an untagged part with what its role implies', () => {
    expect(tagAtEmit(part('hi'), 'user-content', hashSecret).tags).toStrictEqual(['user-content'])
  })

  it('leaves a part the caller already tagged exactly as it came', () => {
    // Hosts may be stricter than the framework and never looser.
    expect(tagAtEmit(part('hi', ['internal']), 'user-content', hashSecret).tags).toStrictEqual([
      'internal',
    ])
  })

  it('drops a secret, keeping the size and the hash as proof', () => {
    const dropped = tagAtEmit(part('sk-live-1234', ['secret']), 'tool-io', hashSecret)
    expect(dropped.kind).toBe('dropped')
    expect(dropped.bytes).toBe(12)
    expect(dropped).not.toHaveProperty('data')
  })

  it('keys the hash it keeps, so the value cannot be recovered by guessing', () => {
    const dropped = tagAtEmit(part('sk-live-1234', ['secret']), 'tool-io', hashSecret)
    expect(dropped.hash).toBe(`hmac-sha256:test:${PLAIN}`)
    expect(dropped.hash).not.toBe(PLAIN)
  })

  it('keys the hash of a secret that was only ever a reference', () => {
    // No bytes to hash here, which is why the keyed hash covers the plain hash
    // rather than the content.
    const ref: ContentPart = {
      kind: 'ref',
      mediaType: 'text/plain',
      bytes: 12,
      hash: PLAIN,
      tags: ['secret'],
      uri: 'blob://x',
    }
    const dropped = tagAtEmit(ref, 'tool-io', hashSecret)
    expect(dropped.kind).toBe('dropped')
    expect(dropped.hash).toBe(`hmac-sha256:test:${PLAIN}`)
  })

  it('leaves an already keyed hash alone rather than keying it twice', () => {
    const keyed = `hmac-sha256:k1:${'a'.repeat(64)}` as const
    const already: ContentPart = {
      kind: 'dropped',
      mediaType: 'text/plain',
      bytes: 12,
      hash: keyed,
      tags: ['secret'],
    }
    expect(tagAtEmit(already, 'tool-io', hashSecret).hash).toBe(keyed)
  })
})

describe('dropSecretAtEmit', () => {
  it('drops a secret and keys the hash, the same as tagAtEmit would', () => {
    const dropped = dropSecretAtEmit(part('sk-live-1234', ['secret']), hashSecret)
    expect(dropped.kind).toBe('dropped')
    expect(dropped.bytes).toBe(12)
    expect(dropped).not.toHaveProperty('data')
    expect(dropped.hash).toBe(`hmac-sha256:test:${PLAIN}`)
  })

  it('leaves an untagged part untagged', () => {
    // The difference from `tagAtEmit`. Nothing here knows what this content is,
    // and no tags is what every projection reads as "treat this as sensitive",
    // so inventing a tag would be the loosening direction.
    expect(dropSecretAtEmit(part('hi'), hashSecret).tags).toStrictEqual([])
  })

  it('leaves a part that is not a secret exactly as it came', () => {
    const tagged = part('hi', ['tool-io'])
    expect(dropSecretAtEmit(tagged, hashSecret)).toBe(tagged)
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
    const tagged = tagNodeAtEmit(node, hashSecret)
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
    expect(tagNodeAtEmit(node, hashSecret).toolCalls?.[0]?.arguments.tags).toStrictEqual([
      'tool-io',
    ])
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
    expect(tagNodeAtEmit(node, hashSecret).toolCalls?.[0]?.arguments.kind).toBe('dropped')
  })

  it('leaves a node with no calls and no reasoning otherwise untouched', () => {
    const node: MessageNode = {
      nodeId: nodeId('n1'),
      role: 'tool',
      parts: [part('12:00')],
      toolCallId: toolCallId('c1'),
      isError: true,
    }
    const tagged = tagNodeAtEmit(node, hashSecret)
    expect(tagged.toolCallId).toBe('c1')
    expect(tagged.isError).toBe(true)
    expect(tagged.parts[0]?.tags).toStrictEqual(['tool-io'])
  })
})
