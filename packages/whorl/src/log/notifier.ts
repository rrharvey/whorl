/**
 * Tells readers in this process that a stream just grew, so they can read now
 * instead of waiting for their next poll.
 *
 * A notification is a hint, never data. It carries how far the stream now
 * reaches; the records themselves always come from `StorageDriver.read`. So a
 * hint that is late, repeated, or lost costs a reader some latency and nothing
 * else — every reader still polls as a backstop.
 */

import { streamKey, type StreamId } from './stream.js'

/**
 * Told that a stream is durable through `tailSeq`. The number is a hint, never data.
 *
 * @stable
 */
export type AppendListener = (tailSeq: number) => void

/**
 * Fan-out for "this stream just grew".
 *
 * An interface rather than a class so a host can swap in an implementation
 * that crosses processes — say, one backed by Redis pub/sub. Because a hint
 * may be lost without harm, even an unreliable transport is a correct one.
 *
 * @stable
 */
export interface LogNotifier {
  /** Returns an unsubscribe function. */
  watch(stream: StreamId, listener: AppendListener): () => void

  /**
   * Says `stream` now holds records through `tailSeq`. Must never throw; a
   * stale or repeated number is fine.
   */
  notify(stream: StreamId, tailSeq: number): void
}

/**
 * The in-process implementation, and the default everywhere.
 *
 * This only reaches listeners in the same process. A second process appending
 * to the same stream is invisible to it — that gap is covered by
 * `StorageDriver.watch`, a cross-process notifier, and the backstop poll.
 *
 * @stable
 */
export class LocalLogNotifier implements LogNotifier {
  readonly #listeners = new Map<string, Set<AppendListener>>()

  watch(stream: StreamId, listener: AppendListener): () => void {
    const key = streamKey(stream)
    let listeners = this.#listeners.get(key)
    if (listeners === undefined) {
      listeners = new Set()
      this.#listeners.set(key, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.#listeners.delete(key)
    }
  }

  notify(stream: StreamId, tailSeq: number): void {
    for (const listener of this.#listeners.get(streamKey(stream)) ?? []) {
      // A listener that throws must not break the caller. `notify` runs inside
      // the writer's flush path, and a rejection there would permanently poison
      // the writer — one bad reader would stop the whole process writing.
      try {
        listener(tailSeq)
      } catch {
        // Nothing to do: the hint is best-effort and the backstop poll covers it.
      }
    }
  }
}
