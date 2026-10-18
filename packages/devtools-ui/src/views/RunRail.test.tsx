/**
 * The run tab steps back from the row to the whole run it belongs to.
 *
 * The thing worth testing is not what it draws but how often it asks. The rail
 * is rebuilt every time the cursor moves, so a fetch living in the wrong place
 * would fire on every arrow key. It has to ask once for a run and then keep
 * quiet while the reader walks through it.
 */

import type { TimelineEvent } from '@rrharvey/whorl-devtools'
import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { event, HEALTH_CLEAN, run, timelineOf, TREE } from '../fixtures.test-support.js'
import { StreamWorkspace } from './StreamWorkspace.jsx'

const VERIFY = {
  runId: 'r1',
  status: 'clean',
  steps: [
    { stepIndex: 0, status: 'match', bytes: 120, how: 'rebuilt' },
    { stepIndex: 1, status: 'match', bytes: 130, how: 'rebuilt' },
  ],
}

const COST = {
  totals: {
    cost: { currency: 'USD', amount: 0.0042, priceSheetVersions: ['v1'] },
    unpriced: 0,
  },
}

/** Answers whichever endpoint the screen asked for, so one stub covers them all. */
function answer(url: string): Response {
  const body = url.includes('/health')
    ? HEALTH_CLEAN
    : url.includes('/verify')
      ? VERIFY
      : url.includes('/cost')
        ? COST
        : { scores: [] }
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** The URL a `fetch` call was given, whichever of the three shapes it took. */
const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

/** How many times one of the run endpoints was asked, by kind. */
const asked = (kind: string): number =>
  vi.mocked(fetch).mock.calls.filter(([input]) => urlOf(input).includes(kind)).length

// Two runs, so "once per run" can be told apart from "once ever".
const events: readonly TimelineEvent[] = [
  event(1, 100, 'run.started', { runId: 'r1' }),
  event(2, 200, 'step.started', { runId: 'r1', stepIndex: 0 }),
  event(3, 300, 'model.response.completed', { runId: 'r1', stepIndex: 1 }),
  event(4, 400, 'run.completed', { runId: 'r1' }),
  event(5, 500, 'run.started', { runId: 'r2' }),
  event(6, 600, 'run.completed', { runId: 'r2' }),
]

const rows = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('.ev'),
]

function row(container: HTMLElement, index: number): HTMLElement {
  const found = rows(container)[index]
  if (found === undefined) throw new Error(`no row ${index}`)
  return found
}

const rail = (container: HTMLElement): string => container.querySelector('.rail')?.textContent ?? ''

/** Lets the resource's promise land before the assertion reads the rail. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function open() {
  const [timeline] = createSignal(timelineOf(events, [run('r1', 1), run('r2', 2)]))
  const { container } = render(() => (
    <StreamWorkspace
      scope={{ conversationId: 'c1' }}
      conversationId="c1"
      tree={TREE}
      timeline={timeline()}
      place={undefined}
    />
  ))
  return { container }
}

describe('the run tab', () => {
  beforeEach(() => {
    history.replaceState(null, '', '/')
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => Promise.resolve(answer(urlOf(input)))),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('asks nothing until the tab is opened', () => {
    const { container } = open()
    // A run's opening row lands on the `open` tab, not this one.
    fireEvent.click(row(container, 0))
    expect(asked('/verify')).toBe(0)
  })

  it('shows the run rollups, which come with the timeline and cost no request', () => {
    const { container } = open()
    // `run.completed` opens on the run tab.
    fireEvent.click(row(container, 3))
    expect(rail(container)).toContain('run 1')
    expect(rail(container)).toContain('succeeded')
  })

  it('reports the money, which is the one thing the metrics tab cannot say', async () => {
    const { container } = open()
    fireEvent.click(row(container, 3))
    await settle()
    expect(rail(container)).toContain('0.0042 USD')
  })

  it('asks once for a run, however many of its rows are walked', async () => {
    const { container } = open()
    fireEvent.click(row(container, 3))
    await settle()
    expect(asked('/verify')).toBe(1)

    // Walk back up through the same run with the tab pinned by hand. Every one
    // of these rows belongs to run 1, so none of them is a new question.
    const pin = container.querySelector<HTMLElement>('.view-auto')
    if (pin === null) throw new Error('no pin')
    fireEvent.click(pin)
    fireEvent.click(row(container, 2))
    fireEvent.click(row(container, 1))
    fireEvent.click(row(container, 0))
    await settle()

    expect(asked('/verify')).toBe(1)
    expect(asked('/cost')).toBe(1)
    expect(asked('/score')).toBe(1)
  })

  it('asks again when the walk crosses into another run', async () => {
    const { container } = open()
    fireEvent.click(row(container, 3))
    await settle()
    expect(asked('/verify')).toBe(1)

    fireEvent.click(row(container, 5))
    await settle()
    expect(asked('/verify')).toBe(2)
  })

  it('marks the step the selected event belongs to, and no other', async () => {
    const { container } = open()
    fireEvent.click(row(container, 2))
    const pin = container.querySelector<HTMLElement>('.view-auto')
    if (pin === null) throw new Error('no pin')
    // That row opens on `metrics`; the tab has to be asked for by hand.
    const tab = [...container.querySelectorAll<HTMLElement>('.view-tab')].find(
      (button) => button.textContent === 'run',
    )
    if (tab === undefined) throw new Error('no run tab')
    fireEvent.click(tab)
    await settle()

    const here = [...container.querySelectorAll('.fact-here')]
    expect(here).toHaveLength(1)
    expect(here[0]?.textContent).toContain('step 1')
  })

  it('marks nothing when the event the reader is on carries no step', async () => {
    const { container } = open()
    // `run.completed` belongs to the run but to no step of it.
    fireEvent.click(row(container, 3))
    await settle()

    expect(rail(container)).toContain('clean')
    expect(container.querySelectorAll('.fact-here')).toHaveLength(0)
  })
})
