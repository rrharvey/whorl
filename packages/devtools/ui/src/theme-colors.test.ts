import { describe, expect, it } from 'vitest'
import { themeColors } from './theme-colors.test-support.js'

/** WCAG relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [dark = 0, light = 0] = [luminance(a), luminance(b)].toSorted((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}

const INKS = ['text', 'text-dim', 'accent', 'success', 'danger', 'warning', 'neutral', 'info']
const KINDS = ['kind-model', 'kind-tool', 'kind-outside', 'kind-run']
const GROUNDS = ['bg', 'surface', 'surface-2']

describe.each(['dark', 'light'] as const)('the %s theme', (theme) => {
  const colors = themeColors(theme)
  const color = (name: string): string => {
    const value = colors[name]
    if (value === undefined) throw new Error(`style.css sets no --${name} in the ${theme} theme`)
    return value
  }

  // 4.5:1 is the WCAG AA minimum for body text.
  it.each(INKS.flatMap((ink) => GROUNDS.map((ground) => [ink, ground] as const)))(
    'keeps %s readable on %s',
    (ink, ground) => {
      expect(contrast(color(ink), color(ground))).toBeGreaterThanOrEqual(4.5)
    },
  )

  it.each([...GROUNDS, 'border', 'border-strong', 'text', 'text-dim', 'neutral', 'kind-run'])(
    'keeps %s a plain gray, with no tint',
    (name) => {
      const [r, g, b] = [1, 3, 5].map((at) => color(name).slice(at, at + 2))
      expect([g, b]).toEqual([r, r])
    },
  )

  it('keeps the label on an accent button readable', () => {
    expect(contrast(color('accent-contrast'), color('accent'))).toBeGreaterThanOrEqual(4.5)
  })

  // 7:1 is the stricter WCAG AAA level. Body text is what a reader looks at all day.
  it.each(['bg', 'surface', 'bubble', 'accent-row'])('keeps text easy to read on %s', (ground) => {
    expect(contrast(color('text'), color(ground))).toBeGreaterThanOrEqual(7)
  })

  // 3:1 is the WCAG minimum for a shape that carries meaning, such as a bar.
  it.each(KINDS.flatMap((kind) => GROUNDS.map((ground) => [kind, ground] as const)))(
    'keeps a %s square visible on %s',
    (kind, ground) => {
      expect(contrast(color(kind), color(ground))).toBeGreaterThanOrEqual(3)
    },
  )

  it('gives each kind of row its own colour', () => {
    expect(new Set(KINDS.map(color)).size).toBe(KINDS.length)
  })

  it('gives each meaning its own colour', () => {
    const meanings = INKS.map(color)
    expect(new Set(meanings).size).toBe(meanings.length)
  })
})
