/**
 * The screen watches the conversation, so the test that matters is what an
 * arriving event does to what is already on screen: it must fold in, and the
 * workspace holding the reader's place must go on living.
 *
 * The server is faked down to the wire here — `/stream` answers with a real
 * readable body the test pushes lines into — because the cue to look again is
 * the thing being tested, not something to stub past.
 */

import { render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  conversationReport,
  event,
  HEALTH_CLEAN,
  report,
  rollup,
  run,
  timelineOf,
  TREE,
  ON_EVENTS,
} from '../fixtures.test-support.js'
import { ConversationView } from './ConversationView.jsx'

const opening = [
  event(1, 100, 'message.appended', { nodeId: 'n1', role: 'user' }),
  event(2, 200, 'message.appended', { nodeId: 'n2', role: 'assistant' }),
]

/** What the server would answer right now. A test moves it on. */
let events = opening

/** What the run's report says it cost right now. A test moves it on. */
let spent: number | undefined

/** The timeline with run reports and the conversation added up from them. */
function withReports(reports: Parameters<typeof conversationReport>[0]) {
  return timelineOf(events, [run('r1', 1)], { modelCalls: 1 }, [], {
    reports,
    hostRecords: { state: 'read', records: 0 },
    report: conversationReport(reports, { hostRecords: { state: 'read', records: 0 } }),
  })
}

/** Writes a line into the open stream, as the server would. */
let push: ((frame: string) => void) | undefined

/** What `/stream` answers with, unless a test asks for something else. */
let streamStatus = 200

/** Set by a test to make the next ask for the timeline fail. */
let failNextEvents = false

const answer = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

function openStream(): Response {
  if (streamStatus !== 200) return new Response('{}', { status: streamStatus })
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      push = (frame) => controller.enqueue(encoder.encode(frame))
    },
  })
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

describe('ConversationView while watching', () => {
  beforeEach(() => {
    history.replaceState(null, '', '/')
    events = opening
    push = undefined
    streamStatus = 200
    failNextEvents = false
    spent = undefined
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string) => {
        if (input.includes('/stream')) return Promise.resolve(openStream())
        if (input.includes('/health')) return Promise.resolve(answer(HEALTH_CLEAN))
        if (input.includes('/events')) {
          if (failNextEvents) {
            failNextEvents = false
            return Promise.reject(new Error('the network dropped it'))
          }
          return Promise.resolve(
            answer(
              spent === undefined
                ? timelineOf(events, [run('r1', 1)])
                : withReports([report('r1', 100, 200, [], { cost: rollup({ amount: spent }) })]),
            ),
          )
        }
        return Promise.resolve(answer(TREE))
      }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('folds an arriving event in without tearing the screen down', async () => {
    const { container } = render(() => (
      <ConversationView scope={{ conversationId: 'c1' }} place={ON_EVENTS} />
    ))

    await vi.waitFor(() => {
      expect(container.querySelectorAll('.ev')).toHaveLength(2)
    })
    // The very DOM node the workspace rendered into. If the screen were rebuilt
    // rather than updated, this element would be replaced along with every
    // signal the reader had set.
    const workspace = container.querySelector('.convo-workspace')
    expect(workspace).not.toBeNull()

    await vi.waitFor(() => {
      expect(push).toBeDefined()
    })
    events = [...events, event(3, 300, 'run.completed', { runId: 'r1' })]
    push?.('event: changed\ndata: {}\n\n')

    await vi.waitFor(() => {
      expect(container.querySelectorAll('.ev')).toHaveLength(3)
    })
    expect(container.querySelector('.convo-workspace')).toBe(workspace)
  })

  it('looks again by itself when a look fails, rather than waiting to be told twice', async () => {
    const { container } = render(() => (
      <ConversationView scope={{ conversationId: 'c1' }} place={ON_EVENTS} />
    ))

    await vi.waitFor(() => {
      expect(container.querySelectorAll('.ev')).toHaveLength(2)
    })
    await vi.waitFor(() => {
      expect(push).toBeDefined()
    })

    // The last thing this conversation will ever do, and the one look it
    // prompts fails. Nothing will be pushed again, so the screen is only
    // right if it tries once more on its own.
    events = [...events, event(3, 300, 'run.completed', { runId: 'r1' })]
    failNextEvents = true
    push?.('event: changed\ndata: {}\n\n')

    await vi.advanceTimersByTimeAsync(1500)
    await vi.waitFor(() => {
      expect(container.querySelectorAll('.ev')).toHaveLength(3)
    })
  })

  it('asks on a timer instead when the server will not hold a connection open', async () => {
    streamStatus = 404
    const { container } = render(() => (
      <ConversationView scope={{ conversationId: 'c1' }} place={ON_EVENTS} />
    ))

    await vi.waitFor(() => {
      expect(container.querySelectorAll('.ev')).toHaveLength(2)
    })

    events = [...events, event(3, 300, 'run.completed', { runId: 'r1' })]
    await vi.advanceTimersByTimeAsync(1200)

    await vi.waitFor(() => {
      expect(container.querySelectorAll('.ev')).toHaveLength(3)
    })
  })

  it('takes a changed report on a live look, even when no event is new', async () => {
    spent = 0.5
    const { container } = render(() => (
      <ConversationView scope={{ conversationId: 'c1' }} place={undefined} />
    ))
    await vi.waitFor(() => {
      expect(container.querySelector('.ol-conversation')?.textContent).toContain('$0.5000')
    })
    await vi.waitFor(() => {
      expect(push).toBeDefined()
    })

    // A host record finished and the run's cost moved, with no new event.
    spent = 0.75
    push?.('event: changed\ndata: {}\n\n')
    await vi.waitFor(() => {
      expect(container.querySelector('.ol-conversation')?.textContent).toContain('$0.7500')
    })
  })

  it('stops asking once the screen is gone', async () => {
    const { unmount } = render(() => (
      <ConversationView scope={{ conversationId: 'c1' }} place={ON_EVENTS} />
    ))
    await vi.waitFor(() => {
      expect(push).toBeDefined()
    })

    unmount()
    const asked = vi.mocked(fetch).mock.calls.length
    // A change nobody is watching for any more. Neither this nor the reconnect
    // the loop would otherwise try should cost another request.
    push?.('event: changed\ndata: {}\n\n')
    await vi.advanceTimersByTimeAsync(5000)
    expect(vi.mocked(fetch).mock.calls.length).toBe(asked)
  })
})
