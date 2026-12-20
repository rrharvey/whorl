import type { ContentPart } from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import { inlineText } from '../run/index.js'
import { describe, expect, it } from 'vitest'
import { DEFAULT_REVEAL_TAGS, projectContent } from './content.js'

const DROPPED: ContentPart = {
  kind: 'dropped',
  mediaType: 'text/plain',
  bytes: 41,
  hash: 'hmac-sha256:deadbeef',
  tags: ['secret'],
}

describe('projectContent', () => {
  it('reveals user-content under the default reveal set', () => {
    const part = inlineText('hello', ['user-content'])
    const projected = projectContent(part, DEFAULT_REVEAL_TAGS)
    expect(projected).toStrictEqual({ ...part, kind: 'inline' })
  })

  it('reveals model-output under the default reveal set', () => {
    const part = inlineText('hi there', ['model-output'])
    expect(projectContent(part, DEFAULT_REVEAL_TAGS).kind).toBe('inline')
  })

  it('redacts internal content by default', () => {
    const part = inlineText('you are a helpful assistant', ['internal'])
    const projected = projectContent(part, DEFAULT_REVEAL_TAGS)
    expect(projected).toStrictEqual({
      kind: 'redacted',
      mediaType: part.mediaType,
      bytes: part.bytes,
      hash: part.hash,
      tags: part.tags,
    })
    expect('data' in projected).toBe(false)
  })

  it('redacts tool-io content by default', () => {
    const part = inlineText('{"query":"weather in Tokyo"}', ['tool-io'])
    expect(projectContent(part, DEFAULT_REVEAL_TAGS).kind).toBe('redacted')
  })

  it('redacts content with no tags — untagged means restricted', () => {
    const part = inlineText('mystery', [])
    expect(projectContent(part, DEFAULT_REVEAL_TAGS).kind).toBe('redacted')
  })

  it('redacts a tag this build has never heard of', () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- simulating a newer producer's tag
    const part = inlineText('from a newer producer', ['pii-email' as ContentTag])
    expect(projectContent(part, DEFAULT_REVEAL_TAGS).kind).toBe('redacted')
  })

  it('always redacts a dropped (secret) part, whatever revealTags says', () => {
    const wideOpen = new Set<ContentTag>([
      'secret',
      'user-content',
      'model-output',
      'internal',
      'tool-io',
    ])
    const projected = projectContent(DROPPED, wideOpen)
    expect(projected.kind).toBe('redacted')
    expect('data' in projected).toBe(false)
  })

  it('reveals tool-io when the caller widens revealTags', () => {
    const part = inlineText('{"query":"weather"}', ['tool-io'])
    const projected = projectContent(part, new Set<ContentTag>(['tool-io']))
    expect(projected.kind).toBe('inline')
  })

  it('preserves kind and uri on a visible ref part', () => {
    const part: ContentPart = {
      kind: 'ref',
      mediaType: 'image/png',
      bytes: 2048,
      hash: 'sha256:abc',
      tags: ['user-content'],
      uri: 'blob://conv_1/abc',
      preview: 'a small photo',
    }
    const projected = projectContent(part, DEFAULT_REVEAL_TAGS)
    expect(projected).toStrictEqual({ ...part, kind: 'ref' })
  })

  it('defaults revealTags to DEFAULT_REVEAL_TAGS when none is given', () => {
    const visible = inlineText('hi', ['model-output'])
    const hidden = inlineText('secret plan', ['internal'])
    expect(projectContent(visible).kind).toBe('inline')
    expect(projectContent(hidden).kind).toBe('redacted')
  })
})
