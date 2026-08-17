import { describe, expect, it } from 'vitest'
import { cursorStops, sameCursor, stepCursor, type Cursor } from './cursor.js'
import type { BranchOption, StreamItem } from './stream.js'

const event = (seq: number, type = 'message.appended'): StreamItem => ({
  kind: 'event',
  event: { seq, ts: seq * 100, type, payload: {} },
})

const option = (nodeId: string): BranchOption => ({
  nodeId,
  showsNodeId: nodeId,
  live: false,
  chosen: false,
  messages: 1,
  runs: 0,
  troubled: 0,
  interrupted: false,
})

const fork = (atNodeId: string, ...nodeIds: string[]): StreamItem => ({
  kind: 'fork',
  atNodeId,
  options: nodeIds.map(option),
})

const at = (stops: readonly { readonly at: Cursor }[]): Cursor[] => stops.map((stop) => stop.at)

describe('cursorStops', () => {
  it('stops on every event and on every way forward', () => {
    const stops = cursorStops([event(1), fork('n1', 'n2', 'n3'), event(2)])
    expect(at(stops)).toEqual([
      { kind: 'event', eventIndex: 0 },
      { kind: 'option', atNodeId: 'n1', nodeId: 'n2' },
      { kind: 'option', atNodeId: 'n1', nodeId: 'n3' },
      { kind: 'event', eventIndex: 1 },
    ])
  })

  it('counts events by their place in the path, not in the list', () => {
    const stops = cursorStops([fork('n1', 'n2'), event(1)])
    expect(stops[1]?.at).toEqual({ kind: 'event', eventIndex: 0 })
  })

  it('keeps a dimmed row as a stop, so a click can still reach it', () => {
    const stops = cursorStops([event(1, 'tool.call.requested'), event(2)], (each) =>
      each.type.startsWith('tool.'),
    )
    expect(stops.map((stop) => stop.lit)).toEqual([true, false])
  })

  it('lights every way forward whatever the lens says', () => {
    const stops = cursorStops([fork('n1', 'n2', 'n3')], () => false)
    expect(stops.every((stop) => stop.lit)).toBe(true)
  })
})

describe('stepCursor', () => {
  const stops = cursorStops([event(1), fork('n1', 'n2', 'n3'), event(2)])

  it('walks into a fork and out the other side', () => {
    let cursor: Cursor | undefined = { kind: 'event', eventIndex: 0 }
    cursor = stepCursor(stops, cursor, 1)
    expect(cursor).toEqual({ kind: 'option', atNodeId: 'n1', nodeId: 'n2' })
    cursor = stepCursor(stops, cursor, 1)
    expect(cursor).toEqual({ kind: 'option', atNodeId: 'n1', nodeId: 'n3' })
    cursor = stepCursor(stops, cursor, 1)
    expect(cursor).toEqual({ kind: 'event', eventIndex: 1 })
  })

  it('opens at the end the key came from', () => {
    expect(stepCursor(stops, undefined, 1)).toEqual({ kind: 'event', eventIndex: 0 })
    expect(stepCursor(stops, undefined, -1)).toEqual({ kind: 'event', eventIndex: 1 })
  })

  it('stays put at either end', () => {
    expect(stepCursor(stops, { kind: 'event', eventIndex: 0 }, -1)).toEqual({
      kind: 'event',
      eventIndex: 0,
    })
    expect(stepCursor(stops, { kind: 'event', eventIndex: 1 }, 1)).toEqual({
      kind: 'event',
      eventIndex: 1,
    })
  })

  it('has nowhere to go in an empty stream', () => {
    expect(stepCursor([], undefined, 1)).toBeUndefined()
  })

  describe('under a lens', () => {
    // Rows 0 and 3 are lit; 1 and 2 are dimmed.
    const lensed = cursorStops(
      [
        event(1, 'tool.call.requested'),
        event(2, 'tool.call.started'),
        event(3, 'tool.call.completed'),
        event(4, 'tool.call.requested'),
      ],
      (each) => each.type === 'tool.call.requested',
    )

    it('passes over the rows the lens is not looking for', () => {
      expect(stepCursor(lensed, { kind: 'event', eventIndex: 0 }, 1)).toEqual({
        kind: 'event',
        eventIndex: 3,
      })
    })

    it('opens on a lit row rather than the first one', () => {
      expect(stepCursor(lensed, undefined, 1)).toEqual({ kind: 'event', eventIndex: 0 })
    })

    it('moves to the nearest lit row when a lens dims the row it stands on', () => {
      const from: Cursor = { kind: 'event', eventIndex: 1 }
      expect(stepCursor(lensed, from, 1)).toEqual({ kind: 'event', eventIndex: 3 })
      expect(stepCursor(lensed, from, -1)).toEqual({ kind: 'event', eventIndex: 0 })
    })

    it('stays where it is when a lens lights nothing', () => {
      const dark = cursorStops([event(1), event(2)], () => false)
      const from: Cursor = { kind: 'event', eventIndex: 0 }
      expect(stepCursor(dark, from, 1)).toEqual(from)
      expect(stepCursor(dark, undefined, 1)).toBeUndefined()
    })
  })
})

describe('sameCursor', () => {
  it('tells the two kinds of stop apart', () => {
    expect(sameCursor({ kind: 'event', eventIndex: 1 }, { kind: 'event', eventIndex: 1 })).toBe(
      true,
    )
    expect(
      sameCursor(
        { kind: 'option', atNodeId: 'n1', nodeId: 'n2' },
        { kind: 'option', atNodeId: 'n1', nodeId: 'n3' },
      ),
    ).toBe(false)
    expect(sameCursor({ kind: 'event', eventIndex: 0 }, undefined)).toBe(false)
  })
})
