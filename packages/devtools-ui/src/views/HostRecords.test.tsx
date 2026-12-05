/**
 * A host's records on the conversation screen: drawn under the tool call they
 * were made in, opened by a click, and kept out of the keyboard's walk.
 */

import type { TimelineEvent } from '@rrharvey/whorl-devtools'
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { event, timelineOf, TREE, ON_EVENTS } from '../fixtures.test-support.js'
import { StreamWorkspace } from './StreamWorkspace.jsx'

const events: readonly TimelineEvent[] = [
  event(1, 100, 'message.appended', { nodeId: 'n1', role: 'user' }),
  event(1, 110, 'run.started', { runId: 'r1' }),
  event(2, 200, 'tool.call.requested', { runId: 'r1', toolCallId: 'c1', name: 'forecast' }),
  event(3, 210, 'tool.call.started', { runId: 'r1', toolCallId: 'c1', name: 'forecast' }),
  event(4, 400, 'tool.call.completed', { runId: 'r1', toolCallId: 'c1', name: 'forecast' }),
  event(5, 500, 'message.appended', { nodeId: 'n2', role: 'assistant' }),
]

const summary = {
  id: 'summary_1',
  ts: 250,
  endedTs: 350,
  runId: 'r1',
  toolCallId: 'c1',
  kind: 'model',
  label: 'forecast-summary · small-model',
  outcome: 'completed',
  costUsd: 0.0021,
  facts: { provider: 'small-provider' },
  payload: { request: { city: 'Oslo' } },
}

// A record made outside any tool call, such as a check the host ran on the
// reply. It has a run and no call.
const replyCheck = {
  id: 'check_1',
  ts: 450,
  runId: 'r1',
  kind: 'model',
  label: 'reply-check · small-model',
  outcome: 'completed',
  costUsd: 0.0004,
}

let records: readonly object[] = [summary]

function answer(url: string): Response {
  if (url.includes('/host-records')) {
    return new Response(JSON.stringify({ hostRecords: records }), { status: 200 })
  }
  return new Response(JSON.stringify({ error: 'not-found' }), { status: 404 })
}

describe('host records on the conversation screen', () => {
  beforeEach(() => {
    records = [summary]
    history.replaceState(null, '', '/')
    vi.stubGlobal(
      'fetch',
      // The UI only ever asks with a path string.
      vi.fn(async (input: string) => answer(input)),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('draws a record under its tool call and opens it on a click', async () => {
    const { container } = render(() => (
      <StreamWorkspace
        scope={{ conversationId: 'c1' }}
        conversationId="c1"
        tree={TREE}
        timeline={timelineOf(events)}
        place={ON_EVENTS}
      />
    ))

    await waitFor(() => expect(container.querySelector('.ev-host')).not.toBeNull())
    const rows = [...container.querySelectorAll<HTMLElement>('.ev')]
    const at = rows.findIndex((row) => row.classList.contains('ev-host'))
    expect(rows[at - 1]?.textContent).toContain('tool.call.started')
    expect(rows[at]?.textContent).toContain('forecast-summary · small-model')

    const record = rows[at]
    if (record === undefined) throw new Error('no record row')
    fireEvent.click(record)
    const rail = container.querySelector('.rail')
    expect(rail?.textContent).toContain('host record · model')
    expect(rail?.textContent).toContain('small-provider')
    expect(rail?.textContent).toContain('forecast · c1')

    // The arrow keys walk events only, so the next step lands on the first event.
    fireEvent.keyDown(globalThis.window, { key: 'ArrowDown' })
    expect(container.querySelector('.ev-host.selected')).toBeNull()
    expect(container.querySelector('.ev.selected')?.textContent).toContain('message.appended')
  })

  it('draws a record with no tool call under the last event its run wrote before it', async () => {
    records = [replyCheck]
    const { container } = render(() => (
      <StreamWorkspace
        scope={{ conversationId: 'c1' }}
        conversationId="c1"
        tree={TREE}
        timeline={timelineOf(events)}
        place={ON_EVENTS}
      />
    ))

    await waitFor(() => expect(container.querySelector('.ev-host')).not.toBeNull())
    const rows = [...container.querySelectorAll<HTMLElement>('.ev')]
    const at = rows.findIndex((row) => row.classList.contains('ev-host'))
    expect(rows[at - 1]?.textContent).toContain('tool.call.completed')
    expect(rows[at]?.textContent).toContain('reply-check · small-model')

    const record = rows[at]
    if (record === undefined) throw new Error('no record row')
    fireEvent.click(record)
    const rail = container.querySelector('.rail')
    expect(rail?.textContent).toContain('host record · model')
    expect(rail?.textContent).not.toContain('made in')
  })
})
