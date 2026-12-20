/**
 * The one thing the whole live view rests on: an event arriving must not take
 * the screen away from the reader. Everything the reader has set — where the
 * cursor stands, which lenses are lit, what the side panel has open — lives inside
 * this component, so if an append disposes it, all of it is gone.
 */

import type { TimelineEvent } from '../../../dist/advanced.js'
import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { beforeEach, describe, expect, it } from 'vitest'
import { event, timelineOf, TREE, ON_EVENTS } from '../fixtures.test-support.js'
import { StreamWorkspace } from './StreamWorkspace.jsx'

const opening: readonly TimelineEvent[] = [
  event(1, 100, 'message.appended', { nodeId: 'n1', role: 'user' }),
  event(2, 200, 'tool.call.requested', { runId: 'r1', name: 'search' }),
  event(3, 300, 'message.appended', { nodeId: 'n2', role: 'assistant' }),
]

const rows = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('.ev'),
]

function row(container: HTMLElement, index: number): HTMLElement {
  const found = rows(container)[index]
  if (found === undefined) throw new Error(`no row ${index}`)
  return found
}

const selectedRow = (container: HTMLElement): HTMLElement | null =>
  container.querySelector('.ev.selected')

function open(events: readonly TimelineEvent[]) {
  const [timeline, setTimeline] = createSignal(timelineOf(events))
  const { container } = render(() => (
    <StreamWorkspace
      scope={{ conversationId: 'c1' }}
      conversationId="c1"
      tree={TREE}
      timeline={timeline()}
      place={ON_EVENTS}
    />
  ))
  return { container, setTimeline }
}

describe('StreamWorkspace under an append', () => {
  beforeEach(() => {
    history.replaceState(null, '', '/')
  })

  it('keeps the cursor on the event it was on, not the row', () => {
    const { container, setTimeline } = open(opening)

    // Stand on the middle event.
    fireEvent.click(row(container, 1))
    expect(selectedRow(container)?.textContent).toContain('tool.call.requested')

    // An event lands *above* it — earlier in time, later to arrive.
    setTimeline(
      timelineOf(
        [event(4, 150, 'run.started', { runId: 'r1' }), ...opening].toSorted((a, b) => a.ts - b.ts),
      ),
    )

    expect(rows(container)).toHaveLength(4)
    expect(selectedRow(container)?.textContent).toContain('tool.call.requested')
  })

  it('does not tear the screen down, so the lenses stay lit', () => {
    const { container, setTimeline } = open(opening)

    const toolLens = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('tools'),
    )
    expect(toolLens).toBeDefined()
    if (toolLens === undefined) return
    fireEvent.click(toolLens)
    expect(container.querySelectorAll('.ev-dimmed').length).toBeGreaterThan(0)

    setTimeline(timelineOf([...opening, event(5, 400, 'message.appended', { nodeId: 'n2' })]))

    // Still lit: a lens that forgot itself every time an event arrived would
    // be useless on a live conversation.
    expect(container.querySelectorAll('.ev-dimmed').length).toBeGreaterThan(0)
  })

  it('shows a new event without disturbing the one being read', () => {
    const { container, setTimeline } = open(opening)

    fireEvent.click(row(container, 0))
    const railBefore = container.querySelector('.rail')?.textContent

    setTimeline(timelineOf([...opening, event(6, 500, 'run.completed', { runId: 'r1' })]))

    expect(rows(container)).toHaveLength(4)
    expect(container.querySelector('.rail')?.textContent).toBe(railBefore)
  })
})
