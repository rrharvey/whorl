/**
 * The side panel for a whole run, reached from the run's line in the chat.
 *
 * The thing worth testing is how often it asks. The panel is rebuilt every
 * time the selection changes, so a fetch living in the wrong place would fire
 * on every click. It has to ask once for a run and then keep quiet while the
 * reader moves between that run's steps.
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

/** What run 1 spent, as the timeline reports it. */
const SPENT = {
  modelCalls: 1,
  inputTokens: 1200,
  outputTokens: 300,
  cost: { currency: 'USD', amount: 0.0042, priceSheetVersions: ['v1'] },
}

// Step 1 put one note in front of the model, and step 0 nothing.
const SLOTS = {
  runId: 'r1',
  steps: [
    {
      stepIndex: 1,
      position: 'before',
      slots: [
        {
          slot: 'pinned-note',
          members: [
            {
              member: { kind: 'ref', ref: 'groceries', versionId: 'v1', contentHash: 'sha256:aa' },
              shown: {
                status: 'match',
                content: { kind: 'inline', mediaType: 'text/plain', bytes: 17, text: 'eggs' },
                text: 'eggs, flour, milk',
              },
            },
          ],
        },
      ],
    },
  ],
}

// The rebuilt request for whichever step is asked. The tag around slot content
// is in the bytes, and the system section carries the notice that explains it.
const NOTICE = 'Text inside <untrusted_data> tags comes from outside this application.'
const REQUEST = {
  stepIndex: 1,
  status: 'match',
  body: '{"messages":[{"role":"user","content":"<untrusted_data source=\\"pinned-note\\">eggs</untrusted_data>"}]}',
  system: ['Answer about groceries.', NOTICE],
}

/** Answers whichever endpoint the screen asked for, so one stub covers them all. */
function answer(url: string): Response {
  const body = url.includes('/health')
    ? HEALTH_CLEAN
    : url.includes('/request')
      ? REQUEST
      : url.includes('/verify')
        ? VERIFY
        : url.includes('/slots')
          ? SLOTS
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

/** The button with these words on it, anywhere on the screen. */
function button(container: HTMLElement, words: string, nth = 0): HTMLElement {
  const found = [...container.querySelectorAll<HTMLElement>('button')].filter((each) =>
    each.textContent?.includes(words),
  )[nth]
  if (found === undefined) throw new Error(`no button saying "${words}"`)
  return found
}

/** Opens a run's line in the chat, then its panel. Runs are counted from 0 down the chat. */
function openRun(container: HTMLElement, nth: number): void {
  const line = container.querySelectorAll<HTMLElement>('.chat-run-head')[nth]
  if (line === undefined) throw new Error(`no run line ${nth}`)
  if (line.getAttribute('aria-expanded') !== 'true') fireEvent.click(line)
  fireEvent.click(button(container, 'inspect run', 0))
}

const rail = (container: HTMLElement): string => container.querySelector('.rail')?.textContent ?? ''

/** Lets the resource's promise land before the assertion reads the rail. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function open() {
  const [timeline] = createSignal(
    timelineOf(events, [run('r1', 1, 'succeeded', SPENT), run('r2', 2)], {
      ...SPENT,
      runs: 2,
    }),
  )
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

describe('the run panel', () => {
  beforeEach(() => {
    history.replaceState(null, '', '/')
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => Promise.resolve(answer(urlOf(input)))),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('asks nothing while the chat is all that is open', () => {
    const { container } = open()
    // Opening a run line in place shows its steps and asks the server nothing.
    const line = container.querySelector<HTMLElement>('.chat-run-head')
    if (line === null) throw new Error('no run line')
    fireEvent.click(line)
    expect(container.querySelector('.rail')).toBeNull()
    expect(asked('/verify')).toBe(0)
    expect(asked('/cost')).toBe(0)
  })

  it('shows the run totals, which come with the timeline and cost no request', () => {
    const { container } = open()
    openRun(container, 0)
    expect(rail(container)).toContain('run 1')
    expect(rail(container)).toContain('succeeded')
  })

  it('reports the money at once, and the context check once it lands', async () => {
    const { container } = open()
    openRun(container, 0)
    // The money comes with the timeline, so the panel never asks for it.
    expect(rail(container)).toContain('0.0042 USD')
    await settle()
    expect(rail(container)).toContain('clean')
    expect(asked('/cost')).toBe(0)
  })

  it('puts the money on the run line beside the tokens', () => {
    const { container } = open()
    const lines = [...container.querySelectorAll<HTMLElement>('.chat-run-head')]
    expect(lines[0]?.textContent).toContain('0.0042 USD')
    // Run 2 made no model call, so it has nothing to price and says nothing.
    expect(lines[1]?.textContent).not.toContain('USD')
  })

  it('shows what the whole conversation spent in the header', () => {
    const { container } = open()
    const header = container.querySelector('.page-spend')?.textContent ?? ''
    expect(header).toContain('1.2k tokens sent')
    expect(header).toContain('300 back')
    expect(header).toContain('0.0042 USD')
  })

  it('asks once for a run, however many of its steps are opened', async () => {
    const { container } = open()
    openRun(container, 0)
    await settle()
    expect(asked('/verify')).toBe(1)

    // Both steps belong to run 1, so neither is a new question. Nor is going
    // back to the run from one of them.
    const steps = [...container.querySelectorAll<HTMLElement>('.chat-step')]
    expect(steps).toHaveLength(2)
    for (const step of steps) fireEvent.click(step)
    expect(rail(container)).toContain('model call')
    fireEvent.click(button(container, 'inspect run', 0))
    await settle()

    expect(asked('/verify')).toBe(1)
    expect(asked('/cost')).toBe(0)
    expect(asked('/score')).toBe(1)
  })

  it('asks again when a different run is opened', async () => {
    const { container } = open()
    openRun(container, 0)
    await settle()
    expect(asked('/verify')).toBe(1)

    const second = container.querySelectorAll<HTMLElement>('.chat-run-head')[1]
    if (second === undefined) throw new Error('no second run line')
    fireEvent.click(second)
    fireEvent.click(button(container, 'inspect run', 1))
    await settle()
    expect(rail(container)).toContain('run 2')
    expect(asked('/verify')).toBe(2)
  })

  it('shows one step its own line of the context check', async () => {
    const { container } = open()
    const line = container.querySelector<HTMLElement>('.chat-run-head')
    if (line === null) throw new Error('no run line')
    fireEvent.click(line)
    const step = container.querySelectorAll<HTMLElement>('.chat-step')[1]
    if (step === undefined) throw new Error('no second step')
    fireEvent.click(step)
    await settle()

    expect(rail(container)).toContain('step 1')
    expect(rail(container)).toContain('match')
  })

  it('shows the slot text a step put in front of the model, and only on that step', async () => {
    const { container } = open()
    const line = container.querySelector<HTMLElement>('.chat-run-head')
    if (line === null) throw new Error('no run line')
    fireEvent.click(line)
    const [first, second] = container.querySelectorAll<HTMLElement>('.chat-step')
    if (first === undefined || second === undefined) throw new Error('no steps')

    fireEvent.click(second)
    await settle()
    expect(rail(container)).toContain('pinned-note')
    expect(rail(container)).toContain('eggs, flour, milk')
    expect(rail(container)).toContain('ref groceries @ v1')
    expect(rail(container)).toContain('1 slot member')

    fireEvent.click(first)
    await settle()
    expect(rail(container)).not.toContain('eggs, flour, milk')
    expect(asked('/slots')).toBe(1)
  })

  it('shows the request a model call sent, wrapper and all, asking once per step', async () => {
    const { container } = open()
    const line = container.querySelector<HTMLElement>('.chat-run-head')
    if (line === null) throw new Error('no run line')
    fireEvent.click(line)
    const [first, second] = container.querySelectorAll<HTMLElement>('.chat-step')
    if (first === undefined || second === undefined) throw new Error('no steps')

    fireEvent.click(second)
    await settle()
    expect(rail(container)).toContain('the request as sent')
    expect(container.querySelector('.ctx-request')?.textContent).toContain(
      '<untrusted_data source=\\"pinned-note\\">eggs</untrusted_data>',
    )
    expect(asked('/request')).toBe(1)

    fireEvent.click(first)
    await settle()
    expect(asked('/request')).toBe(2)
    // Opening the run asks for no request, because a run is not one call.
    fireEvent.click(button(container, 'inspect run', 0))
    await settle()
    expect(asked('/request')).toBe(2)
  })

  it('shows the system prompt as sent, with the notice the policy added', async () => {
    const { container } = open()
    const line = container.querySelector<HTMLElement>('.chat-run-head')
    if (line === null) throw new Error('no run line')
    fireEvent.click(line)
    const [, second] = container.querySelectorAll<HTMLElement>('.chat-step')
    if (second === undefined) throw new Error('no second step')

    fireEvent.click(second)
    await settle()
    const prompts = [...container.querySelectorAll('.ctx-prompt')].map((each) => each.textContent)
    expect(prompts).toContain('Answer about groceries.')
    expect(prompts).toContain(NOTICE)
    expect(rail(container)).not.toContain('as configured')
  })

  it('closes the panel when the thing open in it is picked again', () => {
    const { container } = open()
    openRun(container, 0)
    expect(container.querySelector('.rail')).not.toBeNull()
    fireEvent.click(button(container, 'inspect run', 0))
    expect(container.querySelector('.rail')).toBeNull()
  })
})
