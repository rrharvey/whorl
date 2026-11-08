import { describe, expect, it } from 'vitest'
import { placeRecords, type AnchorEvent } from './host-rows.js'
import type { StreamItem } from './stream.js'

const event = (
  seq: number,
  ts: number,
  type: string,
  extra: Partial<AnchorEvent> = {},
): StreamItem<AnchorEvent> => ({ kind: 'event', event: { seq, ts, type, payload: {}, ...extra } })

const record = (id: string, ts: number, runId: string, toolCallId?: string) => ({
  id,
  ts,
  runId,
  ...(toolCallId === undefined ? {} : { toolCallId }),
})

/** Which record ids sit under which row. */
function placement(
  items: readonly StreamItem<AnchorEvent>[],
  records: readonly ReturnType<typeof record>[],
): Record<number, string[]> {
  const out: Record<number, string[]> = {}
  for (const [at, under] of placeRecords(items, records)) out[at] = under.map((each) => each.id)
  return out
}

describe('placeRecords', () => {
  const items = [
    event(1, 100, 'message.appended'),
    event(1, 110, 'run.started', { runId: 'r1' }),
    event(2, 120, 'tool.call.requested', { runId: 'r1', toolCallId: 'c1' }),
    event(3, 121, 'tool.call.started', { runId: 'r1', toolCallId: 'c1' }),
    event(4, 122, 'tool.call.requested', { runId: 'r1', toolCallId: 'c2' }),
    event(5, 123, 'tool.call.started', { runId: 'r1', toolCallId: 'c2' }),
    event(6, 200, 'tool.call.completed', { runId: 'r1', toolCallId: 'c1' }),
    event(7, 210, 'tool.call.completed', { runId: 'r1', toolCallId: 'c2' }),
    event(8, 220, 'run.completed', { runId: 'r1' }),
  ]

  it('puts each record under its own tool call, oldest first, even when calls overlap', () => {
    const records = [
      record('a', 130, 'r1', 'c1'),
      record('b', 140, 'r1', 'c2'),
      record('c', 150, 'r1', 'c1'),
    ]
    expect(placement(items, records)).toEqual({ 3: ['a', 'c'], 5: ['b'] })
  })

  it('keeps a record above its call ending, even one stamped after it', () => {
    expect(placement(items, [record('late', 205, 'r1', 'c1')])).toEqual({ 3: ['late'] })
  })

  it('puts a record from before its call was asked for under the call itself', () => {
    expect(placement(items, [record('early', 50, 'r1', 'c1')])).toEqual({ 2: ['early'] })
  })

  it('puts a record with no tool call under the last row its run wrote before it', () => {
    expect(placement(items, [record('run-level', 215, 'r1')])).toEqual({ 7: ['run-level'] })
  })

  it('leaves out a record whose run is not on the path', () => {
    expect(placement(items, [record('elsewhere', 130, 'r9', 'c1')])).toEqual({})
  })

  it('skips a fork chooser when counting rows', () => {
    const forked: StreamItem<AnchorEvent>[] = [
      { kind: 'fork', atNodeId: 'n1', options: [] },
      ...items,
    ]
    expect(placement(forked, [record('a', 130, 'r1', 'c1')])).toEqual({ 4: ['a'] })
  })
})
