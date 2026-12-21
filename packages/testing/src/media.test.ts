import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { wordPdf, wordPng } from './media.js'

describe('wordPng', () => {
  it('writes a grayscale PNG sized to the word, with ink where the letters are', () => {
    const png = wordPng('ab')
    expect([...png.subarray(0, 8)]).toStrictEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const view = new DataView(png.buffer, png.byteOffset)
    const width = view.getUint32(16)
    const height = view.getUint32(20)
    // Two letters of five columns, one gap, and two columns of margin a side, at 16 pixels each.
    expect([width, height]).toStrictEqual([(2 + 11 + 2) * 16, (2 + 7 + 2) * 16])
    const idatLength = view.getUint32(33)
    const raw = inflateSync(png.subarray(41, 41 + idatLength))
    const dark = raw.filter((byte, index) => index % (width + 1) !== 0 && byte === 0).length
    expect(dark).toBeGreaterThan(0)
  })

  it('refuses a character the font cannot draw', () => {
    expect(() => wordPng('a1')).toThrow(RangeError)
  })
})

describe('wordPdf', () => {
  it('writes one page stating the word, with offsets that point at each object', () => {
    const text = new TextDecoder().decode(wordPdf('Heron'))
    expect(text.startsWith('%PDF-1.4\n')).toBe(true)
    expect(text).toContain('(The secret word is Heron.) Tj')
    const offsets = [...text.matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]))
    expect(offsets).toHaveLength(5)
    offsets.forEach((offset, index) => {
      expect(text.slice(offset).startsWith(`${index + 1} 0 obj`)).toBe(true)
    })
  })
})
