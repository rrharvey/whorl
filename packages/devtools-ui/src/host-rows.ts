/**
 * Where a host's records sit in the event stream.
 *
 * A host record is something the host kept of a tool's work, such as a paid
 * call the tool made. It is not an event. It has no place in any stream, so it
 * never enters a fold or the keyboard cursor's walk. It only needs a row to sit
 * under, and this picks that row.
 *
 * A record made inside a tool call sits under that call, after the last of the
 * call's own events that came before it and before the call's ending. A record
 * with no tool call sits under the last event its run wrote before it started.
 * A record whose run is not on the path on screen has nowhere to sit and is
 * left out, the same as that run's events are. Framework-free and unit-tested.
 */

import type { StreamItem } from './stream.js'

/** What placing needs off an event row. */
export interface AnchorEvent {
  readonly seq: number
  readonly ts: number
  readonly type: string
  readonly runId?: string | undefined
  readonly toolCallId?: string | undefined
  readonly payload: unknown
}

/** What placing needs off a record. */
export interface PlaceableRecord {
  readonly ts: number
  readonly runId: string
  readonly toolCallId?: string | undefined
}

/** The events that end a tool call. A record made in the call sits above them. */
const CALL_ENDS = new Set([
  'tool.call.completed',
  'tool.call.failed',
  'tool.call.denied',
  'tool.call.expired',
])

/**
 * The records to draw under each row, keyed by the row's index in `items`, each
 * row's records in the order given. Pass the records oldest first.
 */
export function placeRecords<E extends AnchorEvent, R extends PlaceableRecord>(
  items: readonly StreamItem<E>[],
  records: readonly R[],
): ReadonlyMap<number, readonly R[]> {
  // Each run's own rows, as indexes into `items`, in the order they appear.
  const rowsOfRun = new Map<string, number[]>()
  for (const [index, item] of items.entries()) {
    if (item.kind !== 'event' || item.event.runId === undefined) continue
    const rows = rowsOfRun.get(item.event.runId)
    if (rows === undefined) rowsOfRun.set(item.event.runId, [index])
    else rows.push(index)
  }

  const placed = new Map<number, R[]>()
  for (const record of records) {
    const rows = rowsOfRun.get(record.runId)
    if (rows === undefined) continue
    const at = anchorOf(items, rows, record)
    if (at === undefined) continue
    const under = placed.get(at)
    if (under === undefined) placed.set(at, [record])
    else under.push(record)
  }
  return placed
}

function anchorOf<E extends AnchorEvent>(
  items: readonly StreamItem<E>[],
  rows: readonly number[],
  record: PlaceableRecord,
): number | undefined {
  const eventAt = (index: number): E | undefined => {
    const item = items[index]
    return item?.kind === 'event' ? item.event : undefined
  }

  if (record.toolCallId !== undefined) {
    const call = rows.filter((index) => eventAt(index)?.toolCallId === record.toolCallId)
    if (call.length > 0) {
      const before = call.filter((index) => {
        const event = eventAt(index)
        return event !== undefined && event.ts <= record.ts && !CALL_ENDS.has(event.type)
      })
      return before.at(-1) ?? call[0]
    }
  }

  const before = rows.filter((index) => (eventAt(index)?.ts ?? Infinity) <= record.ts)
  return before.at(-1) ?? rows[0]
}

/** How long a record's work took, where the host recorded when it ended. */
export function tookMs(record: {
  readonly ts: number
  readonly endedTs?: number | undefined
}): number | undefined {
  return record.endedTs === undefined ? undefined : record.endedTs - record.ts
}
