import { describe, expect, it } from 'vitest'
import { markSpine, type SpineRow } from './spine.js'

const runs = new Map([
  ['r1', { sequence: 1, modelCalls: 2 }],
  ['r2', { sequence: 2, modelCalls: 1 }],
])

const row = (type: string, runId?: string, stepIndex?: number): SpineRow => ({
  type,
  ...(runId === undefined ? {} : { runId }),
  ...(stepIndex === undefined ? {} : { stepIndex }),
})

// A sub-agent run a tool set going is a run inside the run that called the tool.
const nested = new Map([
  ['r1', { sequence: 1, modelCalls: 2 }],
  ['r2', { sequence: 2, modelCalls: 1, parentRunId: 'r1' }],
])

// One turn as the stream orders it: the inner run starts and ends between the
// outer run's tool call starting and completing.
const turn = [
  row('run.started', 'r1'),
  row('step.started', 'r1', 0),
  row('tool.call.started', 'r1', 0),
  row('run.started', 'r2'),
  row('step.started', 'r2', 0),
  row('run.completed', 'r2'),
  row('message.appended', 'r1'),
  row('tool.call.completed', 'r1', 0),
  row('step.started', 'r1', 1),
  row('run.completed', 'r1', 1),
]

describe('markSpine', () => {
  it('opens the line at a run, carries it, and closes it at the end', () => {
    const marks = markSpine(
      [
        row('message.appended'),
        row('run.started', 'r1'),
        row('step.started', 'r1', 0),
        row('model.request.started', 'r1', 0),
        row('step.started', 'r1', 1),
        row('run.completed', 'r1', 1),
        row('message.appended'),
      ],
      runs,
    )
    expect(marks.map((mark) => mark.shape)).toEqual([
      'none',
      'open',
      'tick',
      'mid',
      'tick',
      'close',
      'none',
    ])
  })

  it('marks the run once, and each step where it opens', () => {
    const marks = markSpine(
      [
        row('run.started', 'r1'),
        row('step.started', 'r1', 0),
        row('model.request.started', 'r1', 0),
        row('step.started', 'r1', 1),
      ],
      runs,
    )
    expect(marks.map((mark) => mark.opens)).toEqual([
      { kind: 'run', mark: '1', words: 'run 1' },
      { kind: 'step', mark: '0', words: 'step 0' },
      undefined,
      { kind: 'step', mark: '1', words: 'step 1' },
    ])
  })

  it('stays on the step through rows that say nothing about steps', () => {
    const marks = markSpine(
      [
        row('run.started', 'r1'),
        row('step.started', 'r1', 0),
        // A message the run wrote carries no step of its own.
        row('message.appended', 'r1'),
        row('tool.call.requested', 'r1', 0),
        row('step.started', 'r1', 1),
      ],
      runs,
    )
    expect(marks.map((mark) => mark.opens?.mark)).toEqual(['1', '0', undefined, undefined, '1'])
  })

  it('says nothing about steps when the run only called the model once', () => {
    const marks = markSpine([row('run.started', 'r2'), row('step.started', 'r2', 0)], runs)
    expect(marks.map((mark) => mark.opens?.kind)).toEqual(['run', undefined])
  })

  it('marks a one-row run on its own', () => {
    const marks = markSpine([row('message.appended'), row('run.started', 'r1')], runs)
    expect(marks[1]).toEqual({ shape: 'solo', opens: { kind: 'run', mark: '1', words: 'run 1' } })
  })

  it('breaks the line at anything that is not an event', () => {
    const marks = markSpine([row('run.started', 'r1'), undefined, row('run.completed', 'r1')], runs)
    expect(marks.map((mark) => mark.shape)).toEqual(['solo', 'none', 'solo'])
  })

  it('falls back to the run id when the run is not in the listing', () => {
    const marks = markSpine([row('run.started', 'r9')], new Map())
    // No number to draw, so the mark stands alone and the words say the id.
    expect(marks[0]?.opens).toEqual({ kind: 'run', mark: '', words: 'r9' })
  })

  it('opens a run once when a run inside it is written in the middle', () => {
    const marks = markSpine(turn, nested)
    expect(marks.map((mark) => mark.opens?.words)).toEqual([
      'run 1',
      'step 0',
      undefined,
      'run 2, inside run 1',
      undefined,
      undefined,
      undefined,
      undefined,
      'step 1',
      undefined,
    ])
  })

  it('does not start the step again when the rows come back to the outer run', () => {
    const marks = markSpine(turn, nested)
    // tool.call.completed is still step 0, which the run was already on.
    expect(marks[7]?.shape).toBe('mid')
    expect(marks[7]?.opens).toBeUndefined()
  })

  it('draws the inner run one lane in and carries the outer line past it', () => {
    const marks = markSpine(turn, nested)
    expect(marks.map((mark) => [mark.shape, mark.lane ?? 0, mark.through ?? []])).toEqual([
      ['open', 0, []],
      ['tick', 0, []],
      ['mid', 0, []],
      ['open', 1, [0]],
      ['mid', 1, [0]],
      ['close', 1, [0]],
      ['mid', 0, []],
      ['mid', 0, []],
      ['tick', 0, []],
      ['close', 0, []],
    ])
  })

  it('draws a run whose parent is not in the stretch as the outermost', () => {
    const marks = markSpine(turn.slice(3, 6), nested)
    expect(marks.map((mark) => mark.lane)).toEqual([undefined, undefined, undefined])
  })

  it('still breaks the line at a non-event between a run and the one inside it', () => {
    const marks = markSpine([...turn.slice(0, 4), undefined, ...turn.slice(4)], nested)
    expect(marks[4]).toEqual({ shape: 'none' })
    // The stretch after the break opens the runs it shows afresh.
    expect(marks[5]?.opens?.words).toBe('run 2, inside run 1')
  })
})
