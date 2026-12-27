import { describe, expect, it } from 'vitest'
import { lensCounts, type LensEvent, type LensId, lensShows } from './lenses.js'

/** One run: a model call, a tool call that failed, a message and a split. */
const run: readonly LensEvent[] = [
  { type: 'run.started' },
  { type: 'context.assembled' },
  { type: 'model.request.started' },
  { type: 'model.response.completed' },
  { type: 'tool.call.requested' },
  { type: 'tool.call.failed' },
  { type: 'message.appended' },
  { type: 'branch.created' },
  { type: 'run.completed' },
]

const shown = (events: readonly LensEvent[], ...ids: readonly LensId[]): readonly string[] =>
  events.filter(lensShows(new Set(ids))).map((event) => event.type)

describe('lensShows', () => {
  it('shows every event while no filter is on', () => {
    expect(shown(run)).toHaveLength(run.length)
  })

  it('shows every event of a kind and hides the rest', () => {
    expect(shown(run, 'tools')).toEqual(['tool.call.requested', 'tool.call.failed'])
    expect(shown(run, 'model')).toEqual([
      'context.assembled',
      'model.request.started',
      'model.response.completed',
    ])
    expect(shown(run, 'shape')).toEqual(['branch.created'])
  })

  it('adds filters up', () => {
    expect(shown(run, 'messages', 'trouble')).toEqual(['tool.call.failed', 'message.appended'])
  })

  it('finds a problem by the last word of the type, one it has never heard of included', () => {
    const odd = [
      { type: 'widget.call.failed' },
      { type: 'model.request.retried' },
      { type: 'model.request.abandoned' },
      { type: 'tool.call.denied' },
      { type: 'run.completed' },
    ]
    expect(shown(odd, 'trouble')).toHaveLength(4)
  })

  it('finds a problem only the payload tells of', () => {
    const quiet = [
      { type: 'tool.call.completed', payload: { isError: true } },
      { type: 'tool.call.completed', payload: { isError: false } },
      { type: 'guardrail.evaluated', payload: { verdict: 'replace' } },
      { type: 'guardrail.evaluated', payload: { verdict: 'allow' } },
      { type: 'tool.call.completed', payload: undefined },
    ]
    expect(quiet.map(lensShows(new Set(['trouble'])))).toEqual([true, false, true, false, false])
  })
})

describe('lensCounts', () => {
  it('counts what each filter would show, and zero where there is nothing', () => {
    expect(lensCounts(run)).toEqual({ model: 3, tools: 2, messages: 1, shape: 1, trouble: 1 })
    expect(lensCounts([{ type: 'run.started' }]).tools).toBe(0)
  })
})
