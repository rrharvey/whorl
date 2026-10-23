import type { ContentHash, ContentPart, RefContent } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { contentShape, contentShapes } from './content.js'

/** An internal JSON part, the shape a body or a detail in an older log takes. */
const internalJson = (data: string, hash: ContentHash): ContentPart => ({
  kind: 'inline',
  mediaType: 'application/json',
  bytes: data.length,
  hash,
  tags: ['internal'],
  data,
})

const INLINE: ContentPart = {
  kind: 'inline',
  mediaType: 'text/plain',
  bytes: 5,
  hash: 'sha256:abc',
  tags: ['user-content'],
  data: 'hello',
}

const REF: RefContent = {
  kind: 'ref',
  mediaType: 'application/pdf',
  bytes: 900_000,
  hash: 'sha256:def',
  tags: ['tool-io'],
  uri: 'blob://conv_1/def',
  preview: 'Dear Bob, the wire transfer',
}

const DROPPED: ContentPart = {
  kind: 'dropped',
  mediaType: 'text/plain',
  bytes: 40,
  hash: 'hmac-sha256:ghi',
  tags: ['secret'],
}

describe('contentShape', () => {
  it('keeps the four metadata fields and the kind', () => {
    expect(contentShape(INLINE)).toStrictEqual({
      kind: 'inline',
      mediaType: 'text/plain',
      bytes: 5,
      hash: 'sha256:abc',
      tags: ['user-content'],
    })
  })

  it('never carries inline data through', () => {
    expect(contentShape(INLINE)).not.toHaveProperty('data')
  })

  /**
   * The one that gets forwarded by accident. `preview` is typed as a debugging
   * aid and sits among the metadata, which makes it look like metadata. It is
   * the first characters of the content.
   */
  it('never carries a preview through', () => {
    const shape = contentShape(REF)
    expect(shape).not.toHaveProperty('preview')
    expect(shape).not.toHaveProperty('uri')
    expect(JSON.stringify(shape)).not.toContain('wire transfer')
  })

  it('records a dropped secret as proof it was there', () => {
    expect(contentShape(DROPPED)).toStrictEqual({
      kind: 'dropped',
      mediaType: 'text/plain',
      bytes: 40,
      hash: 'hmac-sha256:ghi',
      tags: ['secret'],
    })
  })

  /**
   * Every other reader treats an unrecognized tag as safe to keep. This sink
   * does not read tags at all, so a tag vocabulary that grows cannot open a
   * hole here.
   */
  it('forwards no bytes whatever the tags say', () => {
    const revealing: ContentPart = { ...INLINE, tags: ['user-content', 'model-output'] }
    expect(contentShape(revealing)).not.toHaveProperty('data')
  })
})

describe('contentShapes', () => {
  it('finds parts wherever a payload puts them', () => {
    const payload = {
      parts: [INLINE, REF],
      result: DROPPED,
      nested: { deeper: { arguments: INLINE } },
      unrelated: 'a string',
      count: 3,
    }
    const shapes = contentShapes(payload)
    expect(shapes).toHaveLength(4)
    expect(shapes.map((shape) => shape.hash)).toStrictEqual([
      'sha256:abc',
      'sha256:def',
      'hmac-sha256:ghi',
      'sha256:abc',
    ])
  })

  it('keeps the shape of a request body an older log recorded, and none of its text', () => {
    const request: ContentPart = {
      kind: 'inline',
      mediaType: 'application/json',
      bytes: 41,
      hash: 'sha256:req',
      tags: ['internal'],
      data: '{"system":"Judge the draft.","prompt":"hello"}',
    }
    const shapes = contentShapes({
      providerId: 'anthropic',
      model: 'haiku',
      renderedBytes: 41,
      request,
    })
    expect(shapes).toStrictEqual([
      {
        kind: 'inline',
        mediaType: 'application/json',
        bytes: 41,
        hash: 'sha256:req',
        tags: ['internal'],
      },
    ])
    expect(JSON.stringify(shapes)).not.toContain('Judge the draft')
  })

  it('keeps the shape of a response body and a detail an older log recorded, and none of their text', () => {
    const response = contentShapes({
      stopReason: 'end',
      deltaCount: 0,
      response: internalJson('{"levels":["close"]}', 'sha256:res'),
    })
    const detail = contentShapes({
      name: 'forecast',
      result: internalJson('light rain', 'sha256:out'),
      detail: internalJson('{"candidates":["r1"]}', 'sha256:det'),
    })
    expect(response.map((shape) => shape.hash)).toStrictEqual(['sha256:res'])
    expect(detail.map((shape) => shape.hash)).toStrictEqual(['sha256:out', 'sha256:det'])
    expect(JSON.stringify([...response, ...detail])).not.toMatch(/levels|candidates|light rain/)
  })

  it('leaks nothing from a payload it does not understand', () => {
    const payload = {
      somethingNew: { secretValue: 'do-not-forward', part: INLINE },
      alsoNew: [{ token: 'sk-live-1234' }],
    }
    expect(JSON.stringify(contentShapes(payload))).not.toContain('do-not-forward')
    expect(JSON.stringify(contentShapes(payload))).not.toContain('sk-live-1234')
  })

  it('returns nothing for a payload with no content in it', () => {
    expect(contentShapes({ code: 'over-hard-limit', message: 'too big' })).toStrictEqual([])
    expect(contentShapes(undefined)).toStrictEqual([])
    expect(contentShapes(null)).toStrictEqual([])
    expect(contentShapes('a string')).toStrictEqual([])
  })

  it('does not descend into a part, so its data is never even visited', () => {
    const sneaky = { ...INLINE, data: JSON.stringify({ ...REF }) }
    const shapes = contentShapes({ parts: [sneaky] })
    expect(shapes).toHaveLength(1)
    expect(JSON.stringify(shapes)).not.toContain('wire transfer')
  })

  it('gives up rather than looping on a payload that points at itself', () => {
    const cyclic: Record<string, unknown> = { part: INLINE }
    cyclic.self = cyclic
    expect(() => contentShapes(cyclic)).not.toThrow()
  })

  it('ignores an object that only half looks like content', () => {
    const notContent = { mediaType: 'text/plain', bytes: 5, hash: 'sha256:abc' }
    expect(contentShapes({ notContent })).toStrictEqual([])
  })
})
