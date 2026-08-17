import { describe, expect, it } from 'vitest'
import { lensCounts, lensTest, type LensId } from './lenses.js'

const on = (...ids: LensId[]): ReadonlySet<LensId> => new Set(ids)

describe('lensTest', () => {
  it('lights every row while no lens is on', () => {
    const lit = lensTest(on(), false)
    expect(lit('tool.call.completed')).toBe(true)
    expect(lit('message.appended')).toBe(true)
  })

  it('lights one row per call, the one that always exists', () => {
    const lit = lensTest(on('tools'), false)
    expect(lit('tool.call.requested')).toBe(true)
    expect(lit('tool.call.started')).toBe(false)
    expect(lit('tool.call.completed')).toBe(false)
  })

  it('lights the whole family when widened', () => {
    const lit = lensTest(on('tools'), true)
    expect(lit('tool.call.requested')).toBe(true)
    expect(lit('tool.call.completed')).toBe(true)
    expect(lit('model.request.started')).toBe(false)
  })

  it('adds lenses up rather than narrowing between them', () => {
    const lit = lensTest(on('model', 'tools'), false)
    expect(lit('model.request.started')).toBe(true)
    expect(lit('tool.call.requested')).toBe(true)
    expect(lit('message.appended')).toBe(false)
  })

  it('reads trouble off the last word, so an unknown type still lights', () => {
    const lit = lensTest(on('trouble'), false)
    expect(lit('widget.call.failed')).toBe(true)
    expect(lit('tool.call.denied')).toBe(true)
    expect(lit('run.cancelled')).toBe(true)
    expect(lit('run.completed')).toBe(false)
  })

  it('takes context assembly as part of the model call it feeds', () => {
    expect(lensTest(on('model'), true)('context.assembled')).toBe(true)
    expect(lensTest(on('model'), false)('context.assembled')).toBe(false)
  })
})

describe('lensCounts', () => {
  const types = [
    'run.started',
    'context.assembled',
    'model.request.started',
    'model.response.completed',
    'tool.call.requested',
    'tool.call.started',
    'tool.call.failed',
    'message.appended',
    'run.completed',
  ]

  it('counts one row per thing', () => {
    const counts = lensCounts(types, false)
    expect(counts.model).toBe(1)
    expect(counts.tools).toBe(1)
    expect(counts.messages).toBe(1)
    expect(counts.trouble).toBe(1)
  })

  it('counts every row of the family when widened', () => {
    const counts = lensCounts(types, true)
    expect(counts.model).toBe(3)
    expect(counts.tools).toBe(3)
  })

  it('says nothing to show as zero', () => {
    expect(lensCounts(['run.started'], false).tools).toBe(0)
  })
})
