import { describe, expect, it } from 'vitest'
import { parseProtocolVersion } from './protocol.js'

describe('parseProtocolVersion', () => {
  it('reads a positive whole number in plain digits', () => {
    expect(parseProtocolVersion('1')).toBe(1)
    expect(parseProtocolVersion(' 12 ')).toBe(12)
  })

  it.each([null, '', '0', '01', '-1', '1.0', '1e3', 'v1', '1, 2', '9999999999'])(
    'refuses %j',
    (value) => {
      expect(parseProtocolVersion(value)).toBeUndefined()
    },
  )
})
