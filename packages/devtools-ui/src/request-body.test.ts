import { describe, expect, it } from 'vitest'
import { readableBody } from './request-body.js'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

describe('readableBody', () => {
  it('indents JSON', () => {
    expect(readableBody('{"a":1,"b":[2]}')).toStrictEqual({
      text: '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}',
      images: [],
    })
  })

  it('returns text that is not JSON as it was', () => {
    expect(readableBody('plain words')).toStrictEqual({ text: 'plain words', images: [] })
  })

  it('lifts images out in order and leaves a note where each was', () => {
    const body = JSON.stringify({
      messages: [
        {
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } },
            { type: 'text', text: 'Extract the recipe.' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PNG } },
          ],
        },
      ],
    })
    const readable = readableBody(body)

    expect(readable.images.map((image) => image.mediaType)).toStrictEqual([
      'image/png',
      'image/jpeg',
    ])
    expect(readable.images[0]?.data).toBe(PNG)
    expect(readable.text).not.toContain(PNG)
    expect(readable.text).toContain('image 1 below')
    expect(readable.text).toContain('image 2 below')
    expect(readable.text).toContain('Extract the recipe.')
  })

  it('leaves a data field alone unless it is a drawable image in base64', () => {
    const svg = JSON.stringify({ media_type: 'image/svg+xml', data: PNG })
    const notBase64 = JSON.stringify({ media_type: 'image/png', data: '<script>alert(1)</script>' })
    const noType = JSON.stringify({ data: PNG })
    for (const body of [svg, notBase64, noType]) {
      expect(readableBody(body).images).toStrictEqual([])
    }
    expect(readableBody(notBase64).text).toContain('<script>')
  })
})
