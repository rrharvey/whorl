import { describe, expect, it } from 'vitest'
import { type LayoutEvent, layoutStream, type LayoutRun, rowShows } from './stream-layout.js'
import type { StreamItem } from './stream.js'

const at = (ts: number, type: string, extra: Partial<LayoutEvent> = {}): LayoutEvent => ({
  seq: ts,
  ts,
  type,
  payload: {},
  ...extra,
})
const rows = (events: readonly LayoutEvent[]): readonly StreamItem<LayoutEvent>[] =>
  events.map((event) => ({ kind: 'event', event }))

const RUNS = new Map<string, LayoutRun>([
  ['r1', {}],
  ['r2', { parentRunId: 'r1' }],
])
const all = () => true
const none: ReadonlySet<string> = new Set()
const r1 = { runId: 'r1' }
const layout = (
  events: readonly LayoutEvent[],
  passes: (event: LayoutEvent) => boolean = all,
  shut = none,
) => layoutStream(rows(events), RUNS, passes, shut)

const turn = [
  at(100, 'message.appended'),
  at(200, 'run.started', r1),
  at(204, 'step.started', { ...r1, stepIndex: 0 }),
  at(209, 'model.request.started', { ...r1, stepIndex: 0 }),
  at(300, 'message.appended', { causedByRunId: 'r1', stepIndex: 0 }),
  at(301, 'step.started', { ...r1, stepIndex: 1 }),
  at(400, 'run.completed', { ...r1, stepIndex: 1 }),
]

describe('layoutStream', () => {
  it('puts a heading over a run and over each step, once', () => {
    const laid = layout(turn)
    expect(laid.map((row) => row.run?.runId)).toEqual([
      undefined,
      'r1',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    expect(laid.map((row) => row.step)).toEqual([
      undefined,
      undefined,
      0,
      undefined,
      undefined,
      1,
      undefined,
    ])
  })

  it('counts each time from the start of its own run, and gives none outside one', () => {
    expect(layout(turn).map((row) => row.sinceRun)).toEqual([undefined, 0, 4, 9, 100, 101, 200])
  })

  it('gives no heading to a run or a step with nothing on show', () => {
    const laid = layout(turn, (event) => event.type === 'message.appended')
    expect(laid.map((row) => row.shown)).toEqual([true, false, false, false, true, false, false])
    expect(laid[4]).toMatchObject({ run: { runId: 'r1', again: false }, step: 0 })
    expect(laid.filter((row) => row.step !== undefined)).toHaveLength(1)
    expect(layout(turn, (event) => event.type.startsWith('tool.')).some((row) => row.run)).toBe(
      false,
    )
  })

  it('names a run again after the rows of a run inside it', () => {
    const laid = layout([
      at(0, 'run.started', r1),
      at(5, 'run.started', { runId: 'r2' }),
      at(9, 'step.started', { ...r1, stepIndex: 1 }),
    ])
    expect(laid.map((row) => row.run)).toEqual([
      { runId: 'r1', again: false },
      { runId: 'r2', again: false },
      { runId: 'r1', again: true },
    ])
    expect(laid[1]?.sinceRun).toBe(0)
  })

  it('folds a shut run away under one heading, with the runs inside it', () => {
    const events = [
      at(0, 'run.started', r1),
      at(5, 'run.started', { runId: 'r2' }),
      at(9, 'run.completed', r1),
      at(20, 'message.appended'),
    ]
    const laid = layout(events, all, new Set(['r1']))
    expect(laid.map((row) => row.shown)).toEqual([false, false, false, true])
    expect(laid.map((row) => row.run?.runId)).toEqual(['r1', undefined, undefined, undefined])
    expect(events.map(rowShows(all, new Set(['r1']), RUNS))).toEqual([false, false, false, true])
  })

  it('says how long a paused run waited, and for what', () => {
    const paused = (waitingFor?: string, passes: (event: LayoutEvent) => boolean = all) =>
      layout(
        [
          at(0, 'run.started', r1),
          at(10, 'run.paused', { ...r1, payload: { waitingFor } }),
          at(10, 'run.status.changed', { causedByRunId: 'r1' }),
          at(3800, 'run.status.changed', { causedByRunId: 'r1' }),
          at(3801, 'tool.call.authorized', r1),
        ],
        passes,
      ).flatMap((row) => row.wait ?? [])
    expect(paused('approval')).toEqual([{ ms: 3790, kind: 'approval' }])
    // A filter that hides the row the wait ends on still tells of the wait.
    expect(paused('approval', (event) => event.type.startsWith('tool.'))).toEqual([
      { ms: 3790, kind: 'approval' },
    ])
    expect(paused()).toEqual([{ ms: 3790, kind: 'answer' }])
  })

  it('leaves out the time a model or a tool was working, which their own rows state', () => {
    const laid = layout([
      at(0, 'model.request.started', r1),
      at(4000, 'message.appended', { causedByRunId: 'r1' }),
      at(4001, 'model.response.completed', { ...r1, durationMs: 4001 }),
      at(4002, 'tool.call.started', { ...r1, toolCallId: 'a' }),
      at(4002, 'tool.call.started', { ...r1, toolCallId: 'b' }),
      at(6000, 'tool.call.completed', { ...r1, toolCallId: 'a' }),
      at(9000, 'message.appended', { causedByRunId: 'r1' }),
      at(9001, 'tool.call.completed', { ...r1, toolCallId: 'b' }),
    ])
    expect(laid.flatMap((row) => row.wait ?? [])).toEqual([])
  })

  it('marks a silence nothing explains, such as a crash in the middle of a call', () => {
    const laid = layout([
      at(0, 'model.request.started', r1),
      at(60_000, 'run.recovered', r1),
      at(70_000, 'step.started', r1),
      at(90_000, 'message.appended'),
    ])
    expect(laid.map((row) => row.wait?.kind)).toEqual([undefined, 'run', 'run', 'between'])
  })
})
