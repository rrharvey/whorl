import { describe, expect, it } from 'vitest'
import { cursorStops, indexOfCursor, sameCursor, stepCursor, type Cursor } from './cursor.js'
import type { BranchOption, StreamEvent, StreamItem } from './stream.js'

const event = (seq: number, type = 'message.appended'): StreamItem => ({
  kind: 'event',
  event: { seq, ts: seq * 100, type, payload: {} },
})

const ran = (seq: number, runId: string): StreamItem => ({
  kind: 'event',
  event: { seq, ts: seq * 100, type: 'step.started', runId, payload: {} },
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

const eventsOf = (items: readonly StreamItem[]): StreamEvent[] =>
  items.flatMap((item) => (item.kind === 'event' ? [item.event] : []))

describe('cursorStops', () => {
  it('stops on every event and on every way forward', () => {
    const stops = cursorStops([event(1), fork('n1', 'n2', 'n3'), event(2)])
    expect(at(stops)).toEqual([
      { kind: 'event', seq: 1 },
      { kind: 'option', atNodeId: 'n1', nodeId: 'n2' },
      { kind: 'option', atNodeId: 'n1', nodeId: 'n3' },
      { kind: 'event', seq: 2 },
    ])
  })

  it('names an event by what it is, not by how far down the list it sits', () => {
    const stops = cursorStops([fork('n1', 'n2'), event(7)])
    expect(stops[1]?.at).toEqual({ kind: 'event', seq: 7 })
  })

  it('tells apart the same seq in two different runs', () => {
    const stops = cursorStops([ran(1, 'run_a'), ran(1, 'run_b')])
    expect(at(stops)).toEqual([
      { kind: 'event', seq: 1, runId: 'run_a' },
      { kind: 'event', seq: 1, runId: 'run_b' },
    ])
  })

  it('keeps a dimmed row as a stop, so a click can still reach it', () => {
    const stops = cursorStops([event(1, 'tool.call.requested'), event(2)], (each) =>
      each.type.startsWith('tool.'),
    )
    expect(stops.map((stop) => stop.shown)).toEqual([true, false])
  })

  it('shows every way forward whatever the filter hides', () => {
    const stops = cursorStops([fork('n1', 'n2', 'n3')], () => false)
    expect(stops.every((stop) => stop.shown)).toBe(true)
  })
})

describe('indexOfCursor', () => {
  it('finds where the cursor stands right now', () => {
    const events = eventsOf([event(1), event(2), event(3)])
    expect(indexOfCursor(events, { kind: 'event', seq: 2 })).toBe(1)
  })

  it('stays on the same event when one lands above it', () => {
    const before = eventsOf([event(1), event(3)])
    const cursor: Cursor = { kind: 'event', seq: 3 }
    expect(indexOfCursor(before, cursor)).toBe(1)

    // A conversation event arrives with an earlier timestamp and sorts in
    // between. The row moves down; the cursor still names the same event.
    const after = eventsOf([event(1), event(2), event(3)])
    expect(indexOfCursor(after, cursor)).toBe(2)
  })

  it('says nowhere for an event off this path, and for a fork', () => {
    const events = eventsOf([event(1), event(2)])
    expect(indexOfCursor(events, { kind: 'event', seq: 9 })).toBe(-1)
    expect(indexOfCursor(events, { kind: 'option', atNodeId: 'n1', nodeId: 'n2' })).toBe(-1)
    expect(indexOfCursor(events, undefined)).toBe(-1)
  })
})

describe('stepCursor', () => {
  const stops = cursorStops([event(1), fork('n1', 'n2', 'n3'), event(2)])

  it('walks into a fork and out the other side', () => {
    let cursor: Cursor | undefined = { kind: 'event', seq: 1 }
    cursor = stepCursor(stops, cursor, 1)
    expect(cursor).toEqual({ kind: 'option', atNodeId: 'n1', nodeId: 'n2' })
    cursor = stepCursor(stops, cursor, 1)
    expect(cursor).toEqual({ kind: 'option', atNodeId: 'n1', nodeId: 'n3' })
    cursor = stepCursor(stops, cursor, 1)
    expect(cursor).toEqual({ kind: 'event', seq: 2 })
  })

  it('opens at the end the key came from', () => {
    expect(stepCursor(stops, undefined, 1)).toEqual({ kind: 'event', seq: 1 })
    expect(stepCursor(stops, undefined, -1)).toEqual({ kind: 'event', seq: 2 })
  })

  it('stays put at either end', () => {
    expect(stepCursor(stops, { kind: 'event', seq: 1 }, -1)).toEqual({ kind: 'event', seq: 1 })
    expect(stepCursor(stops, { kind: 'event', seq: 2 }, 1)).toEqual({ kind: 'event', seq: 2 })
  })

  it('has nowhere to go in an empty stream', () => {
    expect(stepCursor([], undefined, 1)).toBeUndefined()
  })

  describe('under a filter', () => {
    // Rows 1 and 4 are lit; 2 and 3 are dimmed.
    const filtered = cursorStops(
      [
        event(1, 'tool.call.requested'),
        event(2, 'tool.call.started'),
        event(3, 'tool.call.completed'),
        event(4, 'tool.call.requested'),
      ],
      (each) => each.type === 'tool.call.requested',
    )

    it('passes over the rows the filter hides', () => {
      expect(stepCursor(filtered, { kind: 'event', seq: 1 }, 1)).toEqual({ kind: 'event', seq: 4 })
    })

    it('opens on a lit row rather than the first one', () => {
      expect(stepCursor(filtered, undefined, 1)).toEqual({ kind: 'event', seq: 1 })
    })

    it('moves to the nearest row on show when a filter hides the row it stands on', () => {
      const from: Cursor = { kind: 'event', seq: 2 }
      expect(stepCursor(filtered, from, 1)).toEqual({ kind: 'event', seq: 4 })
      expect(stepCursor(filtered, from, -1)).toEqual({ kind: 'event', seq: 1 })
    })

    it('stays where it is when a filter shows nothing', () => {
      const dark = cursorStops([event(1), event(2)], () => false)
      const from: Cursor = { kind: 'event', seq: 1 }
      expect(stepCursor(dark, from, 1)).toEqual(from)
      expect(stepCursor(dark, undefined, 1)).toBeUndefined()
    })
  })
})

describe('sameCursor', () => {
  it('tells the two kinds of stop apart', () => {
    expect(sameCursor({ kind: 'event', seq: 2 }, { kind: 'event', seq: 2 })).toBe(true)
    expect(
      sameCursor(
        { kind: 'option', atNodeId: 'n1', nodeId: 'n2' },
        { kind: 'option', atNodeId: 'n1', nodeId: 'n3' },
      ),
    ).toBe(false)
    expect(sameCursor({ kind: 'event', seq: 1 }, undefined)).toBe(false)
  })

  it('does not confuse the same seq in two runs', () => {
    expect(sameCursor({ kind: 'event', seq: 1, runId: 'run_a' }, { kind: 'event', seq: 1 })).toBe(
      false,
    )
    expect(
      sameCursor(
        { kind: 'event', seq: 1, runId: 'run_a' },
        { kind: 'event', seq: 1, runId: 'run_b' },
      ),
    ).toBe(false)
  })
})
