import { describe, expect, it } from 'vitest'
import favicon from '../public/whorl.svg?raw'
import { WHORL_PATH } from './whorl-path.js'

/** The two values `--accent` takes in style.css, dark theme first. */
const ACCENT_DARK = '#f2a541'
const ACCENT_LIGHT = '#a86a10'

describe('the whorl', () => {
  it('is the same line on the page and in the browser tab', () => {
    expect(favicon).toContain(`d="${WHORL_PATH}"`)
  })

  // The tab icon is its own document, so it cannot read the page's CSS
  // variables — it repeats both accent colours as literal hex and picks
  // between them itself. Change --accent in style.css and change them here.
  it('wears both accent colours, and starts on the light one', () => {
    expect(favicon).toContain(`fill="${ACCENT_LIGHT}"`)
    expect(favicon).toContain(`prefers-color-scheme:dark){path{fill:${ACCENT_DARK}}`)
  })

  it('closes, so it fills', () => {
    expect(WHORL_PATH.startsWith('M')).toBe(true)
    expect(WHORL_PATH.endsWith('Z')).toBe(true)
  })
})
