import { describe, expect, it } from 'vitest'
import { inlineText, renderedHash, sha256, utf8Bytes } from './content.js'

describe('sha256', () => {
  it('is prefixed by its algorithm, so the two hash kinds stay apart on sight', () => {
    expect(sha256(new TextEncoder().encode(''))).toBe(
      'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
  })
})

describe('utf8Bytes', () => {
  it('counts bytes, not characters', () => {
    // Four characters, and eight bytes. A length-based count would under-measure
    // by half, and under-measuring is the direction that overruns a budget.
    expect(utf8Bytes('héllo'.slice(0, 4))).toBe(5)
    expect(utf8Bytes('日本語')).toBe(9)
    expect('日本語'.length).toBe(3)
  })
})

describe('inlineText', () => {
  it('measures and hashes what it carries', () => {
    const part = inlineText('日本語', ['model-output'])
    expect(part).toStrictEqual({
      kind: 'inline',
      mediaType: 'text/plain',
      bytes: 9,
      hash: sha256(new TextEncoder().encode('日本語')),
      tags: ['model-output'],
      data: '日本語',
    })
  })

  it('leaves tags empty when told nothing, which reads as restricted', () => {
    expect(inlineText('hello').tags).toStrictEqual([])
  })
})

describe('renderedHash', () => {
  it('covers the body and nothing else', () => {
    const body = new TextEncoder().encode('{"model":"claude-opus-5"}')
    expect(renderedHash(body)).toBe(sha256(body))
  })
})
