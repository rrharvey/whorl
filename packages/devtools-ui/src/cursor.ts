/**
 * Where the arrow keys can stand in the stream.
 *
 * Every recorded event is a stop, and so is each way forward at a split: a
 * reader walking down with the keyboard has to be able to reach the choices
 * rather than step over them. A stop is named by what it points at — an
 * the event itself, or a fork's node and the branch's first message — never by
 * a position in the list, which moves whenever a choice rebuilds the path or a
 * new event lands above it.
 *
 * A lens dims the rows it is not looking for — for a tool call, every row but
 * the one where it ended. Dimmed rows keep their stop, so a click still
 * reaches them and the cursor can still be sitting on one, but the arrow keys
 * pass over them.
 */

import type { StreamEvent, StreamItem } from './stream.js'

/**
 * An event is named by `seq` plus the run that wrote it. `seq` counts within
 * one stream, so it repeats across runs — the pair is what is unique. Naming
 * the event rather than its row is what lets the cursor stay put while new
 * events arrive above it.
 */
export type Cursor =
  | { readonly kind: 'event'; readonly seq: number; readonly runId?: string | undefined }
  | { readonly kind: 'option'; readonly atNodeId: string; readonly nodeId: string }

/** The cursor that points at this event. */
export function eventCursor(event: StreamEvent): Cursor {
  return { kind: 'event', seq: event.seq, runId: event.runId }
}

/** Where this event sits in the path, or -1 if it is not on it. */
export function indexOfCursor(events: readonly StreamEvent[], at: Cursor | undefined): number {
  if (at?.kind !== 'event') return -1
  return events.findIndex((event) => event.seq === at.seq && event.runId === at.runId)
}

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
  for (const item of items) {
    if (item.kind === 'event') {
      stops.push({ at: eventCursor(item.event), lit: lit(item.event) })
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
  if (a.kind === 'event' && b.kind === 'event') return a.seq === b.seq && a.runId === b.runId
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
