/**
 * One shared tail per stream, however many subscribers are watching.
 *
 * Without this, every live reader runs its own poll loop against the driver,
 * and the query load grows with the number of viewers. The hub runs one loop
 * per stream, hands each batch to every subscriber, and drops the loop when
 * the last subscriber leaves.
 *
 * The loop does not poll on a fixed clock. It sleeps until something says the
 * stream may have grown — a poke from a writer in this process, a hint from
 * `driver.watch` — and keeps a slow poll only as a backstop, because a hint
 * may be lost and a lost hint must cost latency, never data.
 */

import type { LogRecord, StorageDriver } from './driver.js'
import type { LogNotifier } from './notifier.js'
import { streamKey, type StreamId } from './stream.js'

/**
 * Why a subscription stopped without its owner closing it.
 *
 * @stable
 */
export type StreamEndReason =
  | { readonly kind: 'closed' }
  | { readonly kind: 'failed'; readonly error: unknown }

/**
 * Where a subscriber starts, and the callbacks that receive records and errors.
 *
 * @stable
 */
export interface SubscribeOptions {
  /** First seq wanted, inclusive. Values below 1 are clamped to 1. */
  readonly fromSeq: number
  /** Records in seq order, never empty, never one already delivered. */
  readonly onRecords: (records: readonly LogRecord[]) => void
  /**
   * Called once, when this subscriber has been handed everything the log held
   * when it joined. Its own catch-up finishing, not the hub's.
   */
  readonly onCaughtUp?: () => void
  /** Called once when delivery stops for any reason other than `close()`. */
  readonly onEnd?: (reason: StreamEndReason) => void
}

/**
 * One subscriber's hold on a stream. Close it to stop delivery.
 *
 * @stable
 */
export interface StreamSubscription {
  /** Stops delivery and drops this subscriber's hold on the shared tail. */
  close(): void
}

/**
 * How the hub batches reads and how often it polls as a backstop.
 *
 * @stable
 */
export interface StreamHubOptions {
  /** Records per read. Defaults to 256. */
  readonly batchSize?: number
  /**
   * Base backstop delay. When absent, the hub picks per stream: 1s once a
   * wake source has proven itself, 250ms before that.
   */
  readonly pollIntervalMs?: number
  /**
   * Longest backstop delay the backoff may reach. When absent: 8x an explicit
   * `pollIntervalMs`, else 30s with a proven wake source and 2s without.
   */
  readonly maxPollIntervalMs?: number
  /** Poked by writers in this process when a flush lands. */
  readonly notifier?: LogNotifier
  /**
   * Starts every stream on the slow backstop, rather than waiting for a first
   * poke to prove a wake source covers it. For deployments that guarantee
   * coverage — without that guarantee, a stream whose writer was never wired
   * to the notifier would sit on the slow schedule and feel broken.
   */
  readonly trustedWake?: boolean
  /** Consecutive read failures before every subscriber is dropped. Defaults to 5. */
  readonly maxReadAttempts?: number
  /** First retry delay after a failed read, doubling per attempt. Defaults to 100ms. */
  readonly retryBaseMs?: number
  /** Source of jitter, injectable so a test can pin it. Defaults to `Math.random`. */
  readonly random?: () => number
}

interface Sub {
  readonly entry: Entry
  readonly options: SubscribeOptions
  /** Highest seq handed to `onRecords`. Starts at `fromSeq - 1`. */
  lastDelivered: number
  /** The hub's position when this subscriber joined — where its own paging ends. */
  readonly catchUpTarget: number
  /** Live broadcasts received while still paging history. */
  buffer: LogRecord[]
  catchingUp: boolean
  caughtUpFired: boolean
  closed: boolean
}

interface Entry {
  readonly key: string
  readonly stream: StreamId
  /** Highest seq the shared loop has read and broadcast. */
  observedSeq: number
  /** The most recently completed shared read came back short. */
  atEnd: boolean
  readonly subscribers: Set<Sub>
  readonly controller: AbortController
  /** A poke arrived while no wait was pending; the next wait skips sleeping. */
  wakePending: boolean
  /** Resolves the wait currently sleeping, when one is. */
  wakeWaiter: (() => void) | undefined
  /** Consecutive shared reads that returned nothing; drives the backoff. */
  emptyReads: number
  /** A poke has actually arrived for this entry, so the backstop may go slow. */
  hasPushWake: boolean
  failure: unknown
  loop: Promise<void>
}

const DEFAULT_BATCH_SIZE = 256
const PUSH_BASE_MS = 1000
const PUSH_CAP_MS = 30_000
const POLL_BASE_MS = 250
const POLL_CAP_MS = 2000
const DEFAULT_MAX_READ_ATTEMPTS = 5
const DEFAULT_RETRY_BASE_MS = 100

/**
 * Follows streams for many subscribers at once. It reads each stream once,
 * however many subscribers it has, and wakes when a writer saves.
 *
 * @stable
 */
export class StreamHub {
  readonly #driver: StorageDriver
  readonly #options: StreamHubOptions
  readonly #entries = new Map<string, Entry>()
  /** Every in-flight catch-up, so `close()` can wait for their reads to settle. */
  readonly #catchUps = new Set<Promise<void>>()
  #closed = false

  constructor(driver: StorageDriver, options: StreamHubOptions = {}) {
    this.#driver = driver
    this.#options = options
  }

  /**
   * Starts delivering `stream` to this subscriber from `fromSeq`.
   *
   * Synchronous on purpose: the subscriber joins the live broadcast before
   * anything can be broadcast past it, then pages history itself. That order
   * is what makes a late joiner lose nothing.
   */
  subscribe(stream: StreamId, options: SubscribeOptions): StreamSubscription {
    if (this.#closed) {
      // Shutting down. End the subscription cleanly instead of throwing at a
      // caller that is likely tearing down too.
      queueMicrotask(() => {
        try {
          options.onEnd?.({ kind: 'closed' })
        } catch {
          // The subscriber is gone either way.
        }
      })
      return { close: () => {} }
    }

    const fromSeq = Math.max(1, Math.floor(options.fromSeq))
    const key = streamKey(stream)
    let entry = this.#entries.get(key)
    if (entry === undefined) {
      // A fresh entry starts just behind the first subscriber, so the shared
      // loop never re-reads history nobody asked for.
      entry = this.#createEntry(key, stream, fromSeq - 1)
      this.#entries.set(key, entry)
      this.#attachWakeSources(entry)
      entry.loop = this.#runLoop(entry)
    }

    const sub: Sub = {
      entry,
      options,
      lastDelivered: fromSeq - 1,
      catchUpTarget: entry.observedSeq,
      buffer: [],
      catchingUp: true,
      caughtUpFired: false,
      closed: false,
    }
    // Attach before the first await anywhere: nothing can be broadcast
    // between snapshotting `catchUpTarget` and this add.
    entry.subscribers.add(sub)
    const catchUp = this.#runCatchUp(sub)
    this.#catchUps.add(catchUp)
    void catchUp.finally(() => this.#catchUps.delete(catchUp))

    return { close: () => this.#unsubscribe(sub) }
  }

  /** Stops every loop and ends every subscription with `{ kind: 'closed' }`. */
  async close(): Promise<void> {
    this.#closed = true
    const entries = [...this.#entries.values()]
    this.#entries.clear()
    for (const entry of entries) {
      for (const sub of Array.from(entry.subscribers)) {
        if (sub.closed) continue
        sub.closed = true
        try {
          sub.options.onEnd?.({ kind: 'closed' })
        } catch {
          // Shutdown continues regardless.
        }
      }
      entry.subscribers.clear()
      entry.controller.abort()
    }
    // Wait for the loops and any catch-up reads, so no read is in flight
    // against a driver the caller is about to close.
    await Promise.all(entries.map((entry) => entry.loop))
    await Promise.all(this.#catchUps)
  }

  #createEntry(key: string, stream: StreamId, observedSeq: number): Entry {
    return {
      key,
      stream,
      observedSeq,
      atEnd: false,
      subscribers: new Set(),
      controller: new AbortController(),
      wakePending: false,
      wakeWaiter: undefined,
      emptyReads: 0,
      hasPushWake: this.#options.trustedWake === true,
      failure: undefined,
      loop: Promise.resolve(),
    }
  }

  #attachWakeSources(entry: Entry): void {
    const notifier = this.#options.notifier
    if (notifier !== undefined) {
      const unsubscribe = notifier.watch(entry.stream, (tailSeq) => {
        this.#pokeFromPush(entry, tailSeq)
      })
      entry.controller.signal.addEventListener('abort', unsubscribe, { once: true })
    }
    const watch = this.#driver.watch?.bind(this.#driver)
    if (watch !== undefined) {
      watch(
        entry.stream,
        (tailSeq) => {
          this.#pokeFromPush(entry, tailSeq)
        },
        entry.controller.signal,
      ).catch(() => {
        // A dead watch must not kill the loop. The backstop still delivers,
        // just slower.
      })
    }
  }

  /** A hint arrived from a wake source: prove the source, then maybe re-read. */
  #pokeFromPush(entry: Entry, tailSeq: number): void {
    entry.hasPushWake = true
    if (tailSeq > entry.observedSeq) this.#poke(entry)
  }

  #poke(entry: Entry): void {
    entry.wakePending = true
    entry.emptyReads = 0
    entry.wakeWaiter?.()
  }

  /** The one loop that reads this stream. Reads never overlap, by construction. */
  async #runLoop(entry: Entry): Promise<void> {
    // The signal flips from outside the loop; the linter cannot see that.
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition
    while (!entry.controller.signal.aborted) {
      let batch: readonly LogRecord[]
      try {
        // Each read starts where the last ended, so they cannot run in parallel.
        // oxlint-disable-next-line eslint/no-await-in-loop
        batch = await this.#readWithRetry(entry)
      } catch (error) {
        this.#failEntry(entry, error)
        return
      }
      if (entry.controller.signal.aborted) return

      entry.atEnd = batch.length < this.#batchSize()
      if (batch.length > 0) {
        entry.emptyReads = 0
        this.#broadcast(entry, batch)
      } else {
        entry.emptyReads += 1
      }
      // Covers a read that returned nothing, where nobody was delivered to.
      for (const sub of Array.from(entry.subscribers)) this.#maybeFireCaughtUp(sub)

      if (entry.atEnd) {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await this.#waitForWake(entry)
      }
    }
  }

  /**
   * Reads the next batch, retrying a few times with backoff. Only a run of
   * consecutive failures — no success in between — escapes as a throw.
   */
  async #readWithRetry(entry: Entry): Promise<readonly LogRecord[]> {
    const maxAttempts = this.#options.maxReadAttempts ?? DEFAULT_MAX_READ_ATTEMPTS
    const retryBase = this.#options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS
    let attempt = 0
    for (;;) {
      try {
        // Retrying the same read, so these are sequential by nature.
        // oxlint-disable-next-line eslint/no-await-in-loop
        return await this.#driver.read(entry.stream, entry.observedSeq + 1, this.#batchSize())
      } catch (error) {
        if (entry.controller.signal.aborted) return []
        attempt += 1
        if (attempt >= maxAttempts) throw error
        // oxlint-disable-next-line eslint/no-await-in-loop
        await this.#sleep(retryBase * 2 ** (attempt - 1) * this.#jitter(), entry.controller.signal)
      }
    }
  }

  /** Waits for a poke or the backstop timer, whichever comes first. */
  async #waitForWake(entry: Entry): Promise<void> {
    // A poke that landed during the read collapses into one immediate re-read,
    // no matter how many arrived.
    if (entry.wakePending) {
      entry.wakePending = false
      return
    }
    const delayMs = this.#backstopDelay(entry)
    await new Promise<void>((resolve) => {
      let settled = false
      const settle = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        entry.controller.signal.removeEventListener('abort', settle)
        entry.wakeWaiter = undefined
        // oxlint-disable-next-line promise/no-multiple-resolved -- the `settled` flag above lets only the first caller through
        resolve()
      }
      const timer = setTimeout(settle, delayMs)
      // A forgotten hub must not hold the process open.
      timer.unref()
      entry.wakeWaiter = settle
      entry.controller.signal.addEventListener('abort', settle, { once: true })
    })
    entry.wakePending = false
  }

  /** Doubles per empty read from a base to a cap, jittered so streams spread out. */
  #backstopDelay(entry: Entry): number {
    const explicit = this.#options.pollIntervalMs
    const base = explicit ?? (entry.hasPushWake ? PUSH_BASE_MS : POLL_BASE_MS)
    const cap = Math.max(
      base,
      this.#options.maxPollIntervalMs ??
        (explicit !== undefined ? explicit * 8 : entry.hasPushWake ? PUSH_CAP_MS : POLL_CAP_MS),
    )
    const doubled = base * 2 ** Math.max(0, entry.emptyReads - 1)
    return Math.min(cap, doubled) * this.#jitter()
  }

  /** From the shared loop only: contiguous records, all past `observedSeq`. */
  #broadcast(entry: Entry, records: readonly LogRecord[]): void {
    const last = records.at(-1)
    if (last === undefined) return
    entry.observedSeq = last.seq
    // Snapshot: a callback may close its own subscription mid-delivery.
    for (const sub of Array.from(entry.subscribers)) {
      if (sub.catchingUp) sub.buffer.push(...records)
      else this.#deliver(sub, records)
    }
  }

  #deliver(sub: Sub, records: readonly LogRecord[]): void {
    if (sub.closed) return
    // The one dedupe in the hub. It drops what this subscriber already has —
    // including everything below its `fromSeq`, which starts `lastDelivered`.
    const fresh = records.filter((record) => record.seq > sub.lastDelivered)
    const last = fresh.at(-1)
    if (last === undefined) return
    // Advanced before the callback, so a re-entrant close cannot rewind it.
    sub.lastDelivered = last.seq
    try {
      sub.options.onRecords(fresh)
    } catch (error) {
      // One subscriber's broken sink must not stop its siblings.
      this.#failSubscriber(sub, error)
      return
    }
    this.#maybeFireCaughtUp(sub)
  }

  /** Pages history up to where the hub stood when this subscriber joined. */
  async #runCatchUp(sub: Sub): Promise<void> {
    const entry = sub.entry
    try {
      while (sub.lastDelivered < sub.catchUpTarget) {
        // Paging: each read starts where the last one ended.
        // oxlint-disable-next-line eslint/no-await-in-loop
        const batch = await this.#driver.read(
          entry.stream,
          sub.lastDelivered + 1,
          this.#batchSize(),
        )
        if (sub.closed) return
        // Records past the target are the live loop's to deliver; the buffer
        // already holds them or will.
        this.#deliver(
          sub,
          batch.filter((record) => record.seq <= sub.catchUpTarget),
        )
        if (sub.closed) return
        if (batch.length < this.#batchSize()) {
          // The log ended before the target: records that existed when we
          // joined are gone. Skip the hole rather than wedge this subscriber,
          // which would otherwise never report itself caught up.
          sub.lastDelivered = Math.max(sub.lastDelivered, sub.catchUpTarget)
          break
        }
      }
      if (sub.closed) return
      // One synchronous run from here down. A broadcast can only interleave at
      // an await, so nothing lands in a buffer that was already emptied.
      const pending = sub.buffer
      sub.buffer = []
      sub.catchingUp = false
      this.#deliver(sub, pending)
      this.#maybeFireCaughtUp(sub)
    } catch (error) {
      this.#failSubscriber(sub, error)
    }
  }

  /**
   * Caught up means: this subscriber's own paging is done, it holds everything
   * the hub has read, and the hub's last read hit the end of the log. Never
   * the hub being idle alone — a joiner still paging history is not caught up.
   */
  #maybeFireCaughtUp(sub: Sub): void {
    if (sub.caughtUpFired || sub.catchingUp || sub.closed) return
    const entry = sub.entry
    if (!entry.atEnd || sub.lastDelivered < entry.observedSeq) return
    sub.caughtUpFired = true
    try {
      sub.options.onCaughtUp?.()
    } catch (error) {
      this.#failSubscriber(sub, error)
    }
  }

  #unsubscribe(sub: Sub): void {
    if (sub.closed) return
    sub.closed = true
    sub.entry.subscribers.delete(sub)
    this.#evictIfEmpty(sub.entry)
  }

  #failSubscriber(sub: Sub, error: unknown): void {
    if (sub.closed) return
    sub.closed = true
    sub.entry.subscribers.delete(sub)
    try {
      sub.options.onEnd?.({ kind: 'failed', error })
    } catch {
      // The subscriber is already being dropped.
    }
    this.#evictIfEmpty(sub.entry)
  }

  /** The whole stream gave out: end everyone, and evict so a retry starts fresh. */
  #failEntry(entry: Entry, error: unknown): void {
    entry.failure = error
    for (const sub of Array.from(entry.subscribers)) {
      if (sub.closed) continue
      sub.closed = true
      try {
        sub.options.onEnd?.({ kind: 'failed', error })
      } catch {
        // Keep going: every subscriber must hear the end.
      }
    }
    entry.subscribers.clear()
    this.#evict(entry)
  }

  #evictIfEmpty(entry: Entry): void {
    if (entry.subscribers.size === 0) this.#evict(entry)
  }

  /** Dropping the entry stops its loop, timer, and wake sources via the signal. */
  #evict(entry: Entry): void {
    if (this.#entries.get(entry.key) === entry) this.#entries.delete(entry.key)
    entry.controller.abort()
  }

  #batchSize(): number {
    return this.#options.batchSize ?? DEFAULT_BATCH_SIZE
  }

  #jitter(): number {
    const random = this.#options.random ?? Math.random
    return 0.8 + random() * 0.4
  }

  /** Sleeps, waking early when the entry's signal aborts. */
  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve()
        return
      }
      const settle = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', settle)
        // oxlint-disable-next-line promise/no-multiple-resolved -- timer and abort listener each cancel the other before resolving
        resolve()
      }
      const timer = setTimeout(settle, ms)
      timer.unref()
      signal.addEventListener('abort', settle, { once: true })
    })
  }
}
