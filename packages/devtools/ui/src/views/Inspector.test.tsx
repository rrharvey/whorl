/**
 * The inspector: every run of the conversation as one outline, opened a row
 * at a time.
 *
 * Two things are worth testing. One is what the rows show: the figures on a
 * run's rows, the sections of a model call, and the three ways a rebuilt
 * request can come back. The other is how often the screen asks the server.
 * Nothing is fetched until a row that needs it is opened, and a run's answers
 * are fetched once however many of its rows are opened.
 */

import type { ConversationTimeline, TimelineEvent } from '../../../dist/advanced.js'
import { fireEvent, render } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  conversationReport,
  event,
  HEALTH_CLEAN,
  modelNode,
  report,
  rollup,
  run,
  timelineOf,
  tokens,
  toolNode,
  TREE,
} from '../fixtures.test-support.js'
import type { Place } from '../router.js'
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
  modelCalls: 2,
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
          position: 'before',
          members: [
            {
              member: { kind: 'ref', ref: 'groceries', versionId: 'v1', contentHash: 'sha256:aa' },
              shown: {
                status: 'match',
                content: {
                  kind: 'inline',
                  mediaType: 'text/plain',
                  bytes: 17,
                  hash: 'sha256:00',
                  tags: [],
                  text: 'eggs',
                },
                text: 'eggs, flour, milk',
              },
            },
          ],
        },
      ],
    },
  ],
}

const NOTICE = 'Text inside <untrusted_data> tags comes from outside this application.'
const NOTE = '<untrusted_data source="pinned-note">eggs</untrusted_data>'

/** What `context.assembled` states about a step, as the request route reports it. */
const RECORD = {
  model: 'nimbus-large',
  providerId: 'nimbus',
  modelSettings: { maxOutputTokens: 512, temperature: 0.2 },
  assemblyPolicy: 'whorl/default@3',
  rendererVersion: 'nimbus/json@1',
  budgetEstimatorVersion: 'whorl/chars-4@1',
  includeDate: false,
  dataNotice: true,
  slotBlockPosition: 'before',
  contextIntegrity: 'reconstructible',
  headNodeId: 'n1',
  assembledAt: 490,
  renderedHash: 'sha256:recorded',
  deviations: [],
  substitutions: [],
  reducerVersion: 'whorl/reducer@1',
  resolverVersions: [],
  toolSchemaVersions: [],
  placementPolicy: 'substitute',
  slotOrderingVersions: [],
  restatementSteps: { systemPrompt: 0, tools: 0, slots: 0 },
  includeInterrupted: false,
}

const part = (text: string, more: Record<string, unknown> = {}) => ({
  kind: 'text',
  text,
  bytes: text.length,
  estimatedTokens: Math.ceil(text.length / 4),
  ...more,
})

const block = (
  region: string,
  role: string,
  parts: readonly ReturnType<typeof part>[],
  more = {},
) => ({
  region,
  role,
  parts,
  bytes: parts.reduce((sum, each) => sum + each.bytes, 0),
  estimatedTokens: parts.reduce((sum, each) => sum + each.estimatedTokens, 0),
  ...more,
})

const SYSTEM = block('system', 'system', [
  part('Answer about groceries.', { origin: 'config' }),
  part(NOTICE, { origin: 'assembly' }),
])

/** Step 1's request, rebuilt. Step 0's is the same without the slot block and the tool result. */
const requestFor = (stepIndex: number) => {
  const blocks =
    stepIndex === 0
      ? [SYSTEM, block('transcript', 'user', [part('what do I need?')], { nodeId: 'n1' })]
      : [
          SYSTEM,
          block('slots', 'user', [
            part(NOTE, { kind: 'data', source: 'pinned-note', trust: 'external' }),
          ]),
          block('transcript', 'user', [part('what do I need?')], {
            nodeId: 'n1',
            cacheBreakpoint: true,
          }),
        ]
  return {
    stepIndex,
    status: 'match',
    body: JSON.stringify({ messages: blocks.map((each) => each.parts.map((one) => one.text)) }),
    system: SYSTEM.parts.map((each) => each.text),
    blocks,
    tools: [{ name: 'pantry', description: 'reads the pantry', inputSchema: { type: 'object' } }],
    record: RECORD,
  }
}

/** What the verify route answers with. A test swaps it to make a request differ. */
let verify: unknown = VERIFY

/** What the request route answers with. A test swaps it to try the other outcomes. */
let request: (stepIndex: number) => unknown = requestFor

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

/** Answers whichever endpoint the screen asked for, so one stub covers them all. */
function answer(url: string): Response {
  const step = /\/steps\/(\d+)\/request/.exec(url)?.[1]
  const body = url.includes('/health')
    ? HEALTH_CLEAN
    : step !== undefined
      ? request(Number(step))
      : url.includes('/verify')
        ? verify
        : url.includes('/slots')
          ? SLOTS
          : { scores: [] }
  return json(body)
}

/** The URL a `fetch` call was given, whichever of the three shapes it took. */
const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

/** How many times one of the run endpoints was asked, by kind. */
const asked = (kind: string): number =>
  vi.mocked(fetch).mock.calls.filter(([input]) => urlOf(input).includes(kind)).length

/** An event with a payload, which the plain fixture leaves empty. */
const recorded = (
  seq: number,
  ts: number,
  type: string,
  extra: Parameters<typeof event>[3],
  payload: unknown,
): TimelineEvent => ({ ...event(seq, ts, type, extra), payload })

const usage = (inputTokens: number, outputTokens: number, cache: Record<string, number> = {}) => ({
  normalized: { inputTokens, outputTokens, ...cache },
  provider: { prompt_tokens: inputTokens },
})

// Run 1 takes two steps. Step 0 is sent twice, then asks for a tool. Run 2
// does nothing, so "once per run" can be told apart from "once ever".
const events: readonly TimelineEvent[] = [
  event(1, 100, 'run.started', { runId: 'r1' }),
  event(2, 110, 'step.started', { runId: 'r1', stepIndex: 0 }),
  recorded(
    3,
    120,
    'context.assembled',
    { runId: 'r1', stepIndex: 0 },
    {
      model: 'nimbus-large',
      systemPrompt: { value: 'Answer about groceries.' },
      deviations: [],
    },
  ),
  recorded(
    4,
    130,
    'model.request.started',
    { runId: 'r1', stepIndex: 0 },
    {
      providerId: 'nimbus',
      model: 'nimbus-large',
      renderedBytes: 420,
    },
  ),
  recorded(
    5,
    180,
    'model.request.retried',
    { runId: 'r1', stepIndex: 0 },
    {
      attempt: 1,
      code: 'rate-limited',
      message: 'slow down',
      status: 429,
      delayMs: 100,
    },
  ),
  recorded(
    6,
    400,
    'model.response.completed',
    { runId: 'r1', stepIndex: 0, durationMs: 270 },
    {
      stopReason: 'tool-use',
      usage: usage(900, 100, { cacheWriteTokens: 300 }),
      firstTokenAt: 320,
      lastTokenAt: 390,
      deltaCount: 7,
    },
  ),
  event(7, 410, 'tool.call.requested', {
    runId: 'r1',
    stepIndex: 0,
    toolCallId: 't1',
    name: 'pantry',
  }),
  event(8, 420, 'tool.call.started', { runId: 'r1', stepIndex: 0, toolCallId: 't1' }),
  recorded(
    9,
    470,
    'tool.call.completed',
    { runId: 'r1', stepIndex: 0, toolCallId: 't1' },
    {
      name: 'pantry',
      isError: false,
      durationMs: 50,
    },
  ),
  event(10, 480, 'step.started', { runId: 'r1', stepIndex: 1 }),
  recorded(
    11,
    490,
    'context.assembled',
    { runId: 'r1', stepIndex: 1 },
    {
      model: 'nimbus-large',
      systemPrompt: { value: 'Answer about groceries.' },
      deviations: [{ kind: 'slot-budget-evicted', slot: 'pinned-note', evictedCount: 1 }],
    },
  ),
  recorded(
    12,
    500,
    'model.request.started',
    { runId: 'r1', stepIndex: 1 },
    {
      providerId: 'nimbus',
      model: 'nimbus-large',
      renderedBytes: 640,
    },
  ),
  recorded(
    13,
    800,
    'model.response.completed',
    { runId: 'r1', stepIndex: 1, durationMs: 300 },
    {
      stopReason: 'end',
      usage: usage(300, 200, { cacheReadTokens: 1200 }),
      deltaCount: 12,
    },
  ),
  recorded(
    2,
    805,
    'message.appended',
    { causedByRunId: 'r1', stepIndex: 1, nodeId: 'n2' },
    {
      role: 'assistant',
    },
  ),
  event(14, 810, 'run.completed', { runId: 'r1' }),
  event(1, 900, 'run.started', { runId: 'r2' }),
  event(2, 910, 'run.completed', { runId: 'r2' }),
]

const RATES = { inputPerMillion: 2, outputPerMillion: 8, cacheReadPerMillion: 0.2 }
const r1 = run('r1', 1).runId

/** Each model call of run 1, priced on its own. */
const CALLS: ConversationTimeline['calls'] = [
  {
    runId: r1,
    seq: 6,
    providerId: 'nimbus',
    model: 'nimbus-large',
    cost: {
      state: 'unpriced',
      reason: 'missing-rate',
      priceSheetVersion: 'v1',
      field: 'cacheWriteTokens',
    },
  },
  {
    runId: r1,
    seq: 13,
    providerId: 'nimbus',
    model: 'nimbus-large',
    rates: RATES,
    cost: {
      state: 'priced',
      priceSheetVersion: 'v1',
      currency: 'USD',
      amount: 0.00244,
      breakdown: { input: 0.0006, output: 0.0016, cacheRead: 0.00024 },
    },
  },
]

/**
 * Run 1's report, as the server builds it from the same events: the work
 * before each request, two model calls, and the tool call between them. One
 * call has no price, so the run's total is a floor.
 */
const REPORT_R1 = report(
  'r1',
  100,
  810,
  [
    [
      {
        kind: 'before-request',
        span: { startTs: 110, endTs: 130, tookMs: 20 },
        deviations: 0,
        children: [],
      },
      modelNode(130, 400, {
        stopReason: 'tool-use',
        retryCount: 1,
        retryWaitMs: 100,
        usage: { inputTokens: 900, outputTokens: 100, cacheWriteTokens: 300 },
        cost: {
          state: 'unpriced',
          reason: 'missing-rate',
          priceSheetVersion: 'v1',
          field: 'cacheWriteTokens',
        },
      }),
      toolNode('t1', 'pantry', 420, 470),
    ],
    [
      {
        kind: 'before-request',
        span: { startTs: 480, endTs: 500, tookMs: 20 },
        deviations: 1,
        children: [],
      },
      modelNode(500, 800, {
        usage: { inputTokens: 300, outputTokens: 200, cacheReadTokens: 1200 },
        cost: CALLS[1]?.cost ?? { state: 'unpriced', reason: 'no-price-sheet' },
      }),
    ],
  ],
  {
    cost: rollup({ amount: 0.00244, unpricedModelCalls: 1, complete: false }),
    tokens: {
      modelCalls: tokens({
        inputTokens: 1200,
        outputTokens: 300,
        cacheReadTokens: 1200,
        cacheWriteTokens: 300,
      }),
      hostRecords: tokens(),
    },
    time: {
      elapsedMs: 710,
      activeMs: 710,
      open: false,
      buckets: {
        beforeRequest: { ms: 40 },
        modelCalls: { ms: 570, retryWaitMs: 100 },
        guardrail: { ms: 0 },
        tools: { ms: 50 },
        clientWait: { ms: 0 },
        subRuns: { ms: 0 },
        other: { ms: 50 },
      },
    },
  },
)

const REPORTS = [REPORT_R1, report('r2', 900, 910, [])]

/** Where the conversation's money went, as the server would merge it from the reports. */
const BREAKDOWN = {
  byModel: [
    {
      providerId: 'fake',
      model: 'nimbus-large',
      source: 'run' as const,
      calls: 2,
      usage: tokens({ inputTokens: 1200, outputTokens: 300, cacheReadTokens: 1200 }),
      amount: 0.00244,
      unpriced: 1,
    },
    {
      providerId: 'fake',
      model: 'nimbus-small',
      source: 'host-record' as const,
      calls: 1,
      usage: tokens({ inputTokens: 40, outputTokens: 4 }),
      unpriced: 1,
    },
  ],
  byTool: [{ name: 'pantry', calls: 1, errors: 0, ms: 50, hostRecords: 0 }],
  byHostRecordKind: [{ kind: 'search', records: 1, ms: 12, unpriced: 1 }],
}

/** The button with these words on it, anywhere on the screen. */
function button(container: HTMLElement, words: string, nth = 0): HTMLElement {
  const found = [...container.querySelectorAll<HTMLElement>('button')].filter((each) =>
    each.textContent?.includes(words),
  )[nth]
  if (found === undefined) throw new Error(`no button saying "${words}"`)
  return found
}

/** The outline's row with this id. */
function row(container: HTMLElement, id: string): HTMLElement {
  const found = [...container.querySelectorAll<HTMLElement>('[data-row]')].find(
    (each) => each.dataset['row'] === id,
  )
  if (found === undefined) throw new Error(`no row "${id}"`)
  return found
}

/** Opens each row in turn, leaving a row that is already open as it is. */
function openRows(container: HTMLElement, ...ids: readonly string[]): void {
  for (const id of ids) {
    const found = row(container, id)
    if (found.getAttribute('aria-expanded') !== 'true') fireEvent.click(found)
  }
}

/** Opens a section of step 0 or 1 of run 1, and the rows above it. */
function openSection(container: HTMLElement, stepIndex: 0 | 1, section: string): void {
  openRows(container, 'run:r1', `call:r1:${stepIndex}`, `call:r1:${stepIndex}/${section}`)
}

/** What an open row shows above its children. */
function rowBody(container: HTMLElement, id: string): HTMLElement {
  const found = row(container, id).parentElement?.querySelector<HTMLElement>(':scope > .ol-body')
  if (found === undefined || found === null) throw new Error(`row "${id}" shows no body`)
  return found
}

/** The rows right under an open row. */
const childRows = (container: HTMLElement, id: string): HTMLElement[] => [
  ...(row(container, id).parentElement?.querySelectorAll<HTMLElement>(
    ':scope > .ol-node > [data-row]',
  ) ?? []),
]

const inspector = (container: HTMLElement): string =>
  container.querySelector('.outline')?.textContent ?? ''

/** Lets the resource's promise land before the assertion reads the screen. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function open(place?: Place) {
  const [timeline] = createSignal(
    timelineOf(
      events,
      [run('r1', 1, 'succeeded', SPENT), run('r2', 2)],
      { ...SPENT, runs: 2 },
      CALLS,
      {
        reports: REPORTS,
        hostRecords: { state: 'none' },
        report: conversationReport(REPORTS, { breakdown: BREAKDOWN, wallMs: 900 }),
      },
    ),
  )
  const { container } = render(() => (
    <StreamWorkspace
      scope={{ conversationId: 'c1' }}
      conversationId="c1"
      tree={TREE}
      timeline={timeline()}
      place={place}
    />
  ))
  return { container }
}

beforeEach(() => {
  history.replaceState(null, '', '/')
  request = requestFor
  verify = VERIFY
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => Promise.resolve(answer(urlOf(input)))),
  )
})

afterEach(() => vi.unstubAllGlobals())

describe('the inspector', () => {
  it('opens with every run shut, and asks nothing until a run is opened', () => {
    const { container } = open()
    expect(container.querySelector('.outline')).not.toBeNull()
    const top = [...container.querySelectorAll<HTMLElement>('.ol-tree > [data-depth] > [data-row]')]
    expect(top.map((each) => each.dataset['row'])).toStrictEqual([
      'conversation',
      'run:r1',
      'run:r2',
    ])
    expect(top.every((each) => each.getAttribute('aria-expanded') === 'false')).toBe(true)
    expect(asked('/verify')).toBe(0)
    // Opening a run checks its requests. Its figures came with the timeline.
    openRows(container, 'run:r1')
    expect(asked('/verify')).toBe(1)
    expect(asked('/cost')).toBe(0)
    expect(asked('/request')).toBe(0)
  })

  it('lists everything the run did from its report, in the order it started', () => {
    const { container } = open()
    openRows(container, 'run:r1')
    const rows = childRows(container, 'run:r1')
    expect(rows.map((each) => each.dataset['row'])).toStrictEqual([
      'call:r1:0',
      'tool:t1',
      'call:r1:1',
      'run:r1/facts',
      'run:r1/time',
      'run:r1/cost',
    ])
    const [first, tool, second] = rows
    // Each row says what kind of thing it is.
    expect(first?.querySelector('.kind')?.textContent).toBe('model')
    expect(tool?.querySelector('.kind')?.textContent).toBe('tool')
    expect(tool?.textContent).toContain('pantry')
    // The tokens sent include what the cache covered, and the hover splits them.
    const sent = first?.querySelector<HTMLElement>('.ol-tok')
    expect(sent?.textContent).toBe('1,200')
    expect(sent?.title).toContain('new tokens: 900')
    expect(second?.textContent).toContain('$0.0024')
    // A status shows only when it is worth reading, such as a request sent twice.
    expect(first?.querySelector('.ol-status')?.textContent).toBe('retried')
    expect(tool?.querySelector('.ol-status')?.textContent).toBe('')
    expect(second?.querySelector('.ol-status')?.textContent).toBe('')
    // A call with tokens and no price says so, and the run's total says it left one out.
    expect(first?.textContent).toContain('no price')
    const total = [...row(container, 'run:r1').querySelectorAll<HTMLElement>('.ol-num')].find(
      (cell) => cell.title.includes('1 model call with no price'),
    )
    expect(total?.textContent).toMatch(/^\$0\.0024 ?\+$/)
    // The planned wait between retries is told in the bar's hover.
    expect(first?.querySelector<HTMLElement>('.ol-lane')?.title).toContain('100 ms')
  })

  it('warns on the model row and the run row when a request left something out', async () => {
    const { container } = open()
    const mark = row(container, 'run:r1').querySelector<HTMLElement>('.ol-warn')
    expect(mark?.textContent).toBe('▲ 1')
    expect(mark?.title).toBe('left out 1 item from pinned-note')
    openRows(container, 'run:r1')
    expect(row(container, 'call:r1:0').querySelector('.ol-warn')).toBeNull()
    expect(row(container, 'call:r1:1').querySelector('.ol-warn')?.textContent).toBe(
      '▲ left out 1 item from pinned-note',
    )
    // Every request matched its hash, so the check adds no warning.
    await settle()
    expect(row(container, 'run:r1').querySelector('.ol-warn')?.textContent).toBe('▲ 1')
  })

  it('warns once a run is opened when a rebuilt request does not match its hash', async () => {
    verify = {
      ...VERIFY,
      status: 'mismatch',
      steps: [
        { stepIndex: 0, status: 'mismatch', recordedHash: 'a', rebuiltHash: 'b' },
        VERIFY.steps[1],
      ],
    }
    const { container } = open()
    openRows(container, 'run:r1')
    await settle()
    expect(row(container, 'call:r1:0').querySelector('.ol-warn')?.textContent).toContain(
      'may differ from what was sent',
    )
    expect(row(container, 'run:r1').querySelector('.ol-warn')?.textContent).toBe('▲ 2')
  })

  it('shows the lines about the whole run as soon as the run is open', () => {
    const { container } = open()
    fireEvent.click(row(container, 'run:r1'))
    expect(row(container, 'run:r1/facts').textContent).toContain('started by')
    expect(row(container, 'run:r1/time').textContent).toContain('model calls 570 ms')
    expect(row(container, 'run:r1/cost').textContent).toContain('model calls $0.0024')
    // No row above them has to be opened, and the exact figures are one click in.
    expect(container.querySelector('[data-row="run:r1/about"]')).toBeNull()
    openRows(container, 'run:r1/time')
    expect(rowBody(container, 'run:r1/time').textContent).toContain('570')
  })

  it('offers a replay on an open run only, without shutting it', () => {
    const { container } = open()
    openRows(container, 'run:r1')
    fireEvent.click(button(row(container, 'run:r1'), 'replay'))
    expect(row(container, 'run:r1').getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('.try-panel')?.textContent).toContain('replay run 1')
  })

  it('says what each shut row holds, so the reader can tell which to open', () => {
    const { container } = open()
    openRows(container, 'run:r1')
    expect(row(container, 'run:r1/time').textContent).toContain('model calls 570 ms')
    expect(row(container, 'run:r1/cost').textContent).toContain('1 model call with no price')
    openRows(container, 'call:r1:1')
    expect(row(container, 'call:r1:1/request').textContent).toContain('640 B')
    const shut = row(container, 'call:r1:1/usage').textContent
    expect(shut).toContain('cost $0.0024, $0.0008 for input and $0.0016 for output')
    expect(shut).toContain('80.0% of the input came from the cache')
    // The model's rates wait in the table inside. The shut row is about this call.
    expect(shut).not.toContain('million')
    expect(row(container, 'call:r1:1/diff').textContent).toContain('the model call before it')
  })

  it('reports the money without asking the server for it', () => {
    const { container } = open()
    openRows(container, 'run:r1', 'run:r1/cost')
    expect(rowBody(container, 'run:r1/cost').textContent).toContain('at least 0.0024 USD')
    expect(asked('/cost')).toBe(0)
  })

  it('splits the time as the server measured it', () => {
    const { container } = open()
    openRows(container, 'run:r1', 'run:r1/time')
    // The buckets add up to the run's 710 ms, and an empty one is left out.
    const lines = [...rowBody(container, 'run:r1/time').querySelectorAll('.ptable tr')].map(
      (each) => each.textContent,
    )
    expect(lines).toContain('getting requests ready40 ms5.6%')
    expect(lines).toContain('model calls570 ms80.3%')
    expect(lines).toContain('tool calls50 ms7.0%')
    expect(rowBody(container, 'run:r1/time').textContent).not.toContain('reply checks')
  })

  it('keeps totals in the inspector, and out of the chat and the header', () => {
    const { container } = open()
    const lines = [...container.querySelectorAll<HTMLElement>('.chat-run-head')]
    expect(lines[0]?.textContent).toContain('run 1')
    expect(container.querySelector('.chat-view')?.textContent).not.toMatch(/USD|\$/)
    expect(container.querySelector('.page-header')?.textContent).not.toMatch(/USD|\$/)
  })

  it("adds the runs' own rows up in the conversation's row", () => {
    const { container } = open()
    const cells = [...row(container, 'conversation').querySelectorAll('.ol-num')].map(
      (each) => each.textContent,
    )
    // 1,200 new tokens, 1,200 read from the cache and 300 written to it.
    expect(cells[0]).toBe('2,700')
    expect(cells[1]).toBe('300')
    // One of the reports is a floor, so the sum is too.
    expect(cells[2]).toMatch(/^\$0\.0024 ?\+$/)
    expect(cells[3]).toBe('720 ms')
  })

  it('opens the conversation to its cost by model, tool and kind of outside call', () => {
    const { container } = open()
    openRows(container, 'conversation')
    const shown = rowBody(container, 'conversation')
    const text = shown.textContent
    expect(text).toContain('900 ms')
    // Run 1 left a call unpriced, so the whole is a floor.
    expect(shown.querySelector('.cost-floor')?.textContent).toBe('at least 0.0024 USD')
    expect(text).toContain('fake/nimbus-large')
    expect(text).toContain('0.002440 +')
    expect(text).toContain('fake/nimbus-small · outside call')
    expect(text).toContain('by tool')
    expect(text).toContain('by kind of outside call')
    expect(text).toContain('whorl conversations report c1')
    // The runs are the rows right under it, so it does not list them again.
    expect(shown.querySelector('[aria-label="Each run\'s cost and time"]')).toBeNull()
  })

  it('asks once for a run, however many of its rows are opened', async () => {
    const { container } = open()
    openSection(container, 0, 'request')
    openSection(container, 1, 'request')
    openRows(container, 'call:r1:1/usage', 'run:r1/cost')
    await settle()
    fireEvent.click(row(container, 'run:r1'))
    fireEvent.click(row(container, 'run:r1'))
    await settle()
    expect(asked('/verify')).toBe(1)
    expect(asked('/cost')).toBe(0)
    // One request per step opened.
    expect(asked('/request')).toBe(2)
  })

  it('asks again when a different run is opened', async () => {
    const { container } = open()
    openRows(container, 'run:r1')
    await settle()
    openRows(container, 'run:r2')
    await settle()
    expect(asked('/verify')).toBe(2)
  })

  it('keeps a row open while the reader opens and shuts the rows around it', () => {
    const { container } = open()
    openRows(container, 'run:r1', 'call:r1:0')
    fireEvent.click(row(container, 'run:r1'))
    expect(container.querySelector('[data-row="call:r1:0"]')).toBeNull()
    fireEvent.click(row(container, 'run:r1'))
    // Shutting a run hides its rows without shutting them.
    expect(row(container, 'call:r1:0').getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(button(container, 'collapse all'))
    expect(row(container, 'run:r1').getAttribute('aria-expanded')).toBe('false')
  })

  it('opens every row under one with alt-click', () => {
    const { container } = open()
    fireEvent.click(row(container, 'run:r1'), { altKey: true })
    expect(row(container, 'call:r1:1/request').getAttribute('aria-expanded')).toBe('true')
    expect(row(container, 'tool:t1/details').getAttribute('aria-expanded')).toBe('true')
    expect(row(container, 'run:r1/time').getAttribute('aria-expanded')).toBe('true')
  })

  it('reveals a run from its line in the chat', () => {
    const { container } = open()
    const line = container.querySelectorAll<HTMLElement>('.chat-run-head')[0]
    if (line === undefined) throw new Error('no run line')
    fireEvent.click(line)
    expect(row(container, 'run:r1').getAttribute('aria-expanded')).toBe('true')
    expect(row(container, 'run:r1').classList.contains('focus')).toBe(true)
    expect(location.hash).toContain('row=run%3Ar1')
  })

  it('gives the inspector the whole width when asked, and gives it back', () => {
    const { container } = open()
    const workspace = container.querySelector('.convo-workspace')
    expect(workspace?.classList.contains('rail-max')).toBe(false)
    fireEvent.click(button(container, 'maximize'))
    expect(workspace?.classList.contains('rail-max')).toBe(true)
    expect(location.hash).toContain('max=1')
    fireEvent.click(button(container, 'restore'))
    expect(workspace?.classList.contains('rail-max')).toBe(false)
  })

  it('walks the rows on screen with j and k, and opens one with Enter', () => {
    const { container } = open()
    openRows(container, 'run:r1')
    fireEvent.click(row(container, 'call:r1:0'))
    fireEvent.click(row(container, 'call:r1:0'))
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(row(container, 'tool:t1').classList.contains('focus')).toBe(true)
    fireEvent.keyDown(document.body, { key: 'k' })
    expect(row(container, 'call:r1:0').classList.contains('focus')).toBe(true)
    // A key held with a modifier is left to the browser.
    fireEvent.keyDown(document.body, { key: 'j', ctrlKey: true })
    expect(row(container, 'call:r1:0').classList.contains('focus')).toBe(true)
    const tree = container.querySelector<HTMLElement>('.ol-tree')
    if (tree === null) throw new Error('no tree')
    fireEvent.keyDown(tree, { key: 'Enter' })
    expect(row(container, 'call:r1:0').getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps the open row in the link, and opens on it', async () => {
    const { container } = open()
    openSection(container, 1, 'usage')
    expect(location.hash).toContain('row=call%3Ar1%3A1%2Fusage')

    const again = open({
      picks: new Map(),
      lenses: [],
      wide: false,
      row: 'call:r1:0/usage',
    })
    await settle()
    expect(row(again.container, 'call:r1:0/usage').getAttribute('aria-expanded')).toBe('true')
    expect(rowBody(again.container, 'call:r1:0/usage').textContent).toContain('missing-rate')
  })

  it('opens a link an older version wrote at the row that holds the same thing now', () => {
    const { container } = open({
      picks: new Map(),
      lenses: [],
      wide: false,
      row: 'tool:t1/timing',
    })
    expect(row(container, 'tool:t1/details').getAttribute('aria-expanded')).toBe('true')
  })
})

describe("a model call's sections", () => {
  it('lists the blocks of the request in order, one line each until opened', async () => {
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()

    const shown = rowBody(container, 'call:r1:1/request')
    const blocks = [...shown.querySelectorAll<HTMLElement>('.blk')]
    expect(blocks.map((each) => each.dataset['region'])).toStrictEqual([
      'system',
      'slots',
      'transcript',
    ])
    const opened = () => blocks.map((each) => each.hasAttribute('open'))
    expect(opened()).toStrictEqual([false, false, false])
    expect(blocks[2]?.querySelector('.blk-preview')?.textContent).toBe('what do I need?')
    fireEvent.click(button(shown, 'open all'))
    expect(opened()).toStrictEqual([true, true, true])
    expect(blocks[1]?.textContent).toContain(NOTE)
    expect(blocks[1]?.textContent).toContain('slot · pinned-note · external')
    expect(blocks[2]?.textContent).toContain('what do I need?')
    expect(blocks[2]?.textContent).toContain('15 B · about 4 tokens')
    expect(blocks[2]?.textContent).toContain('cache breakpoint')
    expect(shown.textContent).toContain('whorl runs request r1 --step 1 --conversation c1')
  })

  it('shows the system section as sent, and says which part Whorl added', async () => {
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()

    const system = rowBody(container, 'call:r1:1/request').querySelector(
      '.blk[data-region="system"]',
    )
    const texts = [...(system?.querySelectorAll('.exact') ?? [])].map((each) => each.textContent)
    expect(texts).toStrictEqual(['Answer about groceries.', NOTICE])
    const marks = [...(system?.querySelectorAll('.mark-origin') ?? [])].map(
      (each) => each.textContent,
    )
    expect(marks).toStrictEqual(['your prompt', 'added by Whorl'])
    // `as configured` is kept for text that came from the record alone.
    expect(inspector(container)).not.toContain('as configured')
  })

  it('lists every setting the step recorded', async () => {
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()
    const text = rowBody(container, 'call:r1:1/request').textContent
    for (const field of [
      'conversation reader version',
      'slot resolver versions',
      'tool versions',
      'slot placement',
      'slot order versions',
      'steps between repeats',
      'keeps cut-off messages',
      'summaries used',
    ]) {
      expect(text).toContain(field)
    }
  })

  it('shows the request body, wrapper and all, asking once per step', async () => {
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()
    fireEvent.click(button(container, 'body'))
    expect(container.querySelector('.ctx-request')?.textContent).toContain(
      '<untrusted_data source=\\"pinned-note\\">eggs</untrusted_data>',
    )
    expect(inspector(container)).toContain('sha256:recorded')
    expect(asked('/request')).toBe(1)

    openSection(container, 0, 'request')
    await settle()
    expect(asked('/request')).toBe(2)
    // The run's own rows ask for no request, because a run is not one call.
    openRows(container, 'run:r1/time')
    await settle()
    expect(asked('/request')).toBe(2)
  })

  it('leaves keys pressed in a search box or on a button inside a row to them', async () => {
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()
    fireEvent.click(button(container, 'body'))
    const id = 'call:r1:1/request'
    const search = rowBody(container, id).querySelector('input')
    if (search === null) throw new Error('no search box')
    // `fireEvent` answers false when a handler stopped the key.
    expect(fireEvent.keyDown(search, { key: 'j' })).toBe(true)
    expect(fireEvent.keyDown(button(container, 'parts'), { key: 'Enter' })).toBe(true)
    expect(row(container, id).getAttribute('aria-expanded')).toBe('true')
  })

  it('shows a rebuild with the wrong hash under a warning, and still shows it', async () => {
    request = (stepIndex) => ({
      ...requestFor(stepIndex),
      status: 'mismatch',
      recordedHash: 'sha256:recorded',
      rebuiltHash: 'sha256:other',
    })
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()

    const shown = rowBody(container, 'call:r1:1/request')
    const warning = shown.querySelector('.callout-bad')?.textContent ?? ''
    expect(warning).toContain('the model was sent something else')
    expect(warning).toContain('sha256:other')
    expect(shown.querySelectorAll('.blk')).toHaveLength(3)
  })

  it('falls back to what the record holds when the request cannot be rebuilt', async () => {
    request = (stepIndex) => ({
      stepIndex,
      status: 'unavailable',
      reason: 'slot "pinned-note" reads differently now than it did at this step',
      record: RECORD,
    })
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()

    const shown = rowBody(container, 'call:r1:1/request')
    const text = shown.textContent
    expect(shown.querySelector('.callout-warn')?.textContent).toContain('reads differently now')
    expect(shown.querySelectorAll('.blk')).toHaveLength(0)
    // The prompt is the configured one, and the heading says so.
    expect(text).toContain('systemPrompt · as configured')
    expect(text).toContain('Answer about groceries.')
    // The slot text comes from the agent's resolver, with how it was found.
    expect(text).toContain('eggs, flour, milk')
    expect(text).toContain('ref groceries @ v1')
    expect(text).toContain('1 slot member')
    // The settings are on the record, so they still read.
    expect(text).toContain('request writer version')
    expect(text).toContain('nimbus/json@1')

    // Step 0 recorded no slots, so none show there.
    openSection(container, 0, 'request')
    await settle()
    expect(rowBody(container, 'call:r1:0/request').textContent).not.toContain('eggs, flour, milk')
    expect(asked('/slots')).toBe(1)
  })

  it('shows the system section as sent when only the slots cannot be rebuilt', async () => {
    request = (stepIndex) => ({
      stepIndex,
      status: 'unavailable',
      reason: 'slot "pinned-note" reads differently now than it did at this step',
      record: RECORD,
      systemBlock: SYSTEM,
    })
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()

    const shown = rowBody(container, 'call:r1:1/request')
    // The one block is the system section, notice and all, with its marks.
    const blocks = [...shown.querySelectorAll<HTMLElement>('.blk')]
    expect(blocks.map((each) => each.dataset['region'])).toStrictEqual(['system'])
    const texts = [...(blocks[0]?.querySelectorAll('.exact') ?? [])].map((each) => each.textContent)
    expect(texts).toStrictEqual(['Answer about groceries.', NOTICE])
    expect(blocks[0]?.textContent).toContain('added by Whorl')
    // The configured prompt is not shown a second time.
    expect(shown.textContent).not.toContain('systemPrompt · as configured')
    // The slot text and messages still come from the record alone.
    expect(shown.textContent).toContain('eggs, flour, milk')
  })

  it('shows what came back under Response', () => {
    const { container } = open()
    openSection(container, 1, 'response')

    const shown = rowBody(container, 'call:r1:1/response')
    const text = shown.textContent
    // The reply is open from the start, above everything folded away.
    const reply = shown.querySelector('.payload-label')
    expect(reply?.textContent).toContain('reply')
    expect(reply?.getAttribute('aria-expanded')).toBe('true')
    const folds = [...shown.querySelectorAll('details')]
    expect(folds.map((each) => each.open)).not.toContain(true)
    const details = folds.at(-1)?.textContent
    expect(details).toContain('response details')
    expect(details).toContain('why it stopped')
    expect(details).toContain('pieces it arrived in')
    expect(details).toContain('n2')
    // The provider's token counts are under Usage and timing.
    expect(text).not.toContain('prompt_tokens')
    expect(text).toContain('whorl runs trace r1 --step 1 --conversation c1')
  })

  it('prices each usage field under Usage and timing, and says which the provider left out', () => {
    const { container } = open()
    openSection(container, 1, 'usage')

    const shown = rowBody(container, 'call:r1:1/usage')
    const rows = [...(shown.querySelector('.ptable')?.querySelectorAll('tbody tr') ?? [])].map(
      (each) => each.textContent,
    )
    expect(rows).toStrictEqual([
      'new input3000.0006002 USD / 1M',
      'input read from cache1,2000.0002400.2 USD / 1M',
      'input written to cachenot reported——',
      'output2000.0016008 USD / 1M',
    ])
    const text = shown.textContent
    // The provider's own usage object, as it sent it, stays shut at the end.
    const raw = shown.querySelector('details')
    expect(raw?.open).toBe(false)
    expect(raw?.textContent).toContain('token details')
    expect(raw?.textContent).toContain('token counts as the model provider sent them')
    expect(raw?.textContent).toContain('prompt_tokens')
    expect(text).toContain('0.002440 USD')
    expect(text).toContain('price list version')
    // The recorded name is in the hover, so a reader can still search for it.
    expect([...shown.querySelectorAll<HTMLElement>('.fact')].map((each) => each.title)).toContain(
      'The price sheet the rates and the cost came from. Recorded as priceSheetVersion.',
    )
    // 1,200 of the 1,500 tokens the request sent came from the cache.
    expect(text).toContain('80.0%')
  })

  it('says why a call has no price', () => {
    const { container } = open()
    openSection(container, 0, 'usage')
    expect(rowBody(container, 'call:r1:0/usage').textContent).toContain(
      'no price · missing-rate · input written to cache',
    )
  })

  it('splits the time under Usage and timing, retries and their waits included', () => {
    const { container } = open()
    openSection(container, 0, 'usage')

    // The prices are the first table, and the time's three follow it.
    const [, phases, retries, stepEvents] = [
      ...rowBody(container, 'call:r1:0/usage').querySelectorAll<HTMLElement>('.ptable'),
    ]
    const rows = [...(phases?.querySelectorAll('tbody tr') ?? [])].map((each) => each.textContent)
    expect(rows).toStrictEqual([
      'getting the request ready206.9%step start → request sent',
      'attempt 1, rate-limited5017.2%request sent → failed',
      'wait before attempt 210034.5%the planned wait',
      'to first token4013.8%end of the last wait → first token',
      'streaming7024.1%first token → last token',
      'after last token103.4%last token → end of the answer',
    ])
    expect(retries?.textContent).toContain('rate-limited')
    expect(retries?.textContent).toContain('429')
    // Every event of the step, with how long after the one before.
    const types = [...(stepEvents?.querySelectorAll('tbody tr') ?? [])].map(
      (each) => each.querySelectorAll('td')[2]?.textContent,
    )
    expect(types).toContain('model.request.retried')
    expect(stepEvents?.textContent).toContain('+220')
  })

  it('compares with the request before under its own row, asking for it only then', async () => {
    const { container } = open()
    openSection(container, 1, 'request')
    await settle()
    expect(asked('/steps/0/request')).toBe(0)

    openRows(container, 'call:r1:1/diff')
    await settle()
    expect(asked('/steps/0/request')).toBe(1)
    const shown = rowBody(container, 'call:r1:1/diff')
    expect(shown.textContent).toContain('the first difference is at byte')
    // The slot block is new, and the system section and the message are not.
    const changes = [...shown.querySelectorAll<HTMLElement>('.dblk')].map((each) =>
      each.className.replace('dblk dblk-', ''),
    )
    expect(changes).toStrictEqual(['same', 'added', 'same'])
    expect(shown.querySelector('.dblk-added')?.textContent).toContain(NOTE)
  })

  it('has no row to compare the first request, which has none before it', () => {
    const { container } = open()
    openRows(container, 'run:r1', 'call:r1:0')
    expect(container.querySelector('[data-row="call:r1:0/usage"]')).not.toBeNull()
    expect(container.querySelector('[data-row="call:r1:0/diff"]')).toBeNull()
  })
})

describe('a tool call', () => {
  it('opens to its arguments and result, and keeps the rest under its details', () => {
    const { container } = open()
    openRows(container, 'run:r1', 'tool:t1')
    // This record holds no text for the call, and the row says so.
    const body = rowBody(container, 'tool:t1').textContent
    expect(body).toContain('no arguments')
    expect(body).not.toContain('call id')

    openRows(container, 'tool:t1/details')
    const details = rowBody(container, 'tool:t1/details')
    expect(details.textContent).toContain('call idt1')
    expect(details.textContent).toContain('took50 ms')
    // No label is a field's name run together.
    const labels = [...details.querySelectorAll('.fact-label')].map((each) => each.textContent)
    expect(labels.filter((each) => /[a-z][A-Z]/.test(each))).toStrictEqual([])
    expect(details.textContent).toContain('whorl runs trace r1 --tool-call t1 --conversation c1')
    const types = [...details.querySelectorAll('.ptable tbody tr')].map(
      (each) => each.querySelectorAll('td')[2]?.textContent,
    )
    expect(types).toStrictEqual(['tool.call.requested', 'tool.call.started', 'tool.call.completed'])
    expect(location.hash).toContain('row=tool%3At1%2Fdetails')
  })
})

describe('a run that waits for approval', () => {
  const CALL = {
    toolCallId: 't9',
    name: 'send-note',
    arguments: {
      kind: 'inline',
      mediaType: 'application/json',
      bytes: 14,
      hash: 'sha256:09',
      tags: [],
      text: '{"to":"ada"}',
    },
    waitingFor: 'approval',
  }

  /** Opens the paused run's "waiting on" row, and collects what the form sends. */
  async function openWaiting(): Promise<{ container: HTMLElement; sent: unknown[] }> {
    const sent: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input)
        if (url.includes('/suspended')) return Promise.resolve(json({ call: CALL }))
        if (url.includes('/resume')) {
          sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : 'null'))
          return Promise.resolve(json({ status: 'completed' }))
        }
        return Promise.resolve(answer(url))
      }),
    )
    const reports = [report('r1', 100, undefined, [], { waitingOnToolCallId: 't9' })]
    const { container } = render(() => (
      <StreamWorkspace
        scope={{ conversationId: 'c1' }}
        conversationId="c1"
        tree={TREE}
        timeline={timelineOf(
          [event(1, 100, 'run.started', { runId: 'r1' })],
          [run('r1', 1)],
          undefined,
          undefined,
          { reports, hostRecords: { state: 'none' }, report: conversationReport(reports) },
        )}
        place={undefined}
      />
    ))
    openRows(container, 'run:r1', 'run:r1/waiting')
    await settle()
    return { container, sent }
  }

  it('shows the call with Approve and Decline, and sends a yes', async () => {
    const { container, sent } = await openWaiting()
    const body = rowBody(container, 'run:r1/waiting')
    expect(body.textContent).toContain('send-note')
    expect(body.textContent).toContain('{"to":"ada"}')
    expect(button(body, 'Decline')).toBeDefined()
    fireEvent.click(button(body, 'Approve'))
    await settle()
    expect(sent).toMatchObject([{ toolCallId: 't9', decision: { approved: true } }])
  })

  it('sends a no with the reason the model reads', async () => {
    const { container, sent } = await openWaiting()
    const body = rowBody(container, 'run:r1/waiting')
    const reason = body.querySelector('textarea')
    if (reason === null) throw new Error('no box for the reason')
    fireEvent.input(reason, { target: { value: 'wrong person' } })
    fireEvent.click(button(body, 'Decline'))
    await settle()
    expect(sent).toMatchObject([
      { toolCallId: 't9', decision: { approved: false, reason: 'wrong person' } },
    ])
  })
})
