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

  it('writes the run number once, and a step number where each step opens', () => {
    const marks = markSpine(
      [
        row('run.started', 'r1'),
        row('step.started', 'r1', 0),
        row('model.request.started', 'r1', 0),
        row('step.started', 'r1', 1),
      ],
      runs,
    )
    expect(marks.map((mark) => mark.runLabel)).toEqual(['run 1', undefined, undefined, undefined])
    expect(marks.map((mark) => mark.stepLabel)).toEqual([undefined, 's0', undefined, 's1'])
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
    expect(marks.map((mark) => mark.stepLabel)).toEqual([
      undefined,
      's0',
      undefined,
      undefined,
      's1',
    ])
  })

  it('says nothing about steps when the run only called the model once', () => {
    const marks = markSpine([row('run.started', 'r2'), row('step.started', 'r2', 0)], runs)
    expect(marks.map((mark) => mark.stepLabel)).toEqual([undefined, undefined])
  })

  it('marks a one-row run on its own', () => {
    const marks = markSpine([row('message.appended'), row('run.started', 'r1')], runs)
    expect(marks[1]).toEqual({ shape: 'solo', runLabel: 'run 1' })
  })

  it('breaks the line at anything that is not an event', () => {
    const marks = markSpine([row('run.started', 'r1'), undefined, row('run.completed', 'r1')], runs)
    expect(marks.map((mark) => mark.shape)).toEqual(['solo', 'none', 'solo'])
  })

  it('falls back to the run id when the run is not in the listing', () => {
    const marks = markSpine([row('run.started', 'r9')], new Map())
    expect(marks[0]?.runLabel).toBe('r9')
  })
})
