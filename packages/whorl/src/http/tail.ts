/**
 * Watching a stream live, as decoded events.
 *
 * The shared tail loop lives in the hub (`@rrharvey/whorl/log`), one per
 * stream no matter how many connections watch it. This adapter is the HTTP
 * host's half: subscribe, decode each record, and hand durable events to the
 * caller in order.
 */

import { type DurableEvent } from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import type { StreamHub, StreamId } from '../log/index.js'

export interface TailOptions {
  readonly signal?: AbortSignal
  /** Called once, when the subscriber has been handed everything the log held when it joined. */
  readonly onCaughtUp?: () => void
}

/**
 * Delivers `stream` from `fromSeq` forward, calling `onEvent` for each
 * durable event in order. Resolves when `options.signal` aborts or the hub
 * shuts down, and rejects if the hub gives up on the stream.
 */
export function tailStream(
  hub: StreamHub,
  stream: StreamId,
  fromSeq: number,
  onEvent: (event: DurableEvent) => void,
  options: TailOptions = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const signal = options.signal
    if (signal?.aborted === true) {
      resolve()
      return
    }
    const subscription = hub.subscribe(stream, {
      fromSeq,
      onRecords: (records) => {
        for (const record of records) {
          const decoded = decodeEvent(record.bytes)
          // Transient events never enter the log, so one here is a driver's mistake.
          if (decoded.ok && decoded.value.durability === 'durable') onEvent(decoded.value)
        }
      },
      ...(options.onCaughtUp === undefined ? {} : { onCaughtUp: options.onCaughtUp }),
      onEnd: (reason) => {
        signal?.removeEventListener('abort', onAbort)
        if (reason.kind === 'closed') resolve()
        else reject(new Error('stream tail failed', { cause: reason.error }))
      },
    })
    function onAbort(): void {
      subscription.close()
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
