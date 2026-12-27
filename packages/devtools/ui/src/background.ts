/**
 * Asking the server again while nobody touches the screen.
 *
 * An app often runs beside the dev tools and writes to the same database. Its
 * first conversation, and each new one after, reach this screen only by asking.
 */

import { onCleanup, type ResourceFetcherInfo } from 'solid-js'

/** How long the screen waits between looks. */
export const BACKGROUND_INTERVAL_MS = 2000

/** Pass this to a resource's `refetch` to mark the look as nobody's request. */
export const IN_BACKGROUND = 'background'

/** Calls `look` on a timer for as long as the component lives, except in a hidden tab. */
export function lookAgainEvery(
  look: () => void,
  intervalMs: number = BACKGROUND_INTERVAL_MS,
): void {
  const timer = setInterval(() => {
    if (!document.hidden) look()
  }, intervalMs)
  onCleanup(() => clearInterval(timer))
}

/**
 * Wraps a resource's fetcher so that a background look disturbs nothing. The
 * same answer keeps the same object, so no row is drawn again under the
 * pointer. A failed look keeps what is shown, because a dev server that is
 * restarting will answer the next one.
 */
export function keepingWhatIsShown<S, T>(
  fetcher: (source: S) => Promise<T>,
): (source: S, info: ResourceFetcherInfo<T>) => Promise<T> {
  return async (source, { value, refetching }) => {
    if (refetching !== IN_BACKGROUND || value === undefined) return fetcher(source)
    try {
      const next = await fetcher(source)
      return JSON.stringify(next) === JSON.stringify(value) ? value : next
    } catch {
      return value
    }
  }
}
