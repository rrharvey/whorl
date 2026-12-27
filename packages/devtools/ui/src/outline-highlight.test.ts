import { expect, it } from 'vitest'
import css from './style.css?raw'

/** The body of the first rule in style.css that starts with this text. */
function rule(start: string): string {
  const at = css.indexOf(start)
  if (at === -1) throw new Error(`style.css has no "${start}" rule`)
  return css.slice(at, css.indexOf('}', at))
}

// An open row pins over the request text scrolling under it, so a see-through
// background would show that text through the row's own.
it.each(['.ol-row.focus {', '@keyframes ol-flash {'])('paints %s with the solid tint', (start) => {
  expect(rule(start)).toContain('background: var(--accent-row);')
})

it('gives the tint a solid colour in both themes', () => {
  const tints = [...css.matchAll(/--accent-row: (.*);/g)].map((match) => match[1])
  expect(tints).toHaveLength(2)
  for (const tint of tints) expect(tint).toMatch(/^#[0-9a-f]{6}$/)
})
