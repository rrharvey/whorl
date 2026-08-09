/**
 * Watching a stream live, on top of a driver that only offers `read(fromSeq,
 * limit)` — no subscribe, no tail primitive. So this pages forward the same
 * way `readStream` does for catch-up, and once a batch comes back short it
 * just waits a little and reads again. That single loop is both "catch up"
 * and "stay live" — there is no separate mode to switch between.
 *
 * Runs until `signal` aborts. Each caller (one per SSE connection) runs its
 * own independent loop against the same driver; nothing here coordinates
 * across callers.
 */

import { decodeEvent, type DurableEvent } from '@rharvey/whorl-events'
import type { StorageDriver, StreamId } from '@rharvey/whorl-log'

const DEFAULT_POLL_INTERVAL_MS = 200
const DEFAULT_BATCH_SIZE = 256

export interface TailOptions {
  readonly pollIntervalMs?: number
  readonly batchSize?: number
  readonly signal?: AbortSignal
  /** Called once, the first time a batch comes back short — the catch-up-to-live boundary. */
  readonly onCaughtUp?: () => void
}

function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    function settle(): void {
      if (settled) return
      settled = true
      resolve()
    }
    if (signal?.aborted === true) {
      settle()
      return
    }
    function onAbort(): void {
      clearTimeout(timer)
      settle()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      settle()
    }, ms)
    signal?.addEventListener('abort', onAbort)
  })
}

/**
 * Reads `stream` from `fromSeq` forward, calling `onEvent` for each durable
 * event in order, forever — until `options.signal` aborts.
 */
export async function tailStream(
  driver: StorageDriver,
  stream: StreamId,
  fromSeq: number,
  onEvent: (event: DurableEvent) => void,
  options: TailOptions = {},
): Promise<void> {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const signal = options.signal
  let seq = fromSeq
  let caughtUp = false

  // `signal.aborted` flips from outside this loop — the linter can't see that
  // through optional chaining, but the loop re-reads it every iteration.
  // oxlint-disable-next-line eslint/no-unmodified-loop-condition
  while (signal?.aborted !== true) {
    // Paging: each read starts where the last one ended, so these cannot run
    // in parallel.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const batch = await driver.read(stream, seq, batchSize)
    for (const record of batch) {
      const decoded = decodeEvent(record.bytes)
      // Transient events never enter the log, so one here is a driver's mistake.
      if (decoded.ok && decoded.value.durability === 'durable') onEvent(decoded.value)
      seq = record.seq + 1
    }
    if (batch.length < batchSize) {
      if (!caughtUp) {
        caughtUp = true
        options.onCaughtUp?.()
      }
      // oxlint-disable-next-line eslint/no-await-in-loop
      await delay(pollIntervalMs, signal)
    }
  }
}
