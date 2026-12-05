import type { RunId } from '@rrharvey/whorl-events'
import {
  staticPriceSheet,
  type HostRecord,
  type HostRecordsProvider,
} from '@rrharvey/whorl-metrics'
import { readStream } from '@rrharvey/whorl-run'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { metricsOf, type ReadStream } from './cost.js'
import { clockTools, recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'
import {
  buildRunReports,
  conversationReport,
  rootReports,
  runReport,
  summarizeConversation,
  type CostRollup,
  type ReportRunInput,
} from './report.js'
import { listRuns } from './runs.js'
import { conversationTimeline } from './timeline.js'

const PRICES = staticPriceSheet({
  version: 'test@1',
  prices: { 'fake/fake-model': { inputPerMillion: 1_000, outputPerMillion: 2_000 } },
  meters: { 'forecast-query': { perUnit: 0.01 } },
})

function partsOf(cost: CostRollup): number {
  return cost.parts.modelCalls + cost.parts.hostRecords + cost.parts.hostStated + cost.parts.subRuns
}

/** A provider that answers only for the runs it is asked about. */
function providerOf(records: readonly HostRecord[]): HostRecordsProvider {
  // oxlint-disable-next-line typescript/require-await -- the provider returns a promise
  return async (_scope, runIds) =>
    records.filter((record) => runIds.map(String).includes(String(record.runId)))
}

describe('conversationReport', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  /**
   * A run with a tool call and a run beneath it, then a second run no other
   * run started. The run beneath starts between the two, so the second run is
   * the third to start.
   */
  async function threeRuns(): Promise<{
    readonly parent: RunId
    readonly child: RunId
    readonly other: RunId
    readonly records: readonly HostRecord[]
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
        endedTs: at + 4,
        costUsd: 0.5,
      },
      {
        id: 'metered',
        runId: other,
        kind: 'search',
        label: 'forecast search',
        ts: at,
        endedTs: at + 6,
        spend: [{ meter: 'forecast-query', quantity: 3 }],
      },
    ]
    return { parent, child, other, records }
  }

  it('has a row for each run no other run started, numbered as the timeline numbers them', async () => {
    const { parent, child, other, records } = await threeRuns()
    const report = await conversationReport(driver, SCOPE, {
      prices: PRICES,
      hostRecords: providerOf(records),
    })
    const timeline = await conversationTimeline(driver, SCOPE)

    expect(report.runs.map((row) => row.runId)).toStrictEqual([parent, other])
    const numbered = new Map(timeline.runs.map((run) => [String(run.runId), run.sequence]))
    expect(report.runs.map((row) => row.sequence)).toStrictEqual([
      numbered.get(String(parent)),
      numbered.get(String(other)),
    ])
    // The run beneath started second, so the second row is run 3.
    expect(numbered.get(String(child))).toBe(2)
    expect(report.runs.map((row) => row.sequence)).toStrictEqual([1, 3])
  })

  it('adds every row up, the run beneath and the host records included, with parts that say where', async () => {
    const { child, records } = await threeRuns()
    const report = await conversationReport(driver, SCOPE, {
      prices: PRICES,
      hostRecords: providerOf(records),
    })

    const rowTotal = report.runs.reduce((sum, row) => sum + (row.cost.total?.amount ?? 0), 0)
    expect(report.cost.total?.amount).toBeCloseTo(rowTotal, 12)
    expect(report.cost.total?.currency).toBe('USD')
    expect(report.cost.total?.priceSheetVersions).toStrictEqual(['test@1'])
    expect(partsOf(report.cost)).toBeCloseTo(report.cost.total?.amount ?? -1, 12)
    // The parts keep their kinds. Nothing is lumped into the runs beneath.
    expect(report.cost.parts.hostStated).toBeCloseTo(0.5, 12)
    expect(report.cost.parts.hostRecords).toBeCloseTo(0.03, 12)
    expect(report.cost.parts.modelCalls).toBeGreaterThan(0)
    const childReport = await runReport(driver, SCOPE, child, { prices: PRICES })
    expect(report.cost.parts.subRuns).toBeCloseTo(childReport?.report.cost.total?.amount ?? -1, 12)
    expect(report.runs.some((row) => row.runId === child)).toBe(false)
    expect(report.cost.hostRecords).toStrictEqual({
      priced: 1,
      stated: 1,
      unpriced: 0,
      uncosted: 0,
    })
    expect(report.cost.complete).toBe(true)
    expect(report.hostRecords).toStrictEqual({ state: 'read', records: 2 })
    expect(report.priceSheet).toStrictEqual({ version: 'test@1', currency: 'USD' })

    const byKind = report.breakdown.byHostRecordKind.find((row) => row.kind === 'search')
    expect(byKind?.records).toBe(2)
    expect(byKind?.ms).toBe(10)
    expect(byKind?.amount).toBeCloseTo(0.53, 12)
    const clock = report.breakdown.byTool.find((row) => row.name === 'clock')
    expect(clock).toMatchObject({ calls: 1, hostRecords: 1 })
    const runModels = report.breakdown.byModel.filter((row) => row.source === 'run')
    // Four model calls: two in the first run, one beneath it, one in the last.
    expect(runModels.reduce((sum, row) => sum + row.calls, 0)).toBe(4)
  })

  it('adds the rows up for its times, and spans every stream for the wall clock', async () => {
    await threeRuns()
    const report = await conversationReport(driver, SCOPE, { prices: PRICES })

    expect(report.runMs).toBe(report.runs.reduce((sum, row) => sum + row.elapsedMs, 0))
    expect(report.activeMs).toBe(report.runs.reduce((sum, row) => sum + row.activeMs, 0))
    const conversation = await readStream(driver, { scope: 'conversation', ...SCOPE })
    const runs = await listRuns(driver, SCOPE)
    const ends = [conversation[0]?.ts, conversation.at(-1)?.ts]
    for (const listing of runs) ends.push(listing.startedAt, listing.endedAt)
    const known = ends.filter((ts): ts is number => ts !== undefined)
    expect(report.wallMs).toBe(Math.max(...known) - Math.min(...known))
    // The first message lands before the first run starts.
    expect(conversation[0]?.ts).toBeLessThanOrEqual(runs[0]?.startedAt ?? 0)
  })

  it('is the same object the timeline carries', async () => {
    const { records } = await threeRuns()
    const options = { prices: PRICES, hostRecords: providerOf(records) }
    const report = await conversationReport(driver, SCOPE, options)
    const timeline = await conversationTimeline(driver, SCOPE, options)
    expect(timeline.report).toStrictEqual(report)
  })

  it('is a floor when one row is', async () => {
    const { other, records } = await threeRuns()
    const unpriced: HostRecord = {
      id: 'unknown-meter',
      runId: other,
      kind: 'search',
      label: 'a meter the sheet does not know',
      ts: 0,
      spend: [{ meter: 'tile-render', quantity: 1 }],
    }
    const report = await conversationReport(driver, SCOPE, {
      prices: PRICES,
      hostRecords: providerOf([...records, unpriced]),
    })
    expect(report.runs.map((row) => row.cost.complete)).toStrictEqual([true, false])
    expect(report.cost.complete).toBe(false)
    expect(report.cost.hostRecords.unpriced).toBe(1)
    expect(report.cost.total).toBeDefined()
  })

  it('keeps stated amounts apart, merged across rows, when there is no price sheet', async () => {
    const { records } = await threeRuns()
    const stated = records.map(
      (record): HostRecord => ({
        id: record.id,
        runId: record.runId,
        kind: record.kind,
        label: record.label,
        ts: record.ts,
        costUsd: 0.25,
      }),
    )
    const report = await conversationReport(driver, SCOPE, { hostRecords: providerOf(stated) })
    expect(report.cost.total).toBeUndefined()
    expect(report.cost.apart).toStrictEqual([{ currency: 'USD', amount: 0.5, records: 2 }])
    expect(report.cost.complete).toBe(false)
    expect(report.priceSheet).toBeUndefined()
  })

  it('still answers, without records, when the provider throws', async () => {
    await threeRuns()
    const report = await conversationReport(driver, SCOPE, {
      prices: PRICES,
      // oxlint-disable-next-line typescript/require-await -- the provider returns a promise
      hostRecords: async () => {
        throw new Error('records table is gone')
      },
    })
    expect(report.hostRecords).toStrictEqual({ state: 'failed', message: 'records table is gone' })
    expect(report.runs).toHaveLength(2)
    expect(report.cost.hostRecords.stated).toBe(0)
  })

  it('is empty for a conversation with no runs', async () => {
    const report = await conversationReport(driver, SCOPE, { prices: PRICES })
    expect(report).toMatchObject({
      runs: [],
      wallMs: 0,
      runMs: 0,
      activeMs: 0,
      cost: { complete: true, apart: [] },
      breakdown: { byModel: [], byTool: [], byHostRecordKind: [] },
      hostRecords: { state: 'none' },
    })
    expect(report.cost.total).toBeUndefined()
  })

  it('counts a run that names itself as its parent once', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello')
    const [listing] = await listRuns(driver, SCOPE)
    if (listing === undefined) throw new Error('no run listed')
    const stream = { scope: 'run', ...SCOPE, runId } as const
    const events = await readStream(driver, stream)
    const runs: ReportRunInput[] = [{ listing: { ...listing, parentRunId: runId }, events }]
    const streams: ReadStream[] = [{ stream, events }]
    const metrics = await metricsOf(driver, streams, { prices: PRICES })
    const conversationEvents = await readStream(driver, { scope: 'conversation', ...SCOPE })
    const roots = rootReports(
      runs,
      buildRunReports({ runs, conversationEvents, metrics, hostRecords: [], prices: PRICES }),
    )
    const report = summarizeConversation({
      runs,
      conversationEvents,
      roots,
      hostRecords: { state: 'none' },
      prices: PRICES,
    })

    const alone = await runReport(driver, SCOPE, runId, { prices: PRICES })
    expect(report.runs).toHaveLength(1)
    expect(roots[0]?.loose).toStrictEqual([])
    expect(report.cost.total?.amount).toBeCloseTo(alone?.report.cost.total?.amount ?? -1, 12)
  })
})
