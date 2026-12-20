import type { TimelineRun } from '../../dist/index.js'
import type { ConversationTimeline, TimelineEvent } from '../../dist/advanced.js'
import { describe, expect, it } from 'vitest'
import { conversationReport, event, metrics, report, rollup, run } from './fixtures.test-support.js'
import { mergeTimeline } from './merge.js'

const said = (seq: number, ts: number, runId?: string): TimelineEvent =>
  event(seq, ts, 'message.appended', runId === undefined ? {} : { runId })

const timeline = (
  events: readonly TimelineEvent[],
  runs: readonly TimelineRun[] = [],
): ConversationTimeline => ({ events, runs, metrics: metrics(), calls: [] })

describe('mergeTimeline', () => {
  it('appends what is new', () => {
    const merged = mergeTimeline(timeline([said(1, 100)]), { events: [said(2, 200)] })
    expect(merged.events.map((each) => each.seq)).toEqual([1, 2])
  })

  it('keeps the object an event already had, so the rail holding it survives', () => {
    const held = said(1, 100)
    const merged = mergeTimeline(timeline([held]), { events: [said(1, 100), said(2, 200)] })
    expect(merged.events[0]).toBe(held)
  })

  it('changes nothing at all when the batch is all old news', () => {
    const before = timeline([said(1, 100)], [run('r1', 1)])
    const merged = mergeTimeline(before, { events: [said(1, 100)], runs: [run('r1', 1)] })
    expect(merged).toBe(before)
  })

  it('tells apart the same seq in two runs', () => {
    const merged = mergeTimeline(timeline([said(1, 100, 'r1')]), { events: [said(1, 150, 'r2')] })
    expect(merged.events).toHaveLength(2)
  })

  it('sorts an event that arrives late but happened early into its place', () => {
    const merged = mergeTimeline(timeline([said(1, 100), said(3, 300)]), {
      events: [said(2, 200)],
    })
    expect(merged.events.map((each) => each.ts)).toEqual([100, 200, 300])
  })

  it('puts the conversation before a run when they share a millisecond', () => {
    const merged = mergeTimeline(timeline([]), { events: [said(5, 100, 'r1'), said(1, 100)] })
    expect(merged.events.map((each) => each.runId)).toEqual([undefined, 'r1'])
  })

  it('lets a run that has ended replace the one that was still going', () => {
    const merged = mergeTimeline(timeline([], [run('r1', 1, 'running')]), {
      runs: [run('r1', 1, 'succeeded')],
    })
    expect(merged.runs).toEqual([run('r1', 1, 'succeeded')])
  })

  it('takes a run whose spend grew, and keeps one whose spend did not', () => {
    const before = timeline([], [run('r1', 1, 'running', { inputTokens: 10 })])
    expect(mergeTimeline(before, { runs: [run('r1', 1, 'running', { inputTokens: 10 })] })).toBe(
      before,
    )
    const merged = mergeTimeline(before, { runs: [run('r1', 1, 'running', { inputTokens: 20 })] })
    expect(merged.runs[0]?.metrics.inputTokens).toBe(20)
  })

  it('takes the conversation total when it moved, and keeps it when it did not', () => {
    const before = timeline([])
    expect(mergeTimeline(before, { metrics: metrics() })).toBe(before)
    const spent = metrics({ cost: { currency: 'USD', amount: 0.5, priceSheetVersions: ['v1'] } })
    expect(mergeTimeline(before, { metrics: spent }).metrics).toBe(spent)
  })

  it('orders runs the way the server numbered them', () => {
    const merged = mergeTimeline(timeline([], [run('r2', 2)]), { runs: [run('r1', 1)] })
    expect(merged.runs.map((each) => each.runId)).toEqual(['r1', 'r2'])
  })

  it('takes the newer list of priced calls, and keeps the held one when nothing changed', () => {
    const priced = {
      runId: run('r1', 1).runId,
      seq: 4,
      cost: { state: 'unpriced', reason: 'no-price-sheet' },
    } as const
    const before = timeline([said(1, 100)])
    const grown = mergeTimeline(before, { calls: [priced] })
    expect(grown.calls).toEqual([priced])
    // The same list again is old news, so the object on screen stays.
    expect(mergeTimeline(grown, { calls: [{ ...priced }] })).toBe(grown)
  })

  it('keeps the reports when a batch brings new events and the same reports', () => {
    const reports = [report('r1', 0, 10, [], { cost: rollup({ amount: 0.5 }) })]
    const before: ConversationTimeline = { ...timeline([said(1, 100)]), reports }
    const merged = mergeTimeline(before, {
      events: [said(1, 100), said(2, 200)],
      reports: [report('r1', 0, 10, [], { cost: rollup({ amount: 0.5 }) })],
      hostRecords: { state: 'read', records: 0 },
    })
    expect(merged.events).toHaveLength(2)
    expect(merged.reports).toBe(reports)
    expect(merged.hostRecords).toStrictEqual({ state: 'read', records: 0 })
  })

  it('takes a changed report even when no event is new', () => {
    const before: ConversationTimeline = {
      ...timeline([said(1, 100)]),
      reports: [report('r1', 0, 10, [], { cost: rollup({ amount: 0.5 }) })],
    }
    const changed = [report('r1', 0, 10, [], { cost: rollup({ amount: 0.75 }) })]
    const merged = mergeTimeline(before, { events: [said(1, 100)], reports: changed })
    expect(merged).not.toBe(before)
    expect(merged.reports).toBe(changed)
  })

  it('takes a changed conversation report even when nothing else moved', () => {
    const reports = [report('r1', 0, 10, [], { cost: rollup({ amount: 0.5 }) })]
    const before: ConversationTimeline = {
      ...timeline([said(1, 100)]),
      reports,
      report: conversationReport(reports),
    }
    const changed = conversationReport(reports, { wallMs: 99 })
    const merged = mergeTimeline(before, { events: [said(1, 100)], reports, report: changed })
    expect(merged).not.toBe(before)
    expect(merged.report).toBe(changed)

    const same = mergeTimeline(merged, {
      events: [said(1, 100)],
      reports,
      report: conversationReport(reports, { wallMs: 99 }),
    })
    expect(same).toBe(merged)
  })

  it('changes nothing when the reports and the read state are the same', () => {
    const before: ConversationTimeline = {
      ...timeline([said(1, 100)]),
      reports: [report('r1', 0, 10, [])],
      hostRecords: { state: 'none' },
    }
    const merged = mergeTimeline(before, {
      events: [said(1, 100)],
      reports: [report('r1', 0, 10, [])],
      hostRecords: { state: 'none' },
    })
    expect(merged).toBe(before)
  })
})
