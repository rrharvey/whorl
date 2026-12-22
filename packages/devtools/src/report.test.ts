import { openConversation, type ConversationWriter } from '@rharvey/whorl/conversation'
import {
  runId as toRunId,
  toolCallId as toToolCallId,
  type DurableEvent,
  type RunId,
} from '@rharvey/whorl/events'
import { eventId } from '@rharvey/whorl/events/advanced'
import type { StorageDriver } from '@rharvey/whorl/log'
import { staticPriceSheet, type HostRecord } from '@rharvey/whorl/metrics'
import { totalUp } from '@rharvey/whorl/metrics/advanced'
import {
  inlineText,
  readStream,
  resumeTurn,
  runTurn,
  CONTEXT_ASSEMBLED,
  CONTEXT_COMPACTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_STARTED,
  type TurnRequest,
} from '@rharvey/whorl/run'
import { expireSuspension } from '@rharvey/whorl/run/advanced'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { toolRegistry, type ToolResult } from '@rharvey/whorl/tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { metricsOf, type ReadStream } from './cost.js'
import {
  APPROVE,
  CLOCK,
  clockTools,
  context,
  jsonRenderer,
  PRINCIPAL,
  recordTurn,
  MODEL_SETTINGS,
  PAY,
  SCOPE,
  scriptedModel,
  SECRET_HASH_KEY,
} from './fixtures.test-support.js'
import { listRuns, type RunListing } from './runs.js'
import {
  buildRunReports,
  runReport,
  type ReportNode,
  type RunReport,
  type TimeSplit,
} from './report.js'

/** A tool handler that always answers with this text. */
const answers = (content: string) => (): Promise<ToolResult> => Promise.resolve({ content })

/** A clock that moves one millisecond each time it is read, and can be pushed ahead. */
function steppingClock(start: number): { now: () => number; skip: (ms: number) => void } {
  let at = start
  return {
    now: () => {
      at += 1
      return at
    },
    skip: (ms) => {
      at += ms
    },
  }
}

const PRICES = staticPriceSheet({
  version: 'test-1',
  prices: { 'fake/fake-model': { inputPerMillion: 1_000, outputPerMillion: 2_000 } },
  meters: { 'forecast-query': { perUnit: 0.01 } },
})

function bucketSum(time: TimeSplit): number {
  return Object.values(time.buckets).reduce((total, bucket) => total + bucket.ms, 0)
}

function children(run: RunReport): readonly ReportNode[] {
  return run.steps.flatMap((step) => step.children)
}

function toolNode(run: RunReport): Extract<ReportNode, { kind: 'tool-call' }> {
  const found = children(run).find((node) => node.kind === 'tool-call')
  if (found?.kind !== 'tool-call') throw new Error('the run made no tool call')
  return found
}

async function rowsOf(driver: StorageDriver) {
  const listings = await listRuns(driver, SCOPE)
  const streams: ReadStream[] = [
    {
      stream: { scope: 'conversation', ...SCOPE } as const,
      events: await readStream(driver, { scope: 'conversation', ...SCOPE }),
    },
  ]
  for (const listing of listings) {
    const stream = { scope: 'run', ...SCOPE, runId: listing.runId } as const
    // oxlint-disable-next-line eslint/no-await-in-loop
    streams.push({ stream, events: await readStream(driver, stream) })
  }
  return metricsOf(driver, streams, { prices: PRICES })
}

async function report(
  driver: StorageDriver,
  runId: RunId,
  options: Parameters<typeof runReport>[3] = {},
): Promise<NonNullable<Awaited<ReturnType<typeof runReport>>>> {
  const answer = await runReport(driver, SCOPE, runId, options)
  if (answer === undefined) throw new Error('no report for the run')
  return answer
}

describe('runReport', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('answers undefined for a run the conversation does not hold', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello')
    expect(await runReport(driver, SCOPE, toRunId('run_missing'))).toBeUndefined()
  })

  it('splits elapsed time into buckets that add up to it exactly', async () => {
    const clock = steppingClock(1_000_000)
    const tools = toolRegistry([
      {
        declaration: CLOCK,
        // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
        run: async (): Promise<ToolResult> => {
          clock.skip(40)
          return { content: 'noon' }
        },
      },
    ])
    const runId = await recordTurn(
      driver,
      scriptedModel([{ text: '', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] }]),
      'what time is it?',
      { now: clock.now, tools },
    )

    const { report: run } = await report(driver, runId, { prices: PRICES })
    expect(run.time.elapsedMs).toBeGreaterThan(40)
    expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
    expect(run.time.buckets.tools.ms).toBeGreaterThanOrEqual(40)
    expect(run.time.activeMs).toBe(run.time.elapsedMs)
    expect(run.time.open).toBe(false)
    expect(run.steps).toHaveLength(2)
    expect(run.signals.steps).toBe(2)
    expect(run.signals.stopReasons).toStrictEqual({ 'tool-use': 1, end: 1 })
  })

  it('times batched calls from their own starts, and counts the time the batch saved', async () => {
    const clock = steppingClock(3_000_000)
    let arrived = 0
    let release: (() => void) | undefined
    const together = new Promise<void>((resolve) => {
      release = resolve
    })
    const tools = toolRegistry([
      {
        declaration: { ...CLOCK, concurrent: true },
        run: async (): Promise<ToolResult> => {
          arrived += 1
          if (arrived === 3) release?.()
          await together
          clock.skip(30)
          return { content: 'noon' }
        },
      },
    ])
    const runId = await recordTurn(
      driver,
      scriptedModel([
        {
          text: '',
          toolCalls: [
            { id: 'call_1', name: 'clock', args: {} },
            { id: 'call_2', name: 'clock', args: {} },
            { id: 'call_3', name: 'clock', args: {} },
          ],
        },
      ]),
      'what time is it in three places?',
      { now: clock.now, tools },
    )

    const { report: run } = await report(driver, runId)
    const calls = children(run).filter((node) => node.kind === 'tool-call')
    expect(calls.map((node) => node.kind === 'tool-call' && node.batch)).toStrictEqual(
      Array.from({ length: 3 }, () => ({
        toolCallIds: ['call_1', 'call_2', 'call_3'],
        concurrency: 4,
      })),
    )
    // Every call started before the first one ended.
    const firstEnd = Math.min(...calls.map((node) => node.span.endTs ?? Infinity))
    expect(calls.every((node) => node.span.startTs < firstEnd)).toBe(true)
    expect(run.signals.toolBatches).toMatchObject({ batches: 1, calls: 3 })
    expect(run.signals.toolBatches?.savedMs).toBeGreaterThan(50)
    expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
    expect(run.time.buckets.tools.ms).toBeLessThan(
      calls.reduce((total, node) => total + (node.span.tookMs ?? 0), 0),
    )
  })

  it('files a record inside a batch under its call only when it names one', async () => {
    const clock = steppingClock(4_000_000)
    let arrived = 0
    let release: (() => void) | undefined
    const together = new Promise<void>((resolve) => {
      release = resolve
    })
    const tools = toolRegistry([
      {
        declaration: { ...CLOCK, concurrent: true },
        run: async (): Promise<ToolResult> => {
          arrived += 1
          if (arrived === 2) release?.()
          await together
          clock.skip(30)
          return { content: 'noon' }
        },
      },
    ])
    const runId = await recordTurn(
      driver,
      scriptedModel([
        {
          text: '',
          toolCalls: [
            { id: 'call_1', name: 'clock', args: {} },
            { id: 'call_2', name: 'clock', args: {} },
          ],
        },
      ]),
      'what time is it in two places?',
      { now: clock.now, tools },
    )
    const first = await report(driver, runId)
    const during = Math.max(
      ...children(first.report).flatMap((node) =>
        node.kind === 'tool-call' ? [node.span.startTs] : [],
      ),
    )
    const named: HostRecord = {
      id: 'named',
      ts: during,
      runId,
      stepIndex: 0,
      toolCallId: toToolCallId('call_2'),
      kind: 'lookup',
      label: 'named',
    }
    const unnamed: HostRecord = {
      id: 'unnamed',
      ts: during,
      runId,
      stepIndex: 0,
      kind: 'lookup',
      label: 'unnamed',
    }

    // oxlint-disable-next-line typescript/require-await -- the provider returns a promise
    const { report: run } = await report(driver, runId, {
      hostRecords: async () => [named, unnamed],
    })
    const second = children(run).find(
      (node) => node.kind === 'tool-call' && node.toolCallId === 'call_2',
    )
    expect(second?.kind === 'tool-call' && second.children.map((node) => node.kind)).toStrictEqual([
      'host-record',
    ])
    expect(
      run.loose.map((node) => (node.kind === 'host-record' ? node.record.id : node.kind)),
    ).toStrictEqual(['unnamed'])
  })

  it('times the reply check from the duration its event states', async () => {
    const clock = steppingClock(2_000_000)
    const runId = await recordTurn(driver, scriptedModel([{ text: 'sunny' }]), 'forecast?', {
      now: clock.now,
      guardrail: {
        id: 'tone',
        version: '1',
        check: () => {
          clock.skip(25)
          return { verdict: 'allow' }
        },
      },
    })

    const events = await readStream(driver, { scope: 'run', ...SCOPE, runId })
    const evaluated = events.find((event) => event.type === 'guardrail.evaluated')
    if (evaluated === undefined) throw new Error('the check wrote no event')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a guardrail.evaluated payload states its duration
    const duration = (evaluated.payload as { durationMs: number }).durationMs

    const { report: run } = await report(driver, runId)
    expect(run.time.buckets.guardrail.ms).toBe(duration)
    expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
    const check = children(run).find((node) => node.kind === 'guardrail')
    expect(check).toMatchObject({ kind: 'guardrail', guardrailId: 'tone', verdict: 'allow' })
    expect(run.signals.guardrailVerdicts).toStrictEqual({ allow: 1 })
  })

  it('shows each of several reply checks on one step, in the order they ran', async () => {
    const clock = steppingClock(2_500_000)
    const check = (id: string, ms: number) => ({
      id,
      version: '1',
      check: () => {
        clock.skip(ms)
        return { verdict: 'allow' as const }
      },
    })
    const runId = await recordTurn(driver, scriptedModel([{ text: 'sunny' }]), 'forecast?', {
      now: clock.now,
      guardrails: [check('tone', 10), check('no-links', 15)],
    })

    const { report: run } = await report(driver, runId)
    const checks = children(run).filter((node) => node.kind === 'guardrail')
    expect(checks.map((node) => node.kind === 'guardrail' && node.guardrailId)).toStrictEqual([
      'tone',
      'no-links',
    ])
    expect(run.signals.guardrailVerdicts).toStrictEqual({ allow: 2 })
    expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
  })

  it('shows what became of a retry on each check, and counts retries and fallbacks', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([{ text: 'see example.com' }, { text: 'or example.com' }]),
      'forecast?',
      {
        guardrails: [
          {
            id: 'no-links',
            version: '1',
            check: ({ text }) =>
              text.includes('example.com')
                ? {
                    verdict: 'retry',
                    note: 'Answer without a link.',
                    fallback: { verdict: 'replace', text: 'Sunny.' },
                  }
                : { verdict: 'allow' },
          },
        ],
      },
    )

    const { report: run } = await report(driver, runId)
    const checks = run.steps.flatMap((step) =>
      step.children.flatMap((node) => (node.kind === 'guardrail' ? [node] : [])),
    )
    expect(checks.map((node) => [node.verdict, node.retry])).toStrictEqual([
      ['retry', { outcome: 'retried' }],
      ['retry', { outcome: 'fallback', fallbackReason: 'limit', applied: 'replace' }],
    ])
    expect(run.signals.guardrailVerdicts).toStrictEqual({ retry: 2 })
    expect(run.signals.guardrailRetries).toStrictEqual({ retried: 1, fallbacks: 1 })
  })

  it('marks a check of a tool’s ending with the call that offered it', async () => {
    const tools = toolRegistry([
      {
        declaration: CLOCK,
        // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
        run: async (): Promise<ToolResult> => ({
          content: 'noon',
          endTurn: { text: 'It is noon.' },
        }),
      },
    ])
    const runId = await recordTurn(
      driver,
      scriptedModel([{ text: '', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] }]),
      'what time is it?',
      {
        tools,
        guardrails: [
          {
            id: 'no-links',
            version: '1',
            checksEndTurn: true,
            check: () => ({ verdict: 'allow' }),
          },
        ],
      },
    )
    const { report: run } = await report(driver, runId)
    const checks = run.steps.flatMap((step) =>
      step.children.flatMap((node) => (node.kind === 'guardrail' ? [node] : [])),
    )
    expect(checks.map((node) => [node.verdict, node.fromToolCall])).toStrictEqual([
      ['allow', 'call_1'],
    ])
  })

  it('nests three host records under one tool call, sums their cost, and counts overlaps once', async () => {
    const clock = steppingClock(3_000_000)
    const tools = toolRegistry([
      {
        declaration: CLOCK,
        // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
        run: async (): Promise<ToolResult> => {
          clock.skip(100)
          return { content: 'noon' }
        },
      },
    ])
    const runId = await recordTurn(
      driver,
      scriptedModel([{ text: '', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] }]),
      'what time is it?',
      { now: clock.now, tools },
    )
    const events = await readStream(driver, { scope: 'run', ...SCOPE, runId })
    const completed = events.find((event) => event.type === TOOL_CALL_COMPLETED)
    if (completed === undefined) throw new Error('the tool call never completed')
    const end = completed.ts

    const base = { runId, toolCallId: 'call_1' }
    const records: HostRecord[] = [
      {
        ...base,
        id: 'classify',
        kind: 'model',
        label: 'classify the request',
        ts: end - 90,
        endedTs: end - 60,
        modelUsage: {
          providerId: 'fake',
          model: 'fake-model',
          usage: { inputTokens: 100, outputTokens: 10 },
        },
      },
      {
        ...base,
        id: 'search',
        kind: 'search',
        label: 'forecast search',
        ts: end - 70,
        endedTs: end - 40,
        spend: [{ meter: 'forecast-query', quantity: 2 }],
      },
      {
        ...base,
        id: 'summary',
        kind: 'model',
        label: 'write the summary',
        ts: end - 30,
        endedTs: end - 20,
        costUsd: 0.5,
      },
    ]
    // oxlint-disable-next-line typescript/require-await -- the provider returns a promise
    const answer = await report(driver, runId, { prices: PRICES, hostRecords: async () => records })

    expect(answer.hostRecords).toStrictEqual({ state: 'read', records: 3 })
    const tool = toolNode(answer.report)
    expect(tool.children.map((node) => node.kind)).toStrictEqual([
      'host-record',
      'host-record',
      'host-record',
    ])
    // 90..40 is one stretch, overlaps counted once, and 30..20 another.
    expect(tool.outsideMs).toBe(60)
    expect(tool.ownMs).toBe((tool.span.tookMs ?? 0) - 60)

    // 100 input at 1000/M + 10 output at 2000/M, two queries at 0.01, and 0.5 stated.
    const expected = 0.1 + 0.02 + 0.02 + 0.5
    expect(tool.cost.total?.amount).toBeCloseTo(expected)
    expect(tool.cost.hostRecords).toStrictEqual({ priced: 2, stated: 1, unpriced: 0, uncosted: 0 })

    const run = answer.report
    const { parts } = run.cost
    expect(run.cost.total?.amount).toBeCloseTo(
      parts.modelCalls + parts.hostRecords + parts.hostStated + parts.subRuns,
    )
    expect(parts.hostRecords).toBeCloseTo(0.14)
    expect(parts.hostStated).toBe(0.5)
    expect(run.time.buckets.tools.hostRecordMs).toBe(60)
    expect(run.tokens.hostRecords.inputTokens).toBe(100)
    expect(run.breakdown.byHostRecordKind.map((row) => row.kind).toSorted()).toStrictEqual([
      'model',
      'search',
    ])
  })

  it('places a run beneath inside the tool call it ran in, and counts its cost once', async () => {
    const clock = steppingClock(4_000_000)
    let window: { start: number } | undefined
    const tools = toolRegistry([
      {
        declaration: CLOCK,
        // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
        run: async (): Promise<ToolResult> => {
          window = { start: clock.now() }
          clock.skip(1_000)
          return { content: 'noon' }
        },
      },
    ])
    const parent = await recordTurn(
      driver,
      scriptedModel([{ text: '', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] }]),
      'what time is it?',
      { now: clock.now, tools },
    )
    if (window === undefined) throw new Error('the tool never ran')

    // The child's clock starts inside the parent's tool call, the way a run a
    // tool set going would.
    const childClock = steppingClock(window.start + 10)
    const child = await recordTurn(driver, scriptedModel([{ text: 'summary' }]), 'summarize', {
      now: childClock.now,
      parentRunId: parent,
    })

    const { report: run } = await report(driver, parent, { prices: PRICES })
    const tool = toolNode(run)
    const nested = tool.children.find((node) => node.kind === 'sub-run')
    expect(nested?.kind === 'sub-run' ? nested.report.runId : undefined).toBe(child)
    expect(run.loose).toStrictEqual([])

    const rows = await rowsOf(driver)
    const whole = totalUp(rows, { runId: parent })
    // The root's model calls and the run beneath it add up to what the
    // metrics projection says the run cost, runs beneath included.
    expect(run.cost.parts.modelCalls + run.cost.parts.subRuns).toBeCloseTo(whole.cost?.amount ?? 0)
    expect(run.cost.total?.amount).toBeCloseTo(whole.cost?.amount ?? 0)
    expect(run.cost.parts.subRuns).toBeGreaterThan(0)
    expect(run.tokens.modelCalls.inputTokens).toBe(whole.inputTokens)
    expect(run.time.buckets.subRuns.ms).toBeGreaterThan(0)
    expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
    expect(tool.ownMs).toBe((tool.span.tookMs ?? 0) - run.time.buckets.subRuns.ms)
  })

  it('reads a run beneath that fits no step as loose, and still adds its cost', async () => {
    const clock = steppingClock(5_000_000)
    const parent = await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello', {
      now: clock.now,
    })
    await recordTurn(driver, scriptedModel([{ text: 'later' }]), 'again', {
      now: clock.now,
      parentRunId: parent,
    })

    const { report: run } = await report(driver, parent, { prices: PRICES })
    expect(run.loose.map((node) => node.kind)).toStrictEqual(['sub-run'])
    const whole = totalUp(await rowsOf(driver), { runId: parent })
    expect(run.cost.total?.amount).toBeCloseTo(whole.cost?.amount ?? 0)
  })

  it('turns the total into a floor when a model has no price', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello')
    const sheet = staticPriceSheet({ version: 'empty', prices: {} })

    const { report: run, priceSheet } = await report(driver, runId, { prices: sheet })
    expect(priceSheet).toStrictEqual({ version: 'empty', currency: 'USD' })
    expect(run.cost.complete).toBe(false)
    expect(run.cost.unpricedModelCalls).toBe(1)
    expect(run.cost.total).toBeUndefined()
  })

  it('lists a stated amount apart when there is no price sheet', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello')
    const record: HostRecord = { id: 'r', ts: 0, runId, kind: 'search', label: 'x', costUsd: 0.2 }
    // oxlint-disable-next-line typescript/require-await -- the provider returns a promise
    const { report: run } = await report(driver, runId, { hostRecords: async () => [record] })
    expect(run.cost.total).toBeUndefined()
    expect(run.cost.apart).toStrictEqual([{ currency: 'USD', amount: 0.2, records: 1 }])
    expect(run.loose.map((node) => node.kind)).toStrictEqual(['host-record'])
  })

  it('answers without records, and says so, when the provider throws', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello')
    const answer = await report(driver, runId, {
      // oxlint-disable-next-line typescript/require-await -- the provider returns a promise
      hostRecords: async () => {
        throw new Error('the records table is gone')
      },
    })
    expect(answer.hostRecords).toStrictEqual({
      state: 'failed',
      message: 'the records table is gone',
    })
    expect(answer.report.cost.hostRecords.priced).toBe(0)
  })

  /** The streams and rows `buildRunReports` takes, read from the database. */
  async function inputs(): Promise<{
    runs: { listing: RunListing; events: readonly DurableEvent[] }[]
    metrics: Awaited<ReturnType<typeof rowsOf>>
  }> {
    const listings = await listRuns(driver, SCOPE)
    const runs = []
    for (const listing of listings) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const events = await readStream(driver, { scope: 'run', ...SCOPE, runId: listing.runId })
      runs.push({ listing, events })
    }
    return { runs, metrics: await rowsOf(driver) }
  }

  it('gives an open call on a run cut off mid-handler to the tools, not to a client', async () => {
    const clock = steppingClock(8_000_000)
    const runId = await recordTurn(
      driver,
      scriptedModel([{ text: '', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] }]),
      'what time is it?',
      { now: clock.now, tools: clockTools().registry },
    )
    const { runs, metrics } = await inputs()
    const [run] = runs
    if (run === undefined) throw new Error('no run')
    // The process died while the handler ran: the stream ends at the start.
    const cut = run.events.findIndex((event) => event.type === TOOL_CALL_STARTED)
    const reports = buildRunReports({
      runs: [
        {
          listing: { ...run.listing, outcome: 'unfinished' },
          events: run.events.slice(0, cut + 1),
        },
      ],
      conversationEvents: [],
      metrics,
      hostRecords: [],
    })
    const built = reports.get(String(runId))
    if (built === undefined) throw new Error('no report')
    expect(built.waitingOnToolCallId).toBeUndefined()
    expect(built.time.buckets.clientWait.ms).toBe(0)
    expect(toolNode(built)).toMatchObject({ outcome: 'open' })
    expect(toolNode(built).fulfilledBy).toBeUndefined()
  })

  it('places a compaction under the step that names it, and counts its cost once', async () => {
    const clock = steppingClock(9_000_000)
    const parent = await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello', {
      now: clock.now,
    })
    // A summarizing run beneath, recorded after the parent on the same clock,
    // so no window of the parent holds it. Only the parent's
    // `context.compacted` can place it.
    const child = await recordTurn(driver, scriptedModel([{ text: 'summary' }]), 'summarize', {
      now: clock.now,
      parentRunId: parent,
    })
    const { runs, metrics } = await inputs()
    // The parent's stream with a `context.compacted` naming the child, just
    // before its assembly, where a compaction writes it.
    const marked = runs.find((run) => String(run.listing.runId) === String(parent))
    if (marked === undefined) throw new Error('no parent run')
    const assembled = marked.events.findIndex((event) => event.type === CONTEXT_ASSEMBLED)
    const at = marked.events[assembled]
    if (at === undefined) throw new Error('the parent assembled no context')
    const compacted: DurableEvent = {
      ...at,
      id: eventId('compacted'),
      type: CONTEXT_COMPACTED,
      payload: { substitutions: [], runId: child },
    }
    marked.events = [
      ...marked.events.slice(0, assembled),
      compacted,
      ...marked.events.slice(assembled),
    ]

    const reports = buildRunReports({
      runs,
      conversationEvents: [],
      metrics,
      hostRecords: [],
      prices: PRICES,
    })
    const built = reports.get(String(parent))
    if (built === undefined) throw new Error('no report')
    const before = built.steps[0]?.children[0]
    expect(before?.kind).toBe('before-request')
    const nested = before?.kind === 'before-request' ? before.children : []
    expect(
      nested.map((node) => (node.kind === 'sub-run' ? node.report.runId : node.kind)),
    ).toStrictEqual([child])
    expect(built.loose).toStrictEqual([])
    expect(built.signals.compactions).toBe(1)
    const whole = totalUp(metrics, { runId: parent })
    expect(built.cost.total?.amount).toBeCloseTo(whole.cost?.amount ?? 0)
  })

  describe('a call that waits on a client', () => {
    async function pausedTurn(now: () => number): Promise<{
      conversation: ConversationWriter
      request: TurnRequest
      runId: RunId
    }> {
      const conversation = await openConversation(driver, SCOPE, {
        secretHashKey: SECRET_HASH_KEY,
        principal: PRINCIPAL,
      })
      const asked = await conversation.appendMessage({
        ...context(),
        expectedHeadNodeId: conversation.head,
        role: 'user',
        parts: [inlineText('please approve')],
      })
      if (!asked.ok) throw new Error('the message did not land')
      const request: TurnRequest = {
        driver,
        conversation,
        context: { ...context(), initiator: 'system', causedBy: asked.eventId },
        renderer: jsonRenderer,
        adapter: scriptedModel([
          { text: '', toolCalls: [{ id: 'call_approve', name: 'approve', args: {} }] },
        ]),
        model: 'fake-model',
        modelSettings: MODEL_SETTINGS,
        assembly: {
          budgetLimit: 100_000,
          systemPrompt: { text: 'be terse', version: 'fixture@1' },
          tools: [APPROVE],
        },
        now,
      }
      const result = await runTurn(request)
      return { conversation, request, runId: result.runId }
    }

    it('names the waiting call while the run is paused', async () => {
      const clock = steppingClock(6_000_000)
      const { runId } = await pausedTurn(clock.now)

      const { report: run } = await report(driver, runId)
      expect(run.waitingOnToolCallId).toBe('call_approve')
      expect(run.time.open).toBe(true)
      expect(run.span.endTs).toBeUndefined()
      expect(toolNode(run).outcome).toBe('open')
    })

    it('puts the wait in its own bucket once the client answers', async () => {
      const clock = steppingClock(7_000_000)
      const { request, runId } = await pausedTurn(clock.now)
      clock.skip(5_000)
      const resumed = await resumeTurn({
        ...request,
        runId,
        toolCallId: toToolCallId('call_approve'),
        result: { content: 'approved' },
      })
      expect(resumed.status).toBe('completed')

      const { report: run } = await report(driver, runId)
      expect(run.time.buckets.clientWait.ms).toBeGreaterThanOrEqual(5_000)
      expect(run.time.activeMs).toBe(run.time.elapsedMs - run.time.buckets.clientWait.ms)
      expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
      expect(toolNode(run)).toMatchObject({ outcome: 'completed', fulfilledBy: 'client' })
      // A wait on a client is never the slowest tool.
      expect(run.signals.slowest?.kind).not.toBe('tool-call')
    })

    it('counts an expired wait as a wait on a client', async () => {
      // Expiry stamps its events with the real clock, so this run starts a
      // little before now.
      const clock = steppingClock(Date.now() - 10_000)
      const { conversation, runId } = await pausedTurn(clock.now)
      await expireSuspension({
        driver,
        conversation,
        context: context(),
        expired: {
          runId,
          toolCallId: toToolCallId('call_approve'),
          name: 'approve',
          waitedMs: 10_000,
          timeoutMs: 1_000,
          stepIndex: 0,
        },
      })

      const { report: run } = await report(driver, runId)
      expect(run.outcome).toBe('failed')
      expect(toolNode(run)).toMatchObject({ outcome: 'expired', fulfilledBy: 'client' })
      expect(run.signals.tools.expired).toBe(1)
      expect(run.time.buckets.clientWait.ms).toBeGreaterThan(0)
      expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
    })
  })

  describe('a call that waits for approval', () => {
    /** A turn that asks for a payment and then the time, paused before the payment. */
    async function pausedTurn(now: () => number): Promise<{
      conversation: ConversationWriter
      request: TurnRequest
      runId: RunId
    }> {
      const conversation = await openConversation(driver, SCOPE, {
        secretHashKey: SECRET_HASH_KEY,
        principal: PRINCIPAL,
      })
      const asked = await conversation.appendMessage({
        ...context(),
        expectedHeadNodeId: conversation.head,
        role: 'user',
        parts: [inlineText('pay the bill')],
      })
      if (!asked.ok) throw new Error('the message did not land')
      const request: TurnRequest = {
        driver,
        conversation,
        context: { ...context(), initiator: 'system', causedBy: asked.eventId },
        renderer: jsonRenderer,
        adapter: scriptedModel([
          {
            text: '',
            toolCalls: [
              { id: 'call_pay', name: PAY.name, args: { amount: 5 } },
              { id: 'call_clock', name: CLOCK.name, args: {} },
            ],
          },
        ]),
        model: 'fake-model',
        modelSettings: MODEL_SETTINGS,
        tools: toolRegistry([
          { declaration: PAY, needsApproval: true, run: answers('paid') },
          { declaration: CLOCK, run: answers('noon') },
        ]),
        assembly: {
          budgetLimit: 100_000,
          systemPrompt: { text: 'be terse', version: 'fixture@1' },
          tools: [PAY, CLOCK],
        },
        now,
      }
      const result = await runTurn(request)
      expect(result.status).toBe('suspended')
      return { conversation, request, runId: result.runId }
    }

    function toolNamed(run: RunReport, name: string) {
      const found = children(run).find((node) => node.kind === 'tool-call' && node.name === name)
      if (found?.kind !== 'tool-call') throw new Error(`the run never asked for ${name}`)
      return found
    }

    it('names the waiting call, though it has not started', async () => {
      const { runId } = await pausedTurn(steppingClock(6_000_000).now)

      const { report: run } = await report(driver, runId)
      expect(run.waitingOnToolCallId).toBe('call_pay')
      expect(run.time.open).toBe(true)
      expect(toolNamed(run, PAY.name).outcome).toBe('open')
      // A person decides, and then the tool answers. The client never does.
      expect(toolNamed(run, PAY.name).fulfilledBy).toBeUndefined()
      // Neither call has started, so no handler has taken any time.
      expect(run.time.buckets.tools.ms).toBe(0)
      expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
    })

    it.each([
      { approved: true, outcome: 'completed' },
      { approved: false, outcome: 'denied' },
    ])('counts the wait apart from active time when approved is $approved', async (decided) => {
      const clock = steppingClock(7_000_000)
      const { request, runId } = await pausedTurn(clock.now)
      clock.skip(5_000)
      const resumed = await resumeTurn({
        ...request,
        runId,
        toolCallId: toToolCallId('call_pay'),
        decision: { approved: decided.approved },
      })
      expect(resumed.status).toBe('completed')

      const { report: run } = await report(driver, runId)
      expect(run.waitingOnToolCallId).toBeUndefined()
      expect(toolNamed(run, PAY.name).outcome).toBe(decided.outcome)
      expect(toolNamed(run, CLOCK.name).outcome).toBe('completed')
      expect(run.time.buckets.clientWait.ms).toBeGreaterThanOrEqual(5_000)
      expect(run.time.activeMs).toBeLessThan(5_000)
      expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
    })

    it('counts a wait that expired as waiting, and no longer names the call', async () => {
      // Expiry stamps its events with the real clock, so this run starts a
      // little before now.
      const { conversation, runId } = await pausedTurn(steppingClock(Date.now() - 10_000).now)
      await expireSuspension({
        driver,
        conversation,
        context: context(),
        expired: {
          runId,
          toolCallId: toToolCallId('call_pay'),
          name: PAY.name,
          waitedMs: 10_000,
          timeoutMs: 1_000,
          stepIndex: 0,
        },
      })

      const { report: run } = await report(driver, runId)
      expect(run.waitingOnToolCallId).toBeUndefined()
      expect(toolNamed(run, PAY.name).outcome).toBe('expired')
      expect(run.time.buckets.clientWait.ms).toBeGreaterThan(5_000)
      expect(run.time.buckets.tools.ms).toBe(0)
      expect(bucketSum(run.time)).toBe(run.time.elapsedMs)
    })
  })
})
