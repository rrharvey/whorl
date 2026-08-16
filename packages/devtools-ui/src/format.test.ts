import { describe, expect, it } from 'vitest'
import { formatBytes, formatCost, formatMs, formatTimestamp, formatTokens } from './format.js'

describe('formatMs', () => {
  it('renders sub-second durations in ms', () => {
    expect(formatMs(250)).toBe('250ms')
  })

  it('renders durations at or above a second in seconds', () => {
    expect(formatMs(1500)).toBe('1.5s')
  })

  it('renders undefined as an em dash', () => {
    expect(formatMs(undefined)).toBe('—')
  })
})

describe('formatBytes', () => {
  it('renders sub-KB sizes in bytes', () => {
    expect(formatBytes(512)).toBe('512B')
  })

  it('renders KB-scale sizes', () => {
    expect(formatBytes(2048)).toBe('2.0KB')
  })

  it('renders MB-scale sizes', () => {
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0MB')
  })
})

describe('formatTokens', () => {
  it('renders small counts verbatim', () => {
    expect(formatTokens(42)).toBe('42')
  })

  it('renders large counts in thousands', () => {
    expect(formatTokens(12_345)).toBe('12.3k')
  })
})

describe('formatCost', () => {
  it('renders undefined as unpriced', () => {
    expect(formatCost(undefined)).toBe('unpriced')
  })

  it('renders an amount with its currency', () => {
    expect(formatCost({ currency: 'USD', amount: 0.1234567 })).toBe('0.1235 USD')
  })
})

describe('formatTimestamp', () => {
  it('renders undefined as an em dash', () => {
    expect(formatTimestamp(undefined)).toBe('—')
  })

  it('renders a timestamp as ISO 8601', () => {
    expect(formatTimestamp(0)).toBe('1970-01-01T00:00:00.000Z')
  })
})
