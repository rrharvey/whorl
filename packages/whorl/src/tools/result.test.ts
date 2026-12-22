import { describe, expect, it } from 'vitest'
import { toToolResult } from './result.js'

const NOTHING = 'The tool ran and returned nothing.'

describe('toToolResult', () => {
  it.each([
    ['a string', 'sunny', 'sunny'],
    ['an empty string', '', ''],
    ['a plain object', { city: 'Chicago', temp: 18 }, '{"city":"Chicago","temp":18}'],
    ['an empty object', {}, '{}'],
    ['an array', [1, 2], '[1,2]'],
    ['a number', 0, '0'],
    ['a boolean', false, 'false'],
    ['undefined', undefined, NOTHING],
    ['null', null, NOTHING],
    ['content that is an object', { content: { temp: 18 } }, '{"temp":18}'],
    ['content that is missing', { content: undefined }, NOTHING],
    [
      'an object that only happens to have a content field',
      { content: 5, author: 'Sam' },
      '{"content":5,"author":"Sam"}',
    ],
  ])('makes text of %s', (_, returned, content) => {
    expect(toToolResult('weather', returned)).toEqual({ content })
  })

  it('returns a result whose content is text as it is', () => {
    const result = { content: 'no', isError: true }
    expect(toToolResult('weather', result)).toBe(result)
  })

  it('keeps the other result fields when it converts the content', () => {
    expect(toToolResult('weather', { content: { why: 'closed' }, isError: true })).toEqual({
      content: '{"why":"closed"}',
      isError: true,
    })
    expect(toToolResult('weather', { endTurn: { text: 'Done.' } })).toEqual({
      content: NOTHING,
      endTurn: { text: 'Done.' },
    })
  })

  it('throws an error naming the tool for a value with no JSON form', () => {
    const loop: Record<string, unknown> = {}
    loop['self'] = loop
    for (const returned of [loop, 1n, () => 'x', { content: Symbol('x') }]) {
      expect(() => toToolResult('weather', returned)).toThrow(
        /^weather ran, but what it returned cannot be turned into text: .*Return a string/s,
      )
    }
  })
})
