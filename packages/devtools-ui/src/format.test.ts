import { describe, expect, it } from 'vitest'
import {
  formatBytes,
  formatCost,
  formatMs,
  formatRelative,
  formatSpend,
  formatTimestamp,
  formatTokens,
} from './format.js'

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

describe('formatSpend', () => {
  const usd = { currency: 'USD', amount: 0.0042 }

  it('says nothing when nothing was spent', () => {
    expect(formatSpend({ unpriced: 0, unmetered: 0 })).toBeUndefined()
  })

  it('says unpriced when tokens were spent and no price covered them', () => {
    expect(formatSpend({ unpriced: 2, unmetered: 0 })).toBe('unpriced')
  })

  it('shows the money a price sheet covered', () => {
    expect(formatSpend({ cost: usd, unpriced: 0, unmetered: 0 })).toBe('0.0042 USD')
  })

  it('names the calls a total leaves out', () => {
    expect(formatSpend({ cost: usd, unpriced: 1, unmetered: 0 })).toBe('0.0042 USD + 1 unpriced')
  })

  it('reads as a floor when a request was never metered', () => {
    expect(formatSpend({ cost: usd, unpriced: 0, unmetered: 1 })).toBe('at least 0.0042 USD')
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

describe('formatRelative', () => {
  const now = Date.UTC(2026, 0, 10, 12, 0, 0)

  it('renders undefined as an em dash', () => {
    expect(formatRelative(undefined, now)).toBe('—')
  })

  it('says "just now" inside a minute', () => {
    expect(formatRelative(now - 20_000, now)).toBe('just now')
  })

  it('counts minutes, hours and days', () => {
    expect(formatRelative(now - 14 * 60_000, now)).toBe('14 min ago')
    expect(formatRelative(now - 3 * 3_600_000, now)).toBe('3 h ago')
    expect(formatRelative(now - 2 * 86_400_000, now)).toBe('2 d ago')
  })

  it('falls back to the date past a week', () => {
    expect(formatRelative(now - 9 * 86_400_000, now)).toBe('2026-01-01')
  })

  it('never counts into the future', () => {
    expect(formatRelative(now + 60_000, now)).toBe('just now')
  })
})
