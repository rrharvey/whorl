import { describe, expect, it } from 'vitest'
import { cursorStops, sameCursor, stepCursor, type Cursor } from './cursor.js'
import type { BranchOption, StreamItem } from './stream.js'

const event = (seq: number): StreamItem => ({
  kind: 'event',
  event: { seq, ts: seq * 100, type: 'message.appended', payload: {} },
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

describe('cursorStops', () => {
  it('stops on every event and on every way forward', () => {
    const stops = cursorStops([event(1), fork('n1', 'n2', 'n3'), event(2)])
    expect(stops).toEqual([
      { kind: 'event', eventIndex: 0 },
      { kind: 'option', atNodeId: 'n1', nodeId: 'n2' },
      { kind: 'option', atNodeId: 'n1', nodeId: 'n3' },
      { kind: 'event', eventIndex: 1 },
    ])
  })

  it('counts events by their place in the path, not in the list', () => {
    const stops = cursorStops([fork('n1', 'n2'), event(1)])
    expect(stops[1]).toEqual({ kind: 'event', eventIndex: 0 })
  })
})

describe('stepCursor', () => {
  const stops = cursorStops([event(1), fork('n1', 'n2', 'n3'), event(2)])

  it('walks into a fork and out the other side', () => {
    let at: Cursor | undefined = { kind: 'event', eventIndex: 0 }
    at = stepCursor(stops, at, 1)
    expect(at).toEqual({ kind: 'option', atNodeId: 'n1', nodeId: 'n2' })
    at = stepCursor(stops, at, 1)
    expect(at).toEqual({ kind: 'option', atNodeId: 'n1', nodeId: 'n3' })
    at = stepCursor(stops, at, 1)
    expect(at).toEqual({ kind: 'event', eventIndex: 1 })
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
