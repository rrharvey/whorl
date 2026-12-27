import { describe, expect, it } from 'vitest'
import { layOutJson } from './json-layout.js'

const joined = (text: string): string | undefined =>
  layOutJson(text)
    ?.map((piece) => piece.text)
    .join('')

describe('layOutJson', () => {
  it('lays an object out two spaces to a level', () => {
    expect(joined('{"place":"Lisbon","days":[1,2],"extra":{}}')).toBe(
      '{\n  "place": "Lisbon",\n  "days": [\n    1,\n    2\n  ],\n  "extra": {}\n}',
    )
  })

  it('keeps every character that parsing would change', () => {
    // A number past what a double can hold, a key written twice, an escape
    // written out, and an exponent.
    const text = '{"id":12345678901234567890,"a":1,"a":2,"word":"caf\\u00e9 \\"x\\"","n":1.0e+2}'
    const shown = joined(text)
    expect(shown).toContain('12345678901234567890')
    expect(shown).toContain('"a": 1,\n  "a": 2')
    expect(shown).toContain('"caf\\u00e9 \\"x\\""')
    expect(shown).toContain('1.0e+2')
  })

  it('changes nothing but the space outside strings', () => {
    const text = '{"a" : [ true,false , null ],\n"b":"two  spaces, a : and a { inside"}'
    const words = (layOutJson(text) ?? []).filter((piece) => piece.kind !== 'space')
    expect(words.map((piece) => piece.text).join('')).toBe(
      '{"a":[true,false,null],"b":"two  spaces, a : and a { inside"}',
    )
  })

  it('says what each piece is, so a key can be told from a value', () => {
    const kinds = (layOutJson('{"a":"b","c":[1,true,null]}') ?? [])
      .filter((piece) => piece.kind !== 'space' && piece.kind !== 'punct')
      .map((piece) => `${piece.kind} ${piece.text}`)
    expect(kinds).toStrictEqual([
      'key "a"',
      'str "b"',
      'key "c"',
      'num 1',
      'bool true',
      'null null',
    ])
  })

  it('leaves anything that is not an object or a list alone', () => {
    expect(layOutJson('sunny, high of 24')).toBeUndefined()
    expect(layOutJson('"sunny"')).toBeUndefined()
    expect(layOutJson('{"place":')).toBeUndefined()
  })
})
