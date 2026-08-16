import { describe, expect, it } from 'vitest'
import { parseRoute, routeHref } from './router.js'

describe('parseRoute', () => {
  it('an empty hash is home', () => {
    expect(parseRoute('')).toEqual({ view: 'home' })
    expect(parseRoute('#')).toEqual({ view: 'home' })
    expect(parseRoute('#/')).toEqual({ view: 'home' })
  })

  it('reads a conversation route', () => {
    expect(parseRoute('#/c/conv_1')).toEqual({ view: 'conversation', conversationId: 'conv_1' })
  })

  it('reads a run route', () => {
    expect(parseRoute('#/c/conv_1/r/run_1')).toEqual({
      view: 'run',
      conversationId: 'conv_1',
      runId: 'run_1',
    })
  })

  it('reads a health route', () => {
    expect(parseRoute('#/c/conv_1/health')).toEqual({
      view: 'health',
      conversationId: 'conv_1',
    })
  })

  it('an unrecognized shape falls back to home rather than throwing', () => {
    expect(parseRoute('#/nonsense/here')).toEqual({ view: 'home' })
  })

  it('decodes ids that were percent-encoded on the way in', () => {
    expect(parseRoute('#/c/conv%2F1')).toEqual({ view: 'conversation', conversationId: 'conv/1' })
  })
})

describe('routeHref', () => {
  it('round-trips every route kind through parseRoute', () => {
    const routes = [
      { view: 'home' as const },
      { view: 'conversation' as const, conversationId: 'conv_1' },
      { view: 'run' as const, conversationId: 'conv_1', runId: 'run_1' },
      { view: 'health' as const, conversationId: 'conv_1' },
    ]
    for (const route of routes) {
      expect(parseRoute(routeHref(route))).toEqual(route)
    }
  })

  it('percent-encodes ids containing reserved characters', () => {
    expect(routeHref({ view: 'conversation', conversationId: 'conv/1' })).toBe('#/c/conv%2F1')
  })
})
