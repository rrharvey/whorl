/**
 * The warnings a conversation carries that its own event stream cannot show.
 *
 * Two things are worth pinning down. It has to stay silent when there is
 * nothing wrong, because a strip that is always there is a strip nobody reads.
 * And it has to ask once for the conversation — the screen it sits on is
 * deliberately not rebuilt when events arrive, so a look that refired on every
 * arriving event would be a request per event for the life of a run.
 */

import type { TimelineEvent } from '../../../dist/advanced.js'
import { render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { event, run, timelineOf, TREE } from '../fixtures.test-support.js'
import { StreamWorkspace } from '../views/StreamWorkspace.jsx'

const CLEAN = {
  readerLag: [{ reader: 'metrics', stream: {}, checkpointSeq: 9, tailSeq: 9, lag: 0 }],
  notStarted: [],
  stalledRuns: [],
  expiredSuspensions: [],
}

const WAITING = {
  ...CLEAN,
  expiredSuspensions: [
    {
      runId: 'r1',
      toolCallId: 'tc1',
      name: 'search',
      waitedMs: 90_000,
      timeoutMs: 30_000,
      stepIndex: 2,
    },
  ],
}

const STALLED = {
  ...CLEAN,
  stalledRuns: [
    {
      stream: { scope: 'run', tenantId: 't1', conversationId: 'c1', runId: 'r1' },
      lastType: 'model.request.started',
      ageMs: 240_000,
    },
  ],
}

const LAGGING = {
  ...CLEAN,
  readerLag: [{ reader: 'metrics', stream: {}, checkpointSeq: 4, tailSeq: 30, lag: 26 }],
}

const NOT_STARTED = { ...CLEAN, notStarted: ['word-count'] }

/** What a server from before `notStarted` existed sends. */
const OLD_SERVER = { readerLag: [], stalledRuns: [], expiredSuspensions: [] }

/** The URL a `fetch` call was given, whichever of the three shapes it took. */
const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

/** How many times health was asked, whatever else the screen fetched. */
const asked = (): number =>
  vi.mocked(fetch).mock.calls.filter(([input]) => urlOf(input).includes('/health')).length

/** Lets the resource's promise land before the assertion reads the header. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const events: readonly TimelineEvent[] = [
  event(1, 100, 'run.started', { runId: 'r1' }),
  event(2, 200, 'run.completed', { runId: 'r1' }),
]

/** A run that has asked the model and heard nothing back yet. */
const unanswered: readonly TimelineEvent[] = [
  event(1, 100, 'run.started', { runId: 'r1' }),
  event(2, 200, 'model.request.started', { runId: 'r1' }),
]

function open(report: unknown, first: readonly TimelineEvent[] = events) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(report), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    ),
  )
  const [timeline, setTimeline] = createSignal(timelineOf(first, [run('r1', 3)]))
  const { container } = render(() => (
    <StreamWorkspace
      scope={{ conversationId: 'c1' }}
      conversationId="c1"
      tree={TREE}
      timeline={timeline()}
      place={undefined}
    />
  ))
  return { container, setTimeline }
}

const strip = (container: HTMLElement): string =>
  container.querySelector('.health-strip')?.textContent ?? ''

describe('the health strip', () => {
  beforeEach(() => history.replaceState(null, '', '/'))
  afterEach(() => vi.unstubAllGlobals())

  it('says nothing at all when nothing is wrong', async () => {
    const { container } = open(CLEAN)
    await settle()

    expect(container.querySelector('.health-strip')).toBeNull()
  })

  it('names the tool a run is still waiting on, and what it blew past', async () => {
    const { container } = open(WAITING)
    await settle()

    // The run reads as "run 3" — its sequence in this conversation, the same
    // name the rest of the screen gives it, not the raw id.
    expect(strip(container)).toContain('run 3')
    expect(strip(container)).toContain('search')
    expect(strip(container)).toContain('1 m 30 s')
    expect(strip(container)).toContain('30.0 s')
  })

  it('names where a stalled run stopped', async () => {
    const { container } = open(STALLED, unanswered)
    await settle()

    expect(strip(container)).toContain('model.request.started')
    expect(strip(container)).toContain('run 3')
  })

  it('drops the stalled warning once the run moves again, without asking again', async () => {
    const { container, setTimeline } = open(STALLED, unanswered)
    await settle()
    expect(strip(container)).toContain('stalled')

    setTimeline(
      timelineOf(
        [...unanswered, event(3, 300, 'model.response.completed', { runId: 'r1' })],
        [run('r1', 3)],
      ),
    )
    await settle()

    expect(container.querySelector('.health-strip')).toBeNull()
    expect(asked()).toBe(1)
  })

  it('warns that a projection is behind, which is why a number may read low', async () => {
    const { container } = open(LAGGING)
    await settle()

    expect(strip(container)).toContain('metrics')
    expect(strip(container)).toContain('26 records')
  })

  it('names a projection that never started, and does not call it behind', async () => {
    const { container } = open(NOT_STARTED)
    await settle()

    expect(strip(container)).toContain('not started')
    expect(strip(container)).toContain('word-count')
    expect(strip(container)).not.toContain('behind')
  })

  it('stays silent for a server that sends no not-started list', async () => {
    const { container } = open(OLD_SERVER)
    await settle()

    expect(container.querySelector('.health-strip')).toBeNull()
  })

  it('asks once for the conversation, and not again when events arrive', async () => {
    const { container, setTimeline } = open(WAITING)
    await settle()
    expect(asked()).toBe(1)

    // What the live watch does: a bigger timeline handed to a screen that is
    // deliberately never rebuilt, so the cursor and the pin survive it.
    setTimeline(
      timelineOf([...events, event(3, 300, 'run.started', { runId: 'r2' })], [run('r1', 3)]),
    )
    await settle()

    expect(asked()).toBe(1)
    expect(strip(container)).toContain('run 3')
  })
})
