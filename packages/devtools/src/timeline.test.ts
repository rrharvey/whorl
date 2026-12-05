import type { RunId } from '@rrharvey/whorl-events'
import {
  staticPriceSheet,
  type HostRecord,
  type HostRecordsProvider,
} from '@rrharvey/whorl-metrics'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clockTools, recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'
import { conversationCost, runCost } from './cost.js'
import { runReport, type ReportNode, type RunReport } from './report.js'
import { conversationTimeline } from './timeline.js'

describe('conversationTimeline', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('merges the conversation stream and the run streams into one ordered list', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const timeline = await conversationTimeline(driver, SCOPE)
    const types = timeline.events.map((event) => event.type)
    expect(types[0]).toBe('message.appended') // the user's message opens the record
    expect(types).toContain('run.started')
    expect(types).toContain('context.assembled')
    expect(types.filter((type) => type === 'message.appended')).toHaveLength(2)

    const ordered = timeline.events.every(
      (event, index) => index === 0 || (timeline.events[index - 1]?.ts ?? 0) <= event.ts,
    )
    expect(ordered).toBe(true)
    expect(timeline.events.filter((event) => event.runId === runId).length).toBeGreaterThan(0)
  })

  it('stamps a message event with the node it appended and that node’s parent', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const messages = (await conversationTimeline(driver, SCOPE)).events.filter(
      (event) => event.type === 'message.appended',
    )
    expect(messages[0]?.role).toBe('user')
    expect(messages[0]?.parentNodeId).toBeUndefined()
    expect(messages[1]?.role).toBe('assistant')
    expect(messages[1]?.parentNodeId).toBe(messages[0]?.nodeId)
  })

  it('reports each run with the message it read from and what it did', async () => {
    const { registry } = clockTools()
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'tc_1', name: 'clock', args: {} }] },
        { text: 'it is noon' },
      ]),
      'what time is it',
      { tools: registry },
    )

    const timeline = await conversationTimeline(driver, SCOPE)
    const run = timeline.runs.find((candidate) => candidate.runId === runId)
    expect(run?.outcome).toBe('completed')
    expect(run?.stepCount).toBe(2)
    expect(run?.modelCalls).toBe(2)
    expect(run?.toolCalls).toBe(1)

    // The run read from the user's message, which is the head it assembled on.
    const firstMessage = timeline.events.find((event) => event.type === 'message.appended')
    expect(run?.headNodeId).toBe(firstMessage?.nodeId)
  })

  it('ties a message a run wrote back to that run', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const messages = (await conversationTimeline(driver, SCOPE)).events.filter(
      (event) => event.type === 'message.appended',
    )
    // The person typed the first one; the run wrote the second.
    expect(messages[0]?.causedByRunId).toBeUndefined()
    expect(messages[1]?.causedByRunId).toBe(runId)
    expect(messages[1]?.runId).toBeUndefined()
  })

  it('stamps a message a run wrote with the step that wrote it', async () => {
    const { registry } = clockTools()
    await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'tc_1', name: 'clock', args: {} }] },
        { text: 'it is noon' },
      ]),
      'what time is it',
      { tools: registry },
    )

    const messages = (await conversationTimeline(driver, SCOPE)).events.filter(
      (event) => event.type === 'message.appended',
    )
    // The person's message belongs to no step. The first reply and the tool's
    // result came from step 0, and the final reply from step 1.
    expect(messages.map((event) => [event.role, event.stepIndex])).toStrictEqual([
      ['user', undefined],
      ['assistant', 0],
      ['tool', 0],
      ['assistant', 1],
    ])
  })

  it('numbers the runs from 1, in the order they were recorded', async () => {
    const first = await recordTurn(driver, scriptedModel([{ text: 'one' }]), 'hello')
    const second = await recordTurn(driver, scriptedModel([{ text: 'two' }]), 'again')

    const { runs } = await conversationTimeline(driver, SCOPE)
    expect(runs.map((run) => run.sequence)).toEqual([1, 2])
    expect(runs.find((run) => run.runId === first)?.sequence).toBe(1)
    expect(runs.find((run) => run.runId === second)?.sequence).toBe(2)
  })

  it('is empty for a conversation nothing was ever written to', async () => {
    const timeline = await conversationTimeline(driver, SCOPE)
    expect(timeline.events).toEqual([])
    expect(timeline.runs).toEqual([])
    expect(timeline.metrics.modelCalls).toBe(0)
    expect(timeline.metrics.cost).toBeUndefined()
  })

  it('carries each run’s spend and the conversation’s, unpriced with no sheet', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const timeline = await conversationTimeline(driver, SCOPE)
    const run = timeline.runs.find((each) => each.runId === runId)
    expect(run?.metrics.inputTokens).toBe(10)
    expect(run?.metrics.outputTokens).toBe(5)
    expect(run?.metrics.cost).toBeUndefined()
    expect(run?.metrics.unpriced).toBe(1)
    expect(timeline.metrics.unpriced).toBe(1)
  })

  it('prices each run the same as the cost routes do', async () => {
    const first = await recordTurn(driver, scriptedModel([{ text: 'one' }]), 'hello')
    const second = await recordTurn(driver, scriptedModel([{ text: 'two' }]), 'again')
    const prices = staticPriceSheet({
      version: 'test@1',
      prices: { 'fake/fake-model': { inputPerMillion: 1, outputPerMillion: 2 } },
    })

    const timeline = await conversationTimeline(driver, SCOPE, { prices })
    const reports = await Promise.all(
      [first, second].map((runId) => runCost(driver, SCOPE, runId, { prices })),
    )
    for (const [index, runId] of [first, second].entries()) {
      const run = timeline.runs.find((each) => each.runId === runId)
      expect(run?.metrics).toEqual(reports[index]?.totals)
      expect(run?.metrics.cost?.amount).toBeGreaterThan(0)
    }
    expect(timeline.metrics).toEqual((await conversationCost(driver, SCOPE, { prices })).totals)
  })

  it('prices each model call on its own, with the rates the sheet used', async () => {
    const { registry } = clockTools()
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'tc_1', name: 'clock', args: {} }] },
        { text: 'it is noon' },
      ]),
      'what time is it',
      { tools: registry },
    )
    const rates = { inputPerMillion: 1, outputPerMillion: 2 }
    const prices = staticPriceSheet({ version: 'test@1', prices: { 'fake/fake-model': rates } })

    const timeline = await conversationTimeline(driver, SCOPE, { prices })
    expect(timeline.priceSheet).toStrictEqual({ version: 'test@1', currency: 'USD' })
    expect(timeline.calls).toHaveLength(2)
    for (const call of timeline.calls) {
      expect(call.runId).toBe(runId)
      expect(call.usage).toStrictEqual({ inputTokens: 10, outputTokens: 5 })
      expect(call.rates).toStrictEqual(rates)
      expect(call.cost).toMatchObject({
        state: 'priced',
        priceSheetVersion: 'test@1',
        breakdown: { input: 0.00001, output: 0.00001 },
      })
      // `runId` and `seq` name the event that closed the call.
      const closed = timeline.events.find(
        (event) => event.runId === call.runId && event.seq === call.seq,
      )
      expect(closed?.type).toBe('model.response.completed')
    }
    // The calls add up to what the run is reported to have cost.
    const run = timeline.runs.find((each) => each.runId === runId)
    const summed = timeline.calls.reduce(
      (sum, call) => sum + (call.cost.state === 'priced' ? call.cost.amount : 0),
      0,
    )
    expect(run?.metrics.cost?.amount).toBeCloseTo(summed, 12)
  })

  it('reports a call as unpriced, with no rates, when there is no price sheet', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const timeline = await conversationTimeline(driver, SCOPE)
    expect(timeline.priceSheet).toBeUndefined()
    expect(timeline.calls).toHaveLength(1)
    expect(timeline.calls[0]?.cost).toStrictEqual({ state: 'unpriced', reason: 'no-price-sheet' })
    expect(timeline.calls[0]?.rates).toBeUndefined()
  })
})

/** The ids of the runs directly beneath a report, wherever in it they sit. */
function subRunsOf(report: RunReport | undefined): readonly RunId[] {
  if (report === undefined) return []
  const found: RunId[] = []
  const walk = (nodes: readonly ReportNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'sub-run') found.push(node.report.runId)
      else if ('children' in node) walk(node.children)
    }
  }
  walk([...report.steps.flatMap((step) => step.children), ...report.loose])
  return found
}

describe('conversationTimeline reports', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  const prices = staticPriceSheet({
    version: 'test@1',
    prices: { 'fake/fake-model': { inputPerMillion: 1_000, outputPerMillion: 2_000 } },
    meters: { 'forecast-query': { perUnit: 0.01 } },
  })

  /**
   * Two runs no other run started, one of them with a run beneath it, and a
   * provider that answers only for the runs it is asked about.
   */
  async function threeRuns(): Promise<{
    readonly parent: RunId
    readonly child: RunId
    readonly other: RunId
    readonly provider: HostRecordsProvider
  }> {
    const { registry } = clockTools()
    const parent = await recordTurn(
      driver,
      scriptedModel([
        { text: '', toolCalls: [{ id: 'tc_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it',
      { tools: registry },
    )
    const child = await recordTurn(driver, scriptedModel([{ text: 'summary' }]), 'summarize', {
      parentRunId: parent,
    })
    const other = await recordTurn(driver, scriptedModel([{ text: 'two' }]), 'again')
    const at = Date.now()
    const records: HostRecord[] = [
      {
        id: 'stated',
        runId: parent,
        toolCallId: 'tc_1',
        kind: 'search',
        label: 'map tile',
        ts: at,
        endedTs: at + 1,
        costUsd: 0.5,
      },
      {
        id: 'metered',
        runId: other,
        kind: 'search',
        label: 'forecast search',
        ts: at,
        endedTs: at + 1,
        spend: [{ meter: 'forecast-query', quantity: 3 }],
      },
    ]
    // oxlint-disable-next-line typescript/require-await -- the provider returns a promise
    const provider: HostRecordsProvider = async (_scope, runIds) =>
      records.filter((record) => runIds.map(String).includes(String(record.runId)))
    return { parent, child, other, provider }
  }

  it('answers with one report per run no other run started', async () => {
    const { parent, child, other, provider } = await threeRuns()
    const timeline = await conversationTimeline(driver, SCOPE, { prices, hostRecords: provider })

    expect(timeline.reports?.map((report) => report.runId)).toStrictEqual([parent, other])
    expect(timeline.hostRecords).toStrictEqual({ state: 'read', records: 2 })
    // The run beneath is in the parent's report. With the real clock it can
    // start in the same millisecond as the parent's last step, which places it
    // in that step. Otherwise it is loose. Either place is right.
    expect(subRunsOf(timeline.reports?.[0])).toStrictEqual([child])
  })

  it('adds the root reports up to every model call plus the host records', async () => {
    const { provider } = await threeRuns()
    const timeline = await conversationTimeline(driver, SCOPE, { prices, hostRecords: provider })

    const roots = (timeline.reports ?? []).reduce(
      (sum, report) => sum + (report.cost.total?.amount ?? 0),
      0,
    )
    const models = (await conversationCost(driver, SCOPE, { prices })).totals.cost?.amount ?? 0
    // The stated half dollar, and three forecast queries at a cent each.
    expect(roots).toBeCloseTo(models + 0.5 + 0.03, 12)
    expect(timeline.reports?.every((report) => report.cost.complete)).toBe(true)
  })

  it('carries the same report the run route answers with', async () => {
    const { parent, other, provider } = await threeRuns()
    const timeline = await conversationTimeline(driver, SCOPE, { prices, hostRecords: provider })

    for (const [index, runId] of [parent, other].entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- two runs, read in turn
      const answer = await runReport(driver, SCOPE, runId, { prices, hostRecords: provider })
      expect(timeline.reports?.[index]).toStrictEqual(answer?.report)
    }
  })

  it('still answers, without records, when the provider throws', async () => {
    await threeRuns()
    const timeline = await conversationTimeline(driver, SCOPE, {
      prices,
      // oxlint-disable-next-line typescript/require-await -- the provider returns a promise
      hostRecords: async () => {
        throw new Error('records table is gone')
      },
    })

    expect(timeline.hostRecords).toStrictEqual({
      state: 'failed',
      message: 'records table is gone',
    })
    expect(timeline.reports).toHaveLength(2)
    expect(timeline.reports?.every((report) => report.cost.hostRecords.stated === 0)).toBe(true)
  })

  it('says no records were asked for when there is no provider', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello')
    const timeline = await conversationTimeline(driver, SCOPE)
    expect(timeline.hostRecords).toStrictEqual({ state: 'none' })
    expect(timeline.reports).toHaveLength(1)
  })
})
