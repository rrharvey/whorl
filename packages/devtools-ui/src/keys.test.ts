/**
 * The one property the key has to have: parts that differ produce keys that
 * differ, even when the parts contain whatever the key is built out of.
 */

import { describe, expect, it } from 'vitest'
import { compositeKey } from './keys.js'

describe('compositeKey', () => {
  it('tells apart two ways of splitting the same letters', () => {
    expect(compositeKey('a', 'bc')).not.toBe(compositeKey('ab', 'c'))
  })

  it('is not fooled by a part that contains the characters doing the joining', () => {
    expect(compositeKey('1:/', '')).not.toBe(compositeKey('', '1:/'))
    expect(compositeKey('a/b', 'c')).not.toBe(compositeKey('a', 'b/c'))
  })

  it('gives the same parts the same key every time', () => {
    expect(compositeKey('run_7', '12')).toBe(compositeKey('run_7', '12'))
  })

  // The reason this file exists. The old key joined with a zero byte, which
  // made git call every file building one binary and stop showing its diffs.
  it('joins with printable characters only', () => {
    expect(compositeKey('a', 'b')).toMatch(/^[\x20-\x7e]+$/)
  })
})
