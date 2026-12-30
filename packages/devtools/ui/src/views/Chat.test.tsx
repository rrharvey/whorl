/**
 * The conversation screen opens on the chat, and every deeper level is reached
 * from the thing it describes.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '../../../dist/advanced.js'
import { fireEvent, render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  event,
  HEALTH_CLEAN,
  modelNode,
  node,
  report,
  timelineOf,
} from '../fixtures.test-support.js'
import { StreamWorkspace } from './StreamWorkspace.jsx'

const REPLY = '## Forecast\n\nClear until **two**.\n\n- gloves\n- lamp\n\n<script>alert(1)</script>'

const tree: ConversationTreeView = {
  head: 'n4',
  deleted: false,
  archived: false,
  branches: [],
  nodes: [
    { ...node('n1', 'user'), skills: [{ name: 'storm-safety', version: '1' }] },
    {
      ...node('n2', 'assistant', 'n1'),
      parts: [],
      toolCalls: [
        {
          toolCallId: 't1',
          name: 'forecast',
          arguments: {
            kind: 'inline',
            mediaType: 'application/json',
            bytes: 22,
            hash: 'sha256:00',
            tags: [],
            text: '{"place":"Cedar Ridge"}',
          },
        },
      ],
    },
    {
      ...node('n3', 'tool', 'n2'),
      toolCallId: 't1',
      parts: [
        {
          kind: 'inline',
          mediaType: 'application/json',
          bytes: 14,
          hash: 'sha256:00',
          tags: [],
          text: '{"sky":"clear"}',
        },
      ],
    },
    {
      ...node('n4', 'assistant', 'n3'),
      parts: [
        {
          kind: 'inline',
          mediaType: 'text/plain',
          bytes: REPLY.length,
          hash: 'sha256:00',
          tags: [],
          text: REPLY,
        },
      ],
    },
  ],
}

const events: readonly TimelineEvent[] = [
  event(1, 100, 'message.appended', { nodeId: 'n1', role: 'user' }),
  event(1, 110, 'run.started', { runId: 'r1' }),
  event(2, 120, 'model.response.completed', { runId: 'r1', stepIndex: 0 }),
  event(2, 130, 'message.appended', { nodeId: 'n2', role: 'assistant' }),
  event(3, 140, 'tool.call.requested', {
    runId: 'r1',
    stepIndex: 0,
    toolCallId: 't1',
    name: 'forecast',
  }),
  event(4, 150, 'tool.call.completed', { runId: 'r1', stepIndex: 0, toolCallId: 't1' }),
  event(3, 160, 'message.appended', { nodeId: 'n3', role: 'tool' }),
  event(5, 170, 'model.response.completed', { runId: 'r1', stepIndex: 1 }),
  event(4, 180, 'message.appended', { nodeId: 'n4', role: 'assistant' }),
  event(6, 190, 'run.completed', { runId: 'r1' }),
]

// The same turn, with a guardrail that replaced the reply. The server gives a
// reply the step of the run event that caused it.
const checkedEvents: readonly TimelineEvent[] = [
  ...events.slice(0, 7),
  {
    ...event(6, 175, 'guardrail.evaluated', { runId: 'r1', stepIndex: 1, stepId: 'step_1' }),
    payload: {
      guardrailId: 'no-links',
      guardrailVersion: '2',
      verdict: 'replace',
      reasons: ['link'],
      durationMs: 35,
      headNodeId: 'n3',
      withheld: { kind: 'inline', data: 'See example.com.', tags: ['internal'] },
    },
  },
  event(4, 180, 'message.appended', {
    nodeId: 'n4',
    role: 'assistant',
    causedByRunId: 'r1',
    stepIndex: 1,
  }),
  event(7, 190, 'run.completed', { runId: 'r1' }),
]

function open(shown: readonly TimelineEvent[] = events, more: Partial<ConversationTimeline> = {}) {
  const { container } = render(() => (
    <StreamWorkspace
      scope={{ conversationId: 'c1' }}
      conversationId="c1"
      tree={tree}
      timeline={{ ...timelineOf(shown), ...more }}
      place={undefined}
    />
  ))
  return container
}

/** A check as a run's report holds it. */
const checkNode = (guardrailId: string, verdict: 'replace' | 'allow', at: number) => ({
  kind: 'guardrail' as const,
  span: { startTs: at, endTs: at + 1, tookMs: 1 },
  guardrailId,
  verdict,
  children: [],
})

/** What an open row of the inspector shows above its children. */
function rowBody(container: HTMLElement, id: string): string {
  const row = [...container.querySelectorAll<HTMLElement>('[data-row]')].find(
    (each) => each.dataset['row'] === id,
  )
  if (row === undefined) throw new Error(`no row "${id}"`)
  return row.parentElement?.querySelector(':scope > .ol-body')?.textContent ?? ''
}

function button(container: HTMLElement, words: string): HTMLElement {
  const found = [...container.querySelectorAll<HTMLElement>('button')].find(
    (each) => each.textContent?.trim() === words,
  )
  if (found === undefined) throw new Error(`no button saying "${words}"`)
  return found
}

describe('the conversation screen', () => {
  beforeEach(() => {
    history.replaceState(null, '', '/')
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        // Each endpoint the run panel asks gets a body of its own shape.
        const body = url.includes('/verify')
          ? { runId: 'r1', status: 'clean', steps: [] }
          : url.includes('/cost')
            ? { totals: { unpriced: 0 } }
            : url.includes('/score')
              ? { scores: [] }
              : HEALTH_CLEAN
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
      }),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('opens on the chat beside the inspector, with every run shut', () => {
    const container = open()
    expect(container.querySelector('.chat-view')).not.toBeNull()
    expect(container.querySelectorAll('.ev')).toHaveLength(0)
    expect(container.querySelector('.rail .outline')).not.toBeNull()
    expect(container.querySelector('[data-row="run:r1"]')?.getAttribute('aria-expanded')).toBe(
      'false',
    )
  })

  it('names the skill a person called with their message', () => {
    expect(open().querySelector('.chat-msg-user .chat-skill')?.textContent).toBe('/storm-safety')
  })

  it('draws a reply as Markdown elements', () => {
    const container = open()
    const reply = container.querySelector('.chat-msg-assistant .md')
    expect(reply?.querySelector('h2')?.textContent).toBe('Forecast')
    expect(reply?.querySelector('strong')?.textContent).toBe('two')
    expect(reply?.querySelectorAll('li')).toHaveLength(2)
  })

  it('keeps markup in a reply as text, never as an element', () => {
    const container = open()
    expect(container.querySelector('.chat-view script')).toBeNull()
    expect(container.querySelector('.chat-view')?.textContent).toContain(
      '<script>alert(1)</script>',
    )
  })

  it('shows a reply as it was written when asked for raw', () => {
    const container = open()
    fireEvent.click(button(container, 'raw'))
    expect(container.querySelector('.chat-msg-assistant .md')).toBeNull()
    expect(container.querySelector('.chat-msg-assistant .chat-plain')?.textContent).toBe(REPLY)
  })

  it('gives a tool call one line in the chat: what it was asked and how it answered', () => {
    const container = open()
    const line = container.querySelector<HTMLElement>('.chat-tool')
    expect(line?.textContent).toContain('forecast')
    expect(line?.textContent).toContain('place: Cedar Ridge')
    expect(line?.textContent).toContain('{"sky":"clear"}')
  })

  it('opens the tool call in the inspector from its line', () => {
    const container = open()
    const line = container.querySelector<HTMLElement>('.chat-tool')
    if (line === null) throw new Error('no tool line')
    fireEvent.click(line)

    const row = container.querySelector<HTMLElement>('[data-row="tool:t1"]')
    expect(row?.getAttribute('aria-expanded')).toBe('true')
    expect(row?.classList.contains('focus')).toBe(true)
    expect(container.querySelector('.chat-tool.selected')).not.toBeNull()
    expect(rowBody(container, 'tool:t1')).toContain('"Cedar Ridge"')
    expect(rowBody(container, 'tool:t1')).toContain('"clear"')
    // The call's events are under its details.
    const details = container.querySelector<HTMLElement>('[data-row="tool:t1/details"]')
    if (details === null) throw new Error('no details row')
    fireEvent.click(details)
    expect(rowBody(container, 'tool:t1/details')).toContain('tool.call.completed')
  })

  it('goes from a tool call to its own rows in the event stream', () => {
    const container = open()
    const line = container.querySelector<HTMLElement>('.chat-tool')
    if (line === null) throw new Error('no tool line')
    fireEvent.click(line)
    const details = container.querySelector<HTMLElement>('[data-row="tool:t1/details"]')
    if (details === null) throw new Error('no details row')
    fireEvent.click(details)
    fireEvent.click(button(container, 'show in Events'))

    expect(container.querySelector('.chat-view')).toBeNull()
    expect(container.querySelector('.ev.selected')?.textContent).toContain('tool.call.requested')
    expect(location.hash).toContain('view=events')

    // And back: the chat returns, and the event stays behind in the stream.
    fireEvent.click(button(container, 'chat'))
    expect(container.querySelector('.chat-view')).not.toBeNull()
    expect(container.querySelector('.rail .outline')).not.toBeNull()
  })

  it('leads from an event back up to the run it belongs to', () => {
    const container = open()
    fireEvent.click(button(container, 'events'))
    const row = [...container.querySelectorAll<HTMLElement>('.ev')].find((each) =>
      each.textContent?.includes('run.completed'),
    )
    if (row === undefined) throw new Error('no run.completed row')
    fireEvent.click(row)
    expect(container.querySelector('.rail')?.textContent).toContain(
      'The run finished with an answer.',
    )

    fireEvent.click(button(container, 'open run 1'))
    expect(container.querySelector('.rail')?.textContent).toContain('started by')
  })

  it('marks a reply a guardrail changed, and opens the check from the mark', () => {
    const container = open(checkedEvents)
    const mark = button(container, 'replaced · link')
    expect(container.querySelector('.chat-run-head')?.textContent).toContain(
      'guardrail changed 1 reply',
    )

    // The mark opens what came back, which is where the checks are.
    fireEvent.click(mark)
    const response = rowBody(container, 'call:r1:1/response')
    expect(response).toContain('check · no-links v2')
    expect(response).toContain('See example.com.')
    expect(response).toContain('step_1')
  })

  it('marks a reply the model wrote again, and opens the held-back step with its note', () => {
    const retried: TimelineEvent = {
      ...event(5, 125, 'guardrail.evaluated', { runId: 'r1', stepIndex: 0, stepId: 'step_0' }),
      payload: {
        guardrailId: 'no-links',
        guardrailVersion: '2',
        verdict: 'retry',
        reasons: ['link'],
        withheld: { kind: 'inline', data: 'See example.com.', tags: ['internal'] },
        note: { kind: 'inline', data: 'Answer without a link.', tags: ['internal'] },
        retry: { outcome: 'retried', retriesUsed: 0, maxRetries: 1 },
      },
    }
    const shown = [...checkedEvents.slice(0, 3), retried, ...checkedEvents.slice(3)]
    const container = open(shown)
    expect(container.querySelector('.chat-run-head')?.textContent).toContain(
      'guardrail asked again 1 time',
    )
    fireEvent.click(button(container, 'asked again'))
    const response = rowBody(container, 'call:r1:0/response')
    expect(response).toContain('retried')
    expect(response).toContain('0 of 1 retries used before')
    expect(response).toContain('See example.com.')
    expect(response).toContain('Answer without a link.')
  })

  it('says under Response when a check judged a tool’s ending', () => {
    const shown = checkedEvents.map((each) =>
      each.type === 'guardrail.evaluated'
        ? { ...each, payload: { ...fields(each.payload), subject: 'ending', fromToolCall: 't1' } }
        : each,
    )
    const container = open(shown)
    fireEvent.click(button(container, 'replaced · link'))
    expect(rowBody(container, 'call:r1:1/response')).toContain('ending from t1')
  })

  it('counts the checks on a reply that several guardrails checked', () => {
    const second: TimelineEvent = {
      ...event(6, 176, 'guardrail.evaluated', { runId: 'r1', stepIndex: 1, stepId: 'step_1' }),
      payload: { guardrailId: 'polite', guardrailVersion: '1', verdict: 'allow', durationMs: 2 },
    }
    const twice = [...checkedEvents.slice(0, 8), second, ...checkedEvents.slice(8)]
    const container = open(twice)
    fireEvent.click(button(container, 'replaced · 2 checks · link'))
    const response = rowBody(container, 'call:r1:1/response')
    expect(response).toContain('no-links v2 · check 1 of 2')
    expect(response).toContain('polite v1 · check 2 of 2')
  })

  it("opens a check's own row to that check in full", () => {
    const second: TimelineEvent = {
      ...event(6, 176, 'guardrail.evaluated', { runId: 'r1', stepIndex: 1, stepId: 'step_1' }),
      payload: { guardrailId: 'polite', guardrailVersion: '1', verdict: 'allow', durationMs: 2 },
    }
    const container = open([...checkedEvents.slice(0, 8), second, ...checkedEvents.slice(8)], {
      reports: [
        report('r1', 100, 190, [
          [modelNode(110, 120)],
          [
            modelNode(150, 174),
            checkNode('no-links', 'replace', 174),
            checkNode('polite', 'allow', 175),
          ],
        ]),
      ],
    })
    const click = (id: string) => {
      const found = [...container.querySelectorAll<HTMLElement>('[data-row]')].find(
        (each) => each.dataset['row'] === id,
      )
      if (found === undefined) throw new Error(`no row "${id}"`)
      fireEvent.click(found)
    }
    click('run:r1')
    click('check:r1:1:1')
    click('check:r1:1:2')
    expect(rowBody(container, 'check:r1:1:1')).toContain('no-links v2')
    expect(rowBody(container, 'check:r1:1:1')).toContain('See example.com.')
    expect(rowBody(container, 'check:r1:1:2')).toContain('polite v1')
    expect(rowBody(container, 'check:r1:1:2')).not.toContain('See example.com.')
  })
})

function fields(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? { ...value } : {}
}
