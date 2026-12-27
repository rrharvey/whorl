/** The words a recorded field shows under, and the names that have none. */

import { describe, expect, it } from 'vitest'
import { FIELD_WORDS, fieldWords } from './field-words.js'

describe('the words for a recorded field', () => {
  it('uses plain words, with no name left run together', () => {
    expect(fieldWords('stopReason')).toBe('why it stopped')
    for (const words of Object.values(FIELD_WORDS)) expect(words).not.toMatch(/[a-z][A-Z]/)
  })

  it('splits a name it does not know, so a new setting still reads', () => {
    expect(fieldWords('modelSettings.maxOutputTokens')).toBe('max output tokens')
    expect(fieldWords('modelSettings.providerOptions.nimbus')).toBe('options for nimbus')
    expect(fieldWords('toString')).toBe('to string')
  })
})
