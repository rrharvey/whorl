/**
 * Where the arrow keys can stand in the stream.
 *
 * Every recorded event is a stop, and so is each way forward at a split: a
 * reader walking down with the keyboard has to be able to reach the choices
 * rather than step over them. A stop is named by what it points at — an
 * event's place in the path, or a fork's node and the branch's first message —
 * never by a position in the list, which moves whenever a choice rebuilds the
 * path.
 *
 * A lens dims the rows it is not looking for — for a tool call, every row but
 * the one where it ended. Dimmed rows keep their stop, so a click still
 * reaches them and the cursor can still be sitting on one, but the arrow keys
 * pass over them.
 */

import type { StreamEvent, StreamItem } from './stream.js'

export type Cursor =
  | { readonly kind: 'event'; readonly eventIndex: number }
  | { readonly kind: 'option'; readonly atNodeId: string; readonly nodeId: string }

/** A place the cursor can stand, and whether the arrow keys will stop there. */
export interface Stop {
  readonly at: Cursor
  readonly lit: boolean
}

/**
 * Every place the cursor can stand, in the order they appear on screen.
 *
 * A way forward at a split is always lit. It is a way of moving, not a record
 * of something that happened, so no lens has an opinion about it — and a
 * reader who could not reach the choices with the keyboard could not change
 * which path they are reading.
 */
export function cursorStops<E extends StreamEvent>(
  items: readonly StreamItem<E>[],
  lit: (event: E) => boolean = () => true,
): Stop[] {
  const stops: Stop[] = []
  let eventIndex = 0
  for (const item of items) {
    if (item.kind === 'event') {
      stops.push({ at: { kind: 'event', eventIndex }, lit: lit(item.event) })
      eventIndex += 1
      continue
    }
    for (const option of item.options) {
      stops.push({
        at: { kind: 'option', atNodeId: item.atNodeId, nodeId: option.nodeId },
        lit: true,
      })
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
 * One step up or down, onto the next lit row. With nothing selected the first
 * key opens the list at whichever end it was pressed from. With nothing lit
 * ahead — the end of the list, or a lens that matches nothing further on —
 * the cursor stays where it is.
 *
 * Starting from a dimmed row works the same way, which is what a lens turned
 * on under the cursor leaves behind: the next key moves to the nearest lit row
 * in the direction of travel rather than jumping to an end of the list.
 */
export function stepCursor(
  stops: readonly Stop[],
  current: Cursor | undefined,
  by: number,
): Cursor | undefined {
  if (stops.length === 0) return undefined
  const found = stops.findIndex((stop) => sameCursor(stop.at, current))
  // Off the list altogether counts as standing just outside the end the key
  // came from, so the first step lands on the first lit row.
  const from = found >= 0 ? found : by > 0 ? -1 : stops.length
  for (let index = from + by; index >= 0 && index < stops.length; index += by) {
    const stop = stops[index]
    if (stop?.lit === true) return stop.at
  }
  return current
}
