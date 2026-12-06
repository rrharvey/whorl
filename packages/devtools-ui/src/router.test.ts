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

  it('carries the inspector row in focus, and whether the inspector is maximized', () => {
    const back = roundTrip({ row: 'call:run%3A3:2/usage', max: true })
    expect(back?.row).toBe('call:run%3A3:2/usage')
    expect(back?.max).toBe(true)
  })

  it('carries a thing named the way the chat names it', () => {
    const call = { kind: 'call', runId: 'run_3', stepIndex: 2 } as const
    expect(roundTrip({ thing: call })?.thing).toEqual(call)
    expect(roundTrip({ thing: { kind: 'tool', toolCallId: 'call:1' } })?.thing).toEqual({
      kind: 'tool',
      toolCallId: 'call:1',
    })
    expect(roundTrip({ thing: { kind: 'run', runId: 'run_3' } })?.thing).toEqual({
      kind: 'run',
      runId: 'run_3',
    })
    expect(roundTrip({ thing: { kind: 'message', nodeId: 'n1' } })?.thing).toEqual({
      kind: 'message',
      nodeId: 'n1',
    })
    expect(roundTrip({ thing: { kind: 'conversation' } })?.thing).toEqual({
      kind: 'conversation',
    })
  })

  it('ignores the tab a link from before the outline named', () => {
    expect(parseRoute('#/c/conv_1?sel=run:run_3&tab=usage')).toEqual({
      view: 'conversation',
      conversationId: 'conv_1',
      place: {
        picks: new Map(),
        lenses: [],
        wide: false,
        thing: { kind: 'run', runId: 'run_3' },
      },
    })
  })

  it('drops a thing it cannot read', () => {
    for (const sel of ['call:run_3', 'call:run_3:x', 'widget:1', 'tool:']) {
      const route = parseRoute(`#/c/conv_1?sel=${sel}`)
      expect(route).toEqual({ view: 'conversation', conversationId: 'conv_1' })
    }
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
