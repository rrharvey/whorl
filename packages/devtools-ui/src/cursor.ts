/**
 * Where the arrow keys can stand in the stream.
 *
 * Every recorded event is a stop, and so is each way forward at a split: a
 * reader walking down with the keyboard has to be able to reach the choices
 * rather than step over them. A stop is named by what it points at — an
 * event's place in the path, or a fork's node and the branch's first message —
 * never by a position in the list, which moves whenever a choice rebuilds the
 * path.
 */

import type { StreamItem } from './stream.js'

export type Cursor =
  | { readonly kind: 'event'; readonly eventIndex: number }
  | { readonly kind: 'option'; readonly atNodeId: string; readonly nodeId: string }

/** Every place the cursor can stand, in the order they appear on screen. */
export function cursorStops(items: readonly StreamItem[]): Cursor[] {
  const stops: Cursor[] = []
  let eventIndex = 0
  for (const item of items) {
    if (item.kind === 'event') {
      stops.push({ kind: 'event', eventIndex })
      eventIndex += 1
      continue
    }
    for (const option of item.options) {
      stops.push({ kind: 'option', atNodeId: item.atNodeId, nodeId: option.nodeId })
    }
  }
  return stops
}

export function sameCursor(a: Cursor | undefined, b: Cursor | undefined): boolean {
  if (a === undefined || b === undefined) return false
  if (a.kind === 'event' && b.kind === 'event') return a.eventIndex === b.eventIndex
  if (a.kind === 'option' && b.kind === 'option') {
    return a.atNodeId === b.atNodeId && a.nodeId === b.nodeId
  }
  return false
}

/**
 * One step up or down. With nothing selected the first key opens the list at
 * whichever end it was pressed from; at either end the cursor stays put.
 */
export function stepCursor(
  stops: readonly Cursor[],
  current: Cursor | undefined,
  by: number,
): Cursor | undefined {
  if (stops.length === 0) return undefined
  const at = stops.findIndex((stop) => sameCursor(stop, current))
  if (at < 0) return by > 0 ? stops[0] : stops[stops.length - 1]
  return stops[Math.min(Math.max(at + by, 0), stops.length - 1)]
}
