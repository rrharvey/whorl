/**
 * Where an event sits among the splits on the path on screen, for the panel of a
 * message. Framework-free.
 */

import type { StreamEvent, StreamItem } from './stream.js'

/** Which way was taken at the last split before this event. */
export function branchReason<E extends StreamEvent>(
  items: readonly StreamItem<E>[],
  event: E,
): string | undefined {
  let reason: string | undefined
  for (const item of items) {
    if (item.kind === 'event') {
      if (item.event === event) return reason
      continue
    }
    reason = item.options.find((option) => option.chosen)?.reason
  }
  return reason
}

/** How many splits are still to come on the path on screen. */
export function forksAhead<E extends StreamEvent>(
  items: readonly StreamItem<E>[],
  event: E,
): number {
  const at = items.findIndex((item) => item.kind === 'event' && item.event === event)
  if (at < 0) return 0
  return items.slice(at).filter((item) => item.kind === 'fork').length
}
