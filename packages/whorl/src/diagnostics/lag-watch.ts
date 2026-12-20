/**
 * Publishing how far behind a reader is, on a schedule.
 *
 * `readerLag` computes the number and, before this, nothing called it. That gap
 * is what makes a stalled projection dangerous rather than merely slow:
 * two-phase deletion destroys a record once every registered reader has passed
 * it, so a reader that stops forever pins the watermark where it stopped and
 * nobody is told. The number existing is not the same as somebody looking at
 * it.
 *
 * It is also the only way the one configuration mistake diagnostics can cause
 * becomes visible. Listing this sink in the deletion register would freeze every
 * conversation's destruction, and it would look exactly like a reader that has
 * never got started — a missing checkpoint row either way. What shows it is one
 * reader whose lag is the whole length of every stream, forever.
 *
 * The cost is worth knowing before setting a short interval: lag is found by
 * reading forward from the checkpoint, so a reader that stopped a month ago is
 * both the one worth asking about and the most expensive to ask about.
 */

import type { StorageDriver, StreamId } from '../log/index.js'
import { readerLag } from '../log/index.js'
import { messageOf } from './fault.js'
import type { DiagnosticSink } from './sink.js'
import { safeSink } from './sink.js'

/**
 * Which readers and streams to watch, where to report, and how often.
 *
 * @stable
 */
export interface LagWatchConfig {
  readonly driver: StorageDriver
  readonly sink: DiagnosticSink
  /** The readers to ask about — the same names the deletion register holds. */
  readonly readers: readonly string[]
  /** The streams to ask about. */
  readonly streams: readonly StreamId[]
  /** How often. Defaults to 60s, because the walk is not free. */
  readonly intervalMs?: number
  /**
   * Records behind before a fault is reported. Defaults to 0, which reports
   * every reader that is behind at all.
   *
   * A host that meters a busy log wants this well above zero: a reader one
   * batch behind is a reader doing its job.
   */
  readonly threshold?: number
  /** Injectable so a test gets fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * A running check on how far readers are behind. Stop it when the host shuts down.
 *
 * @stable
 */
export interface LagWatch {
  /** Reads every reader against every stream once, and reports what is behind. */
  sweep(): Promise<void>
  stop(): void
}

const DEFAULT_INTERVAL_MS = 60_000

/**
 * Starts sweeping on an interval. Call `sweep` directly to do one by hand,
 * which is what a test and a health endpoint both want.
 *
 * @stable
 */
export function watchReaderLag(config: LagWatchConfig): LagWatch {
  const sink = safeSink(config.sink)
  const now = config.now ?? Date.now
  const threshold = config.threshold ?? 0
  const intervalMs = config.intervalMs ?? DEFAULT_INTERVAL_MS
  let stopped = false

  async function sweep(): Promise<void> {
    for (const reader of config.readers) {
      for (const stream of config.streams) {
        if (stopped) return
        try {
          // One reader and one stream at a time. Lag walks the log, so running
          // every pair at once would turn a health check into a load spike.
          // oxlint-disable-next-line eslint/no-await-in-loop
          const lag = await readerLag(config.driver, reader, stream)
          if (lag.lag <= threshold) continue
          sink.emit({
            kind: 'fault',
            at: now(),
            severity: 'warn',
            stream,
            detail: {
              kind: 'reader-lag',
              reader,
              checkpointSeq: lag.checkpointSeq,
              tailSeq: lag.tailSeq,
              lag: lag.lag,
            },
          })
        } catch (error) {
          sink.emit({
            kind: 'fault',
            at: now(),
            severity: 'error',
            stream,
            detail: {
              kind: 'other',
              message: `lag check for ${reader} failed: ${messageOf(error)}`,
            },
            error,
          })
        }
      }
    }
  }

  const timer = setInterval(() => {
    void sweep()
  }, intervalMs)
  // A forgotten watch must not hold the process open.
  timer.unref()

  return {
    sweep,
    stop(): void {
      stopped = true
      clearInterval(timer)
    },
  }
}
