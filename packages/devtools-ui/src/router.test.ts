import { describe, expect, it } from 'vitest'
import { parseRoute, type Place, routeHref } from './router.js'

const place = (fields: Partial<Place> = {}): Place => ({
  picks: new Map(),
  lenses: [],
  wide: false,
  ...fields,
})

describe('parseRoute', () => {
  it('an empty hash is home', () => {
    expect(parseRoute('')).toEqual({ view: 'home' })
    expect(parseRoute('#')).toEqual({ view: 'home' })
    expect(parseRoute('#/')).toEqual({ view: 'home' })
  })

  it('reads a conversation route', () => {
    expect(parseRoute('#/c/conv_1')).toEqual({ view: 'conversation', conversationId: 'conv_1' })
  })

  it('a run path is no longer its own route — a run is read in the conversation', () => {
    expect(parseRoute('#/c/conv_1/r/run_1')).toEqual({
      view: 'conversation',
      conversationId: 'conv_1',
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
      { view: 'health' as const, conversationId: 'conv_1' },
    ]
    for (const route of routes) {
      expect(parseRoute(routeHref(route))).toEqual(route)
    }
  })

  it('percent-encodes ids containing reserved characters', () => {
    expect(routeHref({ view: 'conversation', conversationId: 'conv/1' })).toBe('#/c/conv%2F1')
  })

  it('leaves a conversation with no place as a bare link', () => {
    expect(routeHref({ view: 'conversation', conversationId: 'conv_1' })).toBe('#/c/conv_1')
  })
})

describe('a place in a conversation', () => {
  const roundTrip = (fields: Partial<Place>): Place | undefined => {
    const route = parseRoute(
      routeHref({ view: 'conversation', conversationId: 'conv_1', place: place(fields) }),
    )
    return route.view === 'conversation' ? route.place : undefined
  }

  it('carries the open event, run and all', () => {
    expect(roundTrip({ at: { seq: 42, runId: 'run_3' } })?.at).toEqual({ seq: 42, runId: 'run_3' })
  })

  it('carries an event from the conversation stream, which has no run', () => {
    expect(roundTrip({ at: { seq: 7 } })?.at).toEqual({ seq: 7 })
  })

  it('carries the way forward the cursor stands on', () => {
    const option = { atNodeId: 'n1', nodeId: 'n2' }
    expect(roundTrip({ option })?.option).toEqual(option)
  })

  it('carries every choice made at a split', () => {
    const picks = new Map([
      ['n1', 'n2'],
      ['n3', 'n4'],
    ])
    expect(roundTrip({ picks })?.picks).toEqual(picks)
  })

  it('carries the lit lenses and how wide they are', () => {
    const back = roundTrip({ lenses: ['tools', 'trouble'], wide: true })
    expect(back?.lenses).toEqual(['tools', 'trouble'])
    expect(back?.wide).toBe(true)
  })

  it('carries which view the screen is on', () => {
    expect(roundTrip({ events: true })?.events).toBe(true)
    // The chat is where a conversation opens, so it needs no word in the link.
    expect(roundTrip({ lenses: ['tools'] })?.events).toBeUndefined()
  })

  it('keeps an id holding a separator whole', () => {
    const picks = new Map([['n:1,x', 'n&2=y']])
    expect(roundTrip({ picks })?.picks).toEqual(picks)
  })

  it('is nothing at all when the query said nothing', () => {
    expect(roundTrip({})).toBeUndefined()
    const route = parseRoute('#/c/conv_1')
    expect(route.view === 'conversation' ? route.place : 'wrong view').toBeUndefined()
  })

  it('drops a place that does not parse rather than throwing', () => {
    const route = parseRoute('#/c/conv_1?at=nonsense&opt=half')
    expect(route).toEqual({ view: 'conversation', conversationId: 'conv_1' })
  })
})
