import { describe, expect, it } from 'vitest'
import { secretHasher, type SecretHashKey } from './content.js'

const KEY: SecretHashKey = { id: 'k1', key: new Uint8Array(32).fill(7) }

// The plain hash of 'sk-live-1234', which is what a tombstone would arrive with.
const PLAIN = 'sha256:13c769a106e340705e95e5297be370c0b43bf9d6d3e5c16260ea3f73b5188163' as const

describe('secretHasher', () => {
  it('produces a fixed answer for a fixed key and input', () => {
    // Pinned by hand rather than recomputed by the test, so a later change to
    // what goes into the hash cannot quietly pass. What goes in is the whole
    // plain hash string, `sha256:` prefix included.
    expect(secretHasher(KEY)(PLAIN)).toBe(
      'hmac-sha256:k1:6675bc195279a565e488d6cc11c606035f59a1230c232083dac76fbcdb6dabba',
    )
  })

  it('names the key that produced it, so a rotation leaves old ones checkable', () => {
    expect(secretHasher({ ...KEY, id: 'k2' })(PLAIN).startsWith('hmac-sha256:k2:')).toBe(true)
  })

  it('gives a different answer under a different key', () => {
    const other = secretHasher({ id: 'k1', key: new Uint8Array(32).fill(9) })(PLAIN)
    expect(other).not.toBe(secretHasher(KEY)(PLAIN))
  })

  it('keeps the whole digest, because it is the only thing protecting the tombstone', () => {
    expect(secretHasher(KEY)(PLAIN).split(':')[2]).toHaveLength(64)
  })

  it('is unaffected by a caller that wipes its key buffer afterwards', () => {
    const buffer = new Uint8Array(32).fill(7)
    const hash = secretHasher({ id: 'k1', key: buffer })
    buffer.fill(0)
    expect(hash(PLAIN)).toBe(secretHasher(KEY)(PLAIN))
  })

  it('is unaffected when that buffer is a Buffer', () => {
    // Worth its own case: a `Buffer` is what a host decoding hex actually
    // hands over, and its `slice` returns a view of the same memory rather
    // than a copy.
    const buffer = Buffer.alloc(32, 7)
    const hash = secretHasher({ id: 'k1', key: buffer })
    buffer.fill(0)
    expect(hash(PLAIN)).toBe(secretHasher(KEY)(PLAIN))
  })

  it('refuses a key too short to be worth having', () => {
    // Node pads a short key with zeros rather than complaining, so nothing else
    // would notice.
    expect(() => secretHasher({ id: 'k1', key: new Uint8Array(31) })).toThrow(TypeError)
  })

  it('refuses a key id that would blur the parts of the hash', () => {
    expect(() => secretHasher({ id: 'a:b', key: new Uint8Array(32) })).toThrow(TypeError)
    expect(() => secretHasher({ id: '', key: new Uint8Array(32) })).toThrow(TypeError)
  })
})
