import { describe, expect, it } from 'vitest'
import { randomConversationName } from './names.js'

describe('a name for a new conversation', () => {
  it('reads as an adjective, a noun and four digits', () => {
    expect(randomConversationName()).toMatch(/^[a-z]+-[a-z]+-\d{4}$/)
  })

  it('comes from the random source it is given', () => {
    const draws = [0, 0, 0.0042]
    expect(randomConversationName(() => draws.shift() ?? 0)).toBe('amber-badger-0042')
  })

  it('differs from one call to the next', () => {
    const names = new Set(Array.from({ length: 50 }, () => randomConversationName()))
    expect(names.size).toBeGreaterThan(45)
  })
})
