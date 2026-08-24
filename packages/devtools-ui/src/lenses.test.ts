import { describe, expect, it } from 'vitest'
import { lensCounts, type LensEvent, type LensId, litRows } from './lenses.js'

const event = (type: string, extra: Omit<LensEvent, 'type'> = {}): LensEvent => ({
  type,
  ...extra,
})

/** Which rows a set of lenses lights, in the order the rows were given. */
const shows = (
  events: readonly LensEvent[],
  ids: readonly LensId[],
  wide = false,
): readonly boolean[] => {
  const lit = litRows(events, new Set(ids), wide)
  return events.map((each) => lit(each))
}

/** One run: a model call, a tool call that failed, a message. */
const run = [
  event('run.started', { runId: 'r1' }),
  event('context.assembled', { runId: 'r1' }),
  event('model.request.started', { runId: 'r1' }),
  event('model.response.completed', { runId: 'r1' }),
  event('tool.call.requested', { runId: 'r1', toolCallId: 't1' }),
  event('tool.call.started', { runId: 'r1', toolCallId: 't1' }),
  event('tool.call.failed', { runId: 'r1', toolCallId: 't1' }),
  event('message.appended'),
  event('run.completed', { runId: 'r1' }),
]

describe('litRows', () => {
  it('lights every row while no lens is on', () => {
    expect(shows(run, [])).toEqual(run.map(() => true))
  })

  it('lights the row a call ended on, not the one it opened on', () => {
    //          run  ctx    req    resp   req'd  start  failed msg    done
    expect(shows(run, ['tools'])).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      false,
      false,
    ])
  })

  it('falls back to the opening row when nothing ever closed it', () => {
    const unanswered = [
      event('tool.call.requested', { runId: 'r1', toolCallId: 't1' }),
      event('tool.call.started', { runId: 'r1', toolCallId: 't1' }),
    ]
    expect(shows(unanswered, ['tools'])).toEqual([true, false])
  })

  it('keeps two calls open at once apart by their own id', () => {
    const both = [
      event('tool.call.requested', { runId: 'r1', toolCallId: 't1' }),
      event('tool.call.requested', { runId: 'r1', toolCallId: 't2' }),
      event('tool.call.completed', { runId: 'r1', toolCallId: 't2' }),
    ]
    // t1 never came back, so its request stands in; t2 lights where it ended.
    expect(shows(both, ['tools'])).toEqual([true, false, true])
  })

  it('pairs a run of model calls in the order they were made', () => {
    const calls = [
      event('model.request.started', { runId: 'r1' }),
      event('model.response.completed', { runId: 'r1' }),
      event('model.request.started', { runId: 'r1' }),
      event('model.response.failed', { runId: 'r1' }),
    ]
    expect(shows(calls, ['model'])).toEqual([false, true, false, true])
  })

  it('lights an ending whose beginning was never recorded', () => {
    const orphan = [event('tool.call.completed', { runId: 'r1', toolCallId: 't1' })]
    expect(shows(orphan, ['tools'])).toEqual([true])
  })

  it('lights the whole family when widened', () => {
    expect(shows(run, ['tools'], true).filter(Boolean)).toHaveLength(3)
  })

  it('adds lenses up rather than narrowing between them', () => {
    //                                     resp   failed msg
    expect(shows(run, ['model', 'tools']).slice(3)).toEqual([
      true,
      false,
      false,
      true,
      false,
      false,
    ])
  })

  it('reads trouble off the last word, so an unknown type still lights', () => {
    const odd = [
      event('widget.call.failed'),
      event('tool.call.denied', { toolCallId: 't1' }),
      event('run.cancelled', { runId: 'r1' }),
      event('run.completed', { runId: 'r1' }),
    ]
    expect(shows(odd, ['trouble'])).toEqual([true, true, true, false])
  })

  it('lights a retry as trouble, off the happy path even though it recovered', () => {
    const retried = [
      event('model.request.retried', { runId: 'r1' }),
      event('model.response.completed', { runId: 'r1' }),
    ]
    expect(shows(retried, ['trouble'])).toEqual([true, false])
  })

  it('keeps a retried row from closing the model call it sits inside', () => {
    const calls = [
      event('model.request.started', { runId: 'r1' }),
      event('model.request.retried', { runId: 'r1' }),
      event('model.response.completed', { runId: 'r1' }),
      event('model.request.started', { runId: 'r1' }),
      event('model.response.failed', { runId: 'r1' }),
    ]
    // The narrow model lens still pairs each request with its real ending.
    expect(shows(calls, ['model'])).toEqual([false, false, true, false, true])
  })

  it('lights a message where it stands, having no second row to wait for', () => {
    expect(shows(run, ['messages'])).toEqual(run.map((each) => each.type === 'message.appended'))
  })

  it('takes context assembly as part of the model call it feeds', () => {
    expect(shows(run, ['model'], true)[1]).toBe(true)
    expect(shows(run, ['model'])[1]).toBe(false)
  })
})

describe('lensCounts', () => {
  it('counts one row per thing', () => {
    const counts = lensCounts(run, false)
    expect(counts.model).toBe(1)
    expect(counts.tools).toBe(1)
    expect(counts.messages).toBe(1)
    expect(counts.shape).toBe(1)
    expect(counts.trouble).toBe(1)
  })

  it('counts every row of the family when widened', () => {
    const counts = lensCounts(run, true)
    expect(counts.model).toBe(3)
    expect(counts.tools).toBe(3)
  })

  it('says nothing to show as zero', () => {
    expect(lensCounts([event('run.started', { runId: 'r1' })], false).tools).toBe(0)
  })
})
