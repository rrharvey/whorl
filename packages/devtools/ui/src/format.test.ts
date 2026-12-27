import { describe, expect, it } from 'vitest'
import {
  formatBytes,
  formatCallCost,
  formatCost,
  formatExactBytes,
  formatExactMs,
  formatInt,
  formatMs,
  formatShare,
  formatRelative,
  formatMoney,
  formatTook,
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

  it('renders large counts in full, never abbreviated', () => {
    expect(formatTokens(12_345)).toBe('12,345')
  })
})

describe('formatInt', () => {
  it('puts a comma between each three digits', () => {
    expect(formatInt(0)).toBe('0')
    expect(formatInt(999)).toBe('999')
    expect(formatInt(1000)).toBe('1,000')
    expect(formatInt(18_204)).toBe('18,204')
    expect(formatInt(1_234_567)).toBe('1,234,567')
  })

  it('keeps the sign of a negative number', () => {
    expect(formatInt(-1500)).toBe('-1,500')
  })
})

describe('formatExactMs', () => {
  it('renders whole milliseconds however long the duration', () => {
    expect(formatExactMs(250)).toBe('250 ms')
    expect(formatExactMs(4812)).toBe('4,812 ms')
  })

  it('renders undefined as an em dash', () => {
    expect(formatExactMs(undefined)).toBe('—')
  })
})

describe('formatExactBytes', () => {
  it('renders the byte count in full', () => {
    expect(formatExactBytes(8412)).toBe('8,412 B')
  })
})

describe('formatCallCost', () => {
  it('keeps six decimal places, so a small call does not print as zero', () => {
    expect(formatCallCost(0.0000421, 'USD')).toBe('0.000042 USD')
  })
})

describe('formatShare', () => {
  it('renders a part of a whole as a percentage', () => {
    expect(formatShare(1, 4)).toBe('25.0%')
  })

  it('renders a dash when there is no whole to take a share of', () => {
    expect(formatShare(0, 0)).toBe('—')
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

describe('formatMoney', () => {
  it('rounds to what a glance needs, and never shows a real cost as nothing', () => {
    expect(formatMoney(0.00618, 'USD')).toBe('$0.0062')
    expect(formatMoney(0.00000022, 'USD')).toBe('<$0.0001')
    expect(formatMoney(12.345, 'USD')).toMatch(/^\$12\.3[45]$/)
  })

  it('names any other currency', () => {
    expect(formatMoney(0.0062, 'EUR')).toBe('0.0062 EUR')
  })
})

describe('formatTook', () => {
  it('moves from milliseconds up to days', () => {
    expect(formatTook(172)).toBe('172 ms')
    expect(formatTook(2140)).toBe('2.1 s')
    expect(formatTook(64_000)).toBe('1 m 4 s')
    expect(formatTook(5_079_100)).toBe('1 h 25 m')
    expect(formatTook(183_600_000)).toBe('2 d 3 h')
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
