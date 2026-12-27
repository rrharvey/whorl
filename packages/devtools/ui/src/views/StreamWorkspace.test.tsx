/**
 * The one thing the whole live view rests on: an event arriving must not take
 * the screen away from the reader. Everything the reader has set — where the
 * cursor stands, which filters are on, what the side panel has open — lives inside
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

function button(container: HTMLElement, words: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((each) =>
    each.textContent?.includes(words),
  )
  if (found === undefined) throw new Error(`no button says ${words}`)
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

  it('does not tear the screen down, so a filter stays on', () => {
    const { container, setTimeline } = open(opening)

    fireEvent.click(button(container, 'tools'))
    expect(rows(container).map((each) => each.textContent)).toEqual([
      expect.stringContaining('tool.call.requested'),
    ])

    setTimeline(timelineOf([...opening, event(5, 400, 'message.appended', { nodeId: 'n2' })]))

    // A filter that forgot itself every time an event arrived would be useless
    // on a live conversation.
    expect(rows(container)).toHaveLength(1)
    fireEvent.click(button(container, 'everything'))
    expect(rows(container)).toHaveLength(4)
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

describe('the event stream', () => {
  const turn: readonly TimelineEvent[] = [
    event(1, 100, 'message.appended', { nodeId: 'n1', role: 'user' }),
    event(1, 200, 'run.started', { runId: 'r1' }),
    event(2, 204, 'step.started', { runId: 'r1', stepIndex: 0 }),
    event(3, 209, 'tool.call.requested', {
      runId: 'r1',
      stepIndex: 0,
      toolCallId: 't1',
      name: 'send_note',
      payload: { name: 'send_note', arguments: { kind: 'inline', data: '{"to":"Sam"}' } },
    }),
    event(4, 210, 'run.paused', {
      runId: 'r1',
      stepIndex: 0,
      toolCallId: 't1',
      payload: { waitingFor: 'approval' },
    }),
    event(5, 4010, 'tool.call.authorized', {
      runId: 'r1',
      stepIndex: 0,
      toolCallId: 't1',
      payload: { decidedBy: 'human' },
    }),
    event(6, 4020, 'run.completed', { runId: 'r1', payload: { stepCount: 1 } }),
  ]

  beforeEach(() => {
    history.replaceState(null, '', '/')
  })

  it('says what each event did, under its run and step, with the wait in between', () => {
    const { container } = open(turn)
    expect(container.querySelector('.ev-run')?.textContent).toContain('6 events')
    expect(container.querySelectorAll('.ev-step')).toHaveLength(1)
    expect(container.querySelector('.ev-quiet')?.textContent).toBe('3.8 s until someone answered')
    const said = rows(container).map((each) => each.textContent)
    expect(said[0]).toBe('message.appendeduser: said by user')
    expect(said[3]).toBe('9tool.call.requestedsend_note · to: Sam')
    expect(said[4]).toBe('10run.pausedwaiting for approval of send_note')
    expect(said[5]).toBe('3,810tool.call.authorizeda person approved send_note')
  })

  it('says a run is waiting while its last event is a pause', () => {
    const { container, setTimeline } = open(turn.slice(0, 5))
    expect(container.querySelector('.ev-run')?.textContent).toContain('waiting · 4 events')
    setTimeline(timelineOf(turn))
    expect(container.querySelector('.ev-run')?.textContent).not.toContain('waiting')
  })

  it('shuts a run to its heading, and gives up the panel of an event inside it', () => {
    const { container } = open(turn)
    fireEvent.click(row(container, 5))
    expect(container.querySelector('.event-panel')).not.toBeNull()

    fireEvent.click(button(container, '▾'))
    expect(rows(container)).toHaveLength(1)
    expect(container.querySelector('.event-panel')).toBeNull()

    fireEvent.click(button(container, '▸'))
    expect(rows(container)).toHaveLength(turn.length)
  })

  it('walks only the rows on show', () => {
    const { container } = open(turn)
    fireEvent.click(button(container, 'tools'))
    expect(container.querySelector('.ev-quiet')).not.toBeNull()
    fireEvent.click(row(container, 0))
    fireEvent.keyDown(globalThis.window, { key: 'ArrowDown' })
    expect(selectedRow(container)?.textContent).toContain('tool.call.authorized')
  })

  it('shows one event as a sentence and its record once, with each field explained on hover', () => {
    const { container } = open(turn)
    fireEvent.click(row(container, 5))
    const panel = container.querySelector('.event-panel')
    expect(panel?.textContent).toContain('The tool call was allowed to run.')
    expect(panel?.textContent).toContain('run 1, step 0 · 00:00:04.010 UTC')
    // The first step is number 0, and it still leads to its model call.
    expect(panel?.querySelector('.event-links')?.textContent).toBe(
      'open the tool callopen the model callopen run 1',
    )
    const field = [...(panel?.querySelectorAll('.json-key') ?? [])].find(
      (each) => each.textContent === '"decidedBy"',
    )
    expect(field?.getAttribute('title')).toContain('Whether a person')
    expect(panel?.textContent?.split('decidedBy')).toHaveLength(2)
    // What every event carries stays shut until asked for.
    expect(panel?.querySelector('details')?.open).toBe(false)
    expect(panel?.querySelector('details')?.textContent).toContain('trace-1')
  })
})
