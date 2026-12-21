import type { ContentSummary, ConversationTreeView } from '../../../dist/advanced.js'
import { render } from '@solidjs/testing-library'
import { describe, expect, it } from 'vitest'
import { BlobScope } from './blob-scope.js'
import { ContentParts, nodePreview } from './ContentParts.jsx'

type Node = ConversationTreeView['nodes'][number]

const call = {
  toolCallId: 'toolu_1',
  name: 'search_notes',
  arguments: {
    kind: 'inline',
    mediaType: 'application/json',
    bytes: 35,
    hash: 'sha256:00',
    tags: [],
    text: '{"queries":["quarterly planning"]}',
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
    const parts = [
      {
        kind: 'inline',
        mediaType: 'text/plain',
        bytes: 2,
        hash: 'sha256:00',
        tags: [],
        text: 'hi',
      },
    ] as const
    expect(nodePreview(node({ parts, toolCalls: [call] }))).toBe('hi')
  })

  it('is the calls of a reply that only calls a tool', () => {
    expect(nodePreview(node({ toolCalls: [call] }))).toBe(
      'calls search_notes({"queries":["quarterly planning"]})',
    )
  })

  it('is empty for a message with neither', () => {
    expect(nodePreview(node({}))).toBe('')
  })
})

const stored = (mediaType: string, name?: string): ContentSummary => ({
  kind: 'ref',
  mediaType,
  bytes: 8,
  hash: 'sha256:ab',
  tags: ['user-content'],
  uri: 'blob:sha256:ab',
  ...(name === undefined ? {} : { name }),
})

const shown = (parts: readonly ContentSummary[]) =>
  render(() => (
    <BlobScope.Provider value={{ tenant: 't1', conversationId: 'c1' }}>
      <ContentParts parts={parts} />
    </BlobScope.Provider>
  )).container

describe('ContentParts files', () => {
  it('draws a stored image from the conversation, with its name', () => {
    const container = shown([stored('image/png', 'cat.png')])
    const image = container.querySelector('img')
    expect(image?.getAttribute('src')).toBe(
      '/conversations/c1/blobs?tenant=t1&uri=blob%3Asha256%3Aab',
    )
    expect(image?.getAttribute('alt')).toBe('cat.png')
    expect(container.querySelector('.part-name')?.textContent).toBe('cat.png')
  })

  it('links any other stored file instead of drawing it', () => {
    const container = shown([stored('application/pdf', 'notes.pdf')])
    expect(container.querySelector('img')).toBeNull()
    const link = container.querySelector('a.part-file')
    expect(link?.textContent).toBe('notes.pdf')
    expect(link?.getAttribute('href')).toContain('/conversations/c1/blobs?')
  })

  it('shows only the uri when no conversation is open', () => {
    const { container } = render(() => <ContentParts parts={[stored('image/png')]} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.part-ref code')?.textContent).toBe('blob:sha256:ab')
  })
})
