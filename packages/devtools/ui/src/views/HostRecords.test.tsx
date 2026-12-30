/**
 * A host's records on the conversation screen: read out of the run reports the
 * timeline carries, drawn under the tool call they were made in, opened by a
 * click, kept out of the keyboard's walk, and counted in the run's cost.
 */

import type { ConversationTimeline, TimelineEvent } from '../../../dist/advanced.js'
import { fireEvent, render, waitFor } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  event,
  HEALTH_CLEAN,
  ON_EVENTS,
  recordNode,
  report,
  rollup,
  run,
  timelineOf,
  toolNode,
  TREE,
} from '../fixtures.test-support.js'
import type { HostCost } from '../trace.js'
import { HostRecordDetail } from './HostRecordDetail.jsx'
import { StreamWorkspace } from './StreamWorkspace.jsx'

const events: readonly TimelineEvent[] = [
  event(1, 100, 'message.appended', { nodeId: 'n1', role: 'user' }),
  event(1, 110, 'run.started', { runId: 'r1' }),
  event(2, 200, 'tool.call.requested', { runId: 'r1', toolCallId: 'c1', name: 'forecast' }),
  event(3, 210, 'tool.call.started', { runId: 'r1', toolCallId: 'c1', name: 'forecast' }),
  event(4, 400, 'tool.call.completed', { runId: 'r1', toolCallId: 'c1', name: 'forecast' }),
  event(5, 500, 'message.appended', { nodeId: 'n2', role: 'assistant', causedByRunId: 'r1' }),
]

const summary = recordNode(
  {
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
  },
  { basis: 'stated', currency: 'USD', amount: 0.0021 },
)

// A record made outside any tool call, such as a check the host ran on the
// reply. It has a run and no call.
const replyCheck = recordNode(
  {
    id: 'check_1',
    ts: 450,
    runId: 'r1',
    kind: 'model',
    label: 'reply-check · small-model',
    outcome: 'completed',
    costUsd: 0.0004,
  },
  { basis: 'stated', currency: 'USD', amount: 0.0004 },
)

/** A timeline whose one run made the forecast call, with these records in its report. */
function timeline(
  under: 'call' | 'loose',
  hostRecords: ConversationTimeline['hostRecords'] = { state: 'read', records: 1 },
): ConversationTimeline {
  const tool = toolNode('c1', 'forecast', 210, 400, {
    children: under === 'call' ? [summary] : [],
    outsideMs: under === 'call' ? 100 : 0,
    ownMs: under === 'call' ? 90 : 190,
    cost: rollup({
      amount: 0.0021,
      parts: { modelCalls: 0, hostRecords: 0, hostStated: 0.0021, subRuns: 0 },
    }),
  })
  const amount = under === 'call' ? 0.0021 : 0.0004
  return timelineOf(events, [run('r1', 1)], {}, [], {
    reports: [
      report('r1', 110, 500, [[tool]], {
        loose: under === 'loose' ? [replyCheck] : [],
        cost: rollup({
          amount,
          parts: { modelCalls: 0, hostRecords: 0, hostStated: amount, subRuns: 0 },
          hostRecords: { priced: 0, stated: 1, unpriced: 0, uncosted: 0 },
        }),
      }),
    ],
    hostRecords,
  })
}

function answer(url: string): Response {
  if (url.includes('/health')) return new Response(JSON.stringify(HEALTH_CLEAN), { status: 200 })
  return new Response(JSON.stringify({ error: 'not-found' }), { status: 404 })
}

describe('host records on the conversation screen', () => {
  beforeEach(() => {
    history.replaceState(null, '', '/')
    vi.stubGlobal(
      'fetch',
      // The UI only ever asks with a path string.
      // oxlint-disable-next-line typescript/require-await -- fetch returns a promise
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
        timeline={timeline('call')}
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
    expect(rail?.textContent).toContain('outside call')
    expect(rail?.textContent).toContain('small-provider')
    expect(rail?.textContent).toContain('forecast · c1')

    // The arrow keys walk events only, so the next step lands on the first event.
    fireEvent.keyDown(globalThis.window, { key: 'ArrowDown' })
    expect(container.querySelector('.ev-host.selected')).toBeNull()
    expect(container.querySelector('.ev.selected')?.textContent).toContain('message.appended')
  })

  it('rounds the amount the code gave, and shows it once', () => {
    // Multiplying a price by a count often leaves digits like these.
    if (summary.kind !== 'host-record') throw new Error('not a record')
    const record = { ...summary.record, costUsd: 0.00008883000000000002 }
    const shown = (cost: HostCost | undefined) =>
      render(() => <HostRecordDetail record={record} cost={cost} runs={[]} events={[]} />).container
        .textContent
    const stated = shown({ basis: 'stated', currency: 'USD', amount: record.costUsd })
    expect(stated.split('0.000089 USD')).toHaveLength(2)
    // With no worked-out cost to show, the given amount still does, rounded the same way.
    const alone = shown(undefined)
    expect(alone).toContain('cost your code gave')
    expect(alone).not.toContain('costUsd')
    expect(alone).toContain('0.000089 USD')
    expect(alone).not.toContain('0.0000888')
  })

  it('shows a model call the code recorded: what it asked, what came back and each retry', () => {
    if (summary.kind !== 'host-record') throw new Error('not a record')
    const record = {
      ...summary.record,
      modelCall: {
        request: {
          system: 'Answer in  one line.\n',
          messages: [
            { role: 'user', parts: [{ kind: 'text', text: 'Will it rain in Oslo?' }] },
            {
              role: 'assistant',
              parts: [
                {
                  kind: 'tool-call',
                  toolCallId: 'x1',
                  name: 'radar',
                  arguments: '{"city": "Oslo"}',
                },
              ],
            },
            {
              role: 'tool',
              parts: [
                { kind: 'tool-result', toolCallId: 'x1', content: 'no radar', isError: true },
                { kind: 'other', type: 'image' },
              ],
            },
          ],
          tools: ['radar', 'tides'],
          modelSettings: { maxOutputTokens: 200, stopSequences: ['END'] },
        },
        response: { parts: [{ kind: 'text', text: 'Dry all day.' }], stopReason: 'max-tokens' },
        attempts: [{ ts: 260, status: 529, code: 'overloaded', message: 'busy', delayMs: 500 }],
        failure: { code: 'bad-request', status: 400, message: 'refused' },
      },
    } as const
    const { container } = render(() => (
      <HostRecordDetail record={record} cost={undefined} runs={[]} events={[]} />
    ))
    const section = (title: string): HTMLElement => {
      const found = [...container.querySelectorAll<HTMLElement>('.insp-sec')].find(
        (each) => each.querySelector('.insp-sec-title')?.textContent === title,
      )
      if (found === undefined) throw new Error(`no ${title} section`)
      return found
    }

    const request = section('Request')
    // Whorl did not send this request, and the section says so.
    expect(request.textContent).toContain('Your code wrote this request down')
    const messages = [...request.querySelectorAll('.ctx-msg')]
    expect(messages.map((each) => each.querySelector('.ctx-role')?.textContent)).toStrictEqual([
      'system',
      'user',
      'assistant',
      'tool',
    ])
    // Every text is the record's own, spaces and line breaks included.
    expect(messages[0]?.querySelector('.exact')?.textContent).toBe('Answer in  one line.\n')
    expect(messages[2]?.textContent).toContain('tool call · radar · x1')
    expect(messages[2]?.querySelector('.exact')?.textContent).toBe('{"city": "Oslo"}')
    expect(messages[3]?.textContent).toContain('tool result · x1 · error')
    expect(messages[3]?.textContent).toContain('A image part')
    expect(request.textContent).toContain('radar, tides')
    expect(request.textContent).toContain('200')
    expect(request.textContent).toContain('["END"]')

    const response = section('Response')
    expect(response.textContent).toContain('max-tokens · it ran out of room')
    expect(response.querySelector('.exact')?.textContent).toBe('Dry all day.')

    expect(section('Retries').textContent).toContain(
      'status 529 · overloaded · waited 500 ms · busy',
    )
    expect(section('Failure').textContent).toContain('status 400 · bad-request · refused')
  })

  it('shows the input, the output and the payload each under its own title', () => {
    if (summary.kind !== 'host-record') throw new Error('not a record')
    const record = { ...summary.record, input: { query: 'oslo rain' }, output: { hits: 3 } }
    const { container } = render(() => (
      <HostRecordDetail record={record} cost={undefined} runs={[]} events={[]} />
    ))
    const sections = [...container.querySelectorAll('.insp-sec')].map((each) => [
      each.querySelector('.insp-sec-title')?.textContent,
      each.textContent,
    ])
    expect(sections.map(([title]) => title)).toStrictEqual(['Input', 'Output', 'Payload'])
    expect(sections[0]?.[1]).toContain('oslo rain')
    expect(sections[1]?.[1]).toContain('hits')
    expect(sections[2]?.[1]).toContain('Oslo')
  })

  it('shows only what a model call kept when its writer kept no bodies', () => {
    if (summary.kind !== 'host-record') throw new Error('not a record')
    const record = {
      ...summary.record,
      modelCall: { response: { stopReason: 'end' }, attempts: [{ ts: 260 }] },
    } as const
    const { container } = render(() => (
      <HostRecordDetail record={record} cost={undefined} runs={[]} events={[]} />
    ))
    const titles = [...container.querySelectorAll('.insp-sec-title')].map(
      (each) => each.textContent,
    )
    expect(titles).toStrictEqual(['Response', 'Retries', 'Payload'])
    expect(container.querySelector('.ctx-msg')).toBeNull()
    expect(container.textContent).toContain('end · it finished')
  })

  it('reads the records from the reports, and asks the server nothing more for them', async () => {
    const { container } = render(() => (
      <StreamWorkspace
        scope={{ conversationId: 'c1' }}
        conversationId="c1"
        tree={TREE}
        timeline={timeline('call')}
        place={ON_EVENTS}
      />
    ))
    await waitFor(() => expect(container.querySelector('.ev-host')).not.toBeNull())
    const asked = vi
      .mocked(fetch)
      .mock.calls.map(([input]) => (typeof input === 'string' ? input : ''))
    expect(asked.some((url) => url.includes('/host-records'))).toBe(false)
  })

  it('draws a record with no tool call under the last event its run wrote before it', async () => {
    const { container } = render(() => (
      <StreamWorkspace
        scope={{ conversationId: 'c1' }}
        conversationId="c1"
        tree={TREE}
        timeline={timeline('loose')}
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
    expect(rail?.textContent).toContain('outside call')
    expect(rail?.textContent).not.toContain('made in')
  })

  it("counts a record's cost in the run's total, and nests it under its call in the outline", () => {
    const { container } = render(() => (
      <StreamWorkspace
        scope={{ conversationId: 'c1' }}
        conversationId="c1"
        tree={TREE}
        timeline={timeline('call')}
        place={undefined}
      />
    ))
    const line = container.querySelector<HTMLElement>('.chat-run-head')
    if (line === null) throw new Error('no run line')
    fireEvent.click(line)
    expect(container.querySelector('.ol-run')?.textContent).toContain('$0.0021')
    const tool = container.querySelector<HTMLElement>('[data-row="tool:c1"]')
    if (tool === null) throw new Error('no tool row')
    fireEvent.click(tool)
    const rows = [
      ...container.querySelectorAll<HTMLElement>('.outline .ol-tool, .outline .ol-record'),
    ]
    expect(
      rows.map(
        (row) =>
          `${row.classList[1] ?? ''}:${row.closest('.ol-node')?.getAttribute('data-depth') ?? ''}`,
      ),
    ).toStrictEqual(['ol-tool:1', 'ol-record:2'])
    expect(rows[1]?.textContent).toContain('$0.0021')
  })

  it("shows a tool call's outside time, own time and cost in its details", () => {
    const { container } = render(() => (
      <StreamWorkspace
        scope={{ conversationId: 'c1' }}
        conversationId="c1"
        tree={TREE}
        timeline={timeline('call')}
        place={undefined}
      />
    ))
    const line = container.querySelector<HTMLElement>('.chat-run-head')
    if (line === null) throw new Error('no run line')
    fireEvent.click(line)
    for (const id of ['tool:c1', 'tool:c1/details']) {
      const row = container.querySelector<HTMLElement>(`[data-row="${id}"]`)
      if (row === null) throw new Error(`no row ${id}`)
      fireEvent.click(row)
    }
    // The details carry the tool's name and come before the outside call, so
    // nobody reads them as the outside call's.
    const under = [...container.querySelectorAll<HTMLElement>('[data-row]')].map(
      (each) => each.dataset['row'],
    )
    expect(under.indexOf('tool:c1/details')).toBe(under.indexOf('tool:c1') + 1)
    expect(under.indexOf('record:summary_1')).toBeGreaterThan(under.indexOf('tool:c1/details'))
    expect(container.querySelector('[data-row="tool:c1/details"]')?.textContent).toContain(
      'forecast details',
    )
    const outline = container.querySelector('.outline')?.textContent ?? ''
    expect(outline).toContain('in outside calls100 ms')
    expect(outline).toContain('in the tool itself90 ms')
    expect(outline).toContain('cost0.0021 USD')
  })

  it('says so in the header when the host records could not be read', () => {
    const { container } = render(() => (
      <StreamWorkspace
        scope={{ conversationId: 'c1' }}
        conversationId="c1"
        tree={TREE}
        timeline={timeline('call', { state: 'failed', message: 'records table is gone' })}
        place={undefined}
      />
    ))
    const header = container.querySelector('.page-header')?.textContent ?? ''
    expect(header).toContain('outside calls unread')
  })
})
