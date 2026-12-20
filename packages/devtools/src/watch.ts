/**
 * Watching every stream a conversation writes, and saying only that one of
 * them grew.
 *
 * ## Why it says so little
 *
 * It would be possible to send each new event down the wire in the shape the
 * canvas draws. It would also mean rebuilding, here, the fold that
 * `conversationTimeline` already does — and rebuilding it worse, because some
 * of what that fold knows comes from having read the whole conversation, which
 * a connection watching only what arrives after it joined has not done.
 *
 * So this says "something changed" and nothing else. The reader answers by
 * asking for the timeline again, which is the same request it made on the way
 * in, and folds what comes back into what it already has. One description of
 * an event exists, in one place, and the live screen and the reloaded screen
 * cannot drift apart because they are built by the same code.
 *
 * ## What it watches
 *
 * A conversation has its own stream plus one per run, and a run's stream
 * appears the moment that run writes its first event. So the set being watched
 * is not fixed: every time the conversation stream grows, the driver is asked
 * again which streams exist, and any new one is picked up. Asking the driver
 * beats reading run ids out of event payloads — a sub-run has a stream of its
 * own that the conversation may never mention.
 */

import type {
  ConversationScope,
  StorageDriver,
  StreamHub,
  StreamId,
  StreamSubscription,
} from '@rrharvey/whorl/log'
import { streamKey } from '@rrharvey/whorl/log/advanced'

/**
 * How long to gather changes before saying anything. A run writing ten events
 * in the same millisecond should cost the reader one look, not ten.
 */
const COALESCE_MS = 100

export interface ConversationWatchOptions {
  readonly driver: StorageDriver
  readonly hub: StreamHub
  readonly scope: ConversationScope
  /** Stops the watch. Aborting is the only way it ends from outside. */
  readonly signal: AbortSignal
  /**
   * One of this conversation's streams grew. Called at most once per
   * {@link COALESCE_MS}, and never after the watch has stopped.
   */
  readonly onChanged: () => void
}

/**
 * Watches until `signal` aborts or the hub shuts down. Never rejects: a stream
 * that fails is dropped and picked up again on the next look, because a dev
 * tool going quiet is worse than a dev tool repeating itself.
 */
export function watchConversation(options: ConversationWatchOptions): Promise<void> {
  const { driver, hub, scope, signal } = options

  return new Promise<void>((resolve) => {
    const subscriptions = new Map<string, StreamSubscription>()
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let scanning = false
    let scanAgain = false

    function stop(): void {
      if (stopped) return
      stopped = true
      if (timer !== undefined) clearTimeout(timer)
      for (const subscription of subscriptions.values()) subscription.close()
      subscriptions.clear()
      signal.removeEventListener('abort', stop)
      // oxlint-disable-next-line promise/no-multiple-resolved -- the `stopped` flag above lets only the first caller through
      resolve()
    }

    function markChanged(): void {
      if (stopped || timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        if (!stopped) options.onChanged()
      }, COALESCE_MS)
      // A forgotten watch must not hold the process open.
      timer.unref()
    }

    function tail(stream: StreamId): void {
      if (stopped) return
      const key = streamKey(stream)
      if (subscriptions.has(key)) return
      subscriptions.set(
        key,
        hub.subscribe(stream, {
          // From the beginning, because there is no cheaper way to learn where
          // a stream currently ends, and the reader's own cursor is a whole
          // timeline rather than a seq per stream. It costs one pass over the
          // conversation per connection, which is what opening the screen cost
          // anyway.
          //
          // Runs that finished long ago are watched too, and they will never
          // grow again — so each one sits on the hub's slow re-read for as long
          // as the screen is open. On a local database that is cheap, and
          // leaving them out would mean deciding a run is over, which is a
          // thing to read from the log rather than assume.
          fromSeq: 1,
          onRecords: () => {
            markChanged()
            // A run's first event lands after the conversation records that
            // the run started, so growth here is when a new stream may exist.
            if (stream.scope === 'conversation') scanStreams()
          },
          onEnd: (reason) => {
            if (reason.kind === 'closed') {
              // The hub is shutting down, so nothing more is coming for any
              // stream, not just this one.
              stop()
              return
            }
            // One stream gave out. Forgetting it is what lets the next look
            // subscribe to it again.
            subscriptions.delete(key)
          },
        }),
      )
    }

    function scanStreams(): void {
      if (stopped) return
      if (scanning) {
        scanAgain = true
        return
      }
      scanning = true
      void (async () => {
        try {
          const streams = await driver.listStreams(scope)
          for (const stream of streams) {
            if (stream.scope === 'run') tail(stream)
          }
        } catch {
          // The next growth on the conversation stream looks again.
        }
        scanning = false
        if (scanAgain) {
          scanAgain = false
          scanStreams()
        }
      })()
    }

    if (signal.aborted) {
      stop()
      return
    }
    signal.addEventListener('abort', stop, { once: true })

    tail({ scope: 'conversation', ...scope })
    scanStreams()
  })
}
