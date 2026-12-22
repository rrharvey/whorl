import { expect, it } from 'vitest'
import css from './style.css?raw'

/** The body of the rule in style.css with this selector. */
function rule(selector: string): string {
  const at = css.indexOf(`\n${selector} {`)
  if (at === -1) throw new Error(`style.css has no "${selector}" rule`)
  return css.slice(at, css.indexOf('}', at))
}

// A message's box touches the edge of the scrolling pane, which cuts off
// whatever is drawn outside it. An inset outline stays whole.
it("draws a selected message's outline inside its box", () => {
  expect(rule('.chat-msg.selected .chat-body')).toContain('box-shadow: inset 0 0 0 1px')
})

it('lets a message hang out as far on the right as on the left', () => {
  const body = rule('.chat-body')
  const hang = Number(/margin: 0 -(\d+)px;/.exec(body)?.[1])
  expect(body).toContain(`max-width: calc(100% + ${hang * 2}px);`)
  // The view's own padding makes the room, so the pane never scrolls sideways.
  expect(rule('.chat-view')).toMatch(new RegExp(`padding: 16px ${hang}px `))
})
