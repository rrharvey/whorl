import { describe, expect, it } from 'vitest'
import { isUlid, newEventId, ulid, ULID_LENGTH, ulidTimestamp } from './ulid.js'

const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{26}$/

describe('ulid', () => {
  it('is 26 characters of Crockford base32', () => {
    expect(ulid()).toHaveLength(ULID_LENGTH)
    expect(ulid()).toMatch(CROCKFORD)
  })

  it('round-trips the timestamp it was given', () => {
    const at = 1_786_579_200_123
    expect(ulidTimestamp(ulid(at))).toBe(at)
  })

  it('encodes the epoch and the far future without losing precision', () => {
    expect(ulidTimestamp(ulid(0))).toBe(0)
    const maxTime = 2 ** 48 - 1
    expect(ulidTimestamp(ulid(maxTime))).toBe(maxTime)
  })

  it('sorts lexicographically by time', () => {
    const earlier = ulid(1_000_000_000_000)
    const later = ulid(1_000_000_000_001)
    expect(earlier < later).toBe(true)
  })

  it('does not repeat within a millisecond', () => {
    const at = 1_786_579_200_123
    const ids = new Set(Array.from({ length: 1000 }, () => ulid(at)))
    expect(ids.size).toBe(1000)
  })

  it('rejects timestamps it cannot encode', () => {
    expect(() => ulid(-1)).toThrow(RangeError)
    expect(() => ulid(1.5)).toThrow(RangeError)
    expect(() => ulid(2 ** 48)).toThrow(RangeError)
  })
})

describe('isUlid', () => {
  it('accepts what ulid produces', () => {
    expect(isUlid(ulid())).toBe(true)
  })

  it('rejects the wrong length', () => {
    expect(isUlid('')).toBe(false)
    expect(isUlid(ulid().slice(1))).toBe(false)
    expect(isUlid(ulid() + 'A')).toBe(false)
  })

  it('rejects characters outside the alphabet', () => {
    // Crockford leaves out I, L, O, and U so no letter reads as a digit.
    expect(isUlid('0'.repeat(25) + 'I')).toBe(false)
    expect(isUlid('0'.repeat(25) + 'l')).toBe(false)
    expect(isUlid('0'.repeat(25) + 'U')).toBe(false)
  })

  it('rejects a timestamp that overflows 48 bits', () => {
    expect(isUlid('8' + '0'.repeat(25))).toBe(false)
    expect(isUlid('7' + 'Z'.repeat(25))).toBe(true)
  })
})

describe('ulidTimestamp', () => {
  it('rejects anything that is not a ULID', () => {
    expect(() => ulidTimestamp('nope')).toThrow(TypeError)
  })
})

describe('newEventId', () => {
  it('mints a ULID', () => {
    expect(isUlid(newEventId())).toBe(true)
  })

  it('accepts a pinned timestamp', () => {
    expect(ulidTimestamp(newEventId(42))).toBe(42)
  })
})
