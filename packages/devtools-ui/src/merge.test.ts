import type { ConversationTimeline, TimelineEvent, TimelineRun } from '@rrharvey/whorl-devtools'
import { describe, expect, it } from 'vitest'
import { event, run } from './fixtures.test-support.js'
import { mergeTimeline } from './merge.js'

const said = (seq: number, ts: number, runId?: string): TimelineEvent =>
  event(seq, ts, 'message.appended', runId === undefined ? {} : { runId })

const timeline = (
  events: readonly TimelineEvent[],
  runs: readonly TimelineRun[] = [],
): ConversationTimeline => ({ events, runs })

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

  it('orders runs the way the server numbered them', () => {
    const merged = mergeTimeline(timeline([], [run('r2', 2)]), { runs: [run('r1', 1)] })
    expect(merged.runs.map((each) => each.runId)).toEqual(['r1', 'r2'])
  })
})
