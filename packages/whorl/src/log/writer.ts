/**
 * The writer: one ordered buffer, per-scope `seq`, and one primitive.
 *
 * That primitive is "flush through seq N and wait". The whole durability policy
 * is just where it gets called: code waits for it right away after anything
 * with a real-world effect, so that effect is never lost from the log, and
 * lets it batch up otherwise, flushing once at the end of a processing step
 * instead of after every record. There is no second mechanism.
 *
 * The durable-log invariant this exists to hold: the log on disk is always a
 * gapless prefix of the event sequence. No record is durable while an earlier
 * one is not. A crash must never yield an intent record whose causal history is
 * missing.
 */

import type { AppendHandle, LogRecord, OpenOptions, StorageDriver } from './driver.js'
import type { LogNotifier } from './notifier.js'
import { streamKey, type StreamId } from './stream.js'

/**
 * What an append writes: the bytes, or a function that makes them from the
 * `seq` this append is about to take.
 *
 * The callback exists because an event carries its own `seq` inside its own
 * encoded bytes, and this writer is what assigns `seq`. Encoding first would
 * need the number, and assigning first would need the bytes. The callback breaks
 * that circle without teaching this package what an event is.
 *
 * @stable
 */
export type Appendable = Uint8Array | ((seq: number) => Uint8Array)

/**
 * One writer holds one stream. Open it with {@link openWriter}.
 *
 * @stable
 */
export class LogWriter {
  readonly stream: StreamId
  readonly #handle: AppendHandle
  /** Ordered by `seq` ascending, because appends assign and push in order. */
  readonly #buffer: LogRecord[] = []
  readonly #notifier: LogNotifier | undefined
  #nextSeq: number
  #durableSeq: number
  /** Serializes flushes, so two batches never reach the driver out of order. */
  #chain: Promise<void> = Promise.resolve()
  #failure: unknown

  constructor(stream: StreamId, handle: AppendHandle, tailSeq: number, notifier?: LogNotifier) {
    this.stream = stream
    this.#handle = handle
    this.#notifier = notifier
    this.#durableSeq = tailSeq
    this.#nextSeq = tailSeq + 1
  }

  /** The epoch this writer holds. Every append it makes carries it. */
  get epoch(): number {
    return this.#handle.epoch
  }

  /** The highest `seq` on disk. */
  get durableSeq(): number {
    return this.#durableSeq
  }

  /** The highest `seq` assigned, durable or not. */
  get bufferedSeq(): number {
    return this.#nextSeq - 1
  }

  /**
   * Assigns the next `seq` and buffers the record. Nothing reaches disk here.
   *
   * Returns the assigned `seq`, which is what the caller later passes to
   * {@link flushThrough}.
   */
  append(record: Appendable): number {
    if (this.#failure !== undefined) throw this.#failure
    const seq = this.#nextSeq
    // Mint before advancing. A mint that throws must not consume a sequence
    // number, because a number nothing ever writes is a gap the prefix can
    // never close.
    const bytes = typeof record === 'function' ? record(seq) : record
    this.#nextSeq += 1
    this.#buffer.push({ seq, bytes })
    return seq
  }

  /**
   * Makes everything through `seq` durable, in order, and waits.
   *
   * Reaching a barrier does not write one record. It flushes the buffer through
   * that record, which is what keeps the prefix gapless.
   */
  flushThrough(seq: number): Promise<void> {
    const run = async (): Promise<void> => {
      // A flush that failed leaves the buffer at an unknown standing relative
      // to disk, so every later flush fails the same way rather than writing
      // over the gap.
      if (this.#failure !== undefined) throw this.#failure
      if (seq <= this.#durableSeq) return

      const batch = this.#drainThrough(seq)
      const last = batch.at(-1)
      if (last === undefined) return

      try {
        await this.#handle.append(batch)
      } catch (error) {
        this.#failure = error
        throw error
      }
      this.#durableSeq = last.seq
      // Poke readers only after the append resolved: the records are durable
      // and therefore readable. Any earlier and a woken reader finds nothing.
      this.#notifier?.notify(this.stream, last.seq)
    }

    // `then(run, run)` rather than `then(run)`: an earlier flush's rejection
    // belongs to whoever awaited it, and must not skip this one's turn in line.
    const queued = this.#chain.then(run, run)
    this.#chain = queued.catch(() => {})
    return queued
  }

  /** Appends one record and waits for it to land. The tier-1 barrier, in full. */
  async appendDurable(record: Appendable): Promise<number> {
    const seq = this.append(record)
    await this.flushThrough(seq)
    return seq
  }

  /** Flushes everything buffered. A clean shutdown is not a crash. */
  async close(): Promise<void> {
    try {
      await this.flushThrough(this.bufferedSeq)
    } finally {
      await this.#handle.close()
    }
  }

  /** Takes the prefix of the buffer through `seq`, leaving the rest in order. */
  #drainThrough(seq: number): LogRecord[] {
    let count = 0
    while (count < this.#buffer.length) {
      const record = this.#buffer[count]
      if (record === undefined || record.seq > seq) break
      count += 1
    }
    return this.#buffer.splice(0, count)
  }
}

/**
 * What {@link openWriter} takes beyond what the driver's `open` understands.
 *
 * @stable
 */
export interface WriterOptions extends OpenOptions {
  /** Poked after every successful flush, so readers in this process learn at once. */
  readonly notifier?: LogNotifier
}

/**
 * Opens a stream and returns a writer positioned after its durable tail.
 *
 * `seq` recovery reads the tail rather than process memory, which is what makes
 * resume and crash recovery one mechanism. Transient events never consume
 * sequence numbers, so the tail holds every number ever issued and there are no
 * gaps to reason about.
 *
 * @advanced
 */
export async function openWriter(
  driver: StorageDriver,
  stream: StreamId,
  options?: WriterOptions,
): Promise<LogWriter> {
  // The notifier is the framework's, so it stays out of what the driver sees.
  const { notifier, ...openOptions } = options ?? {}
  const opened = await driver.open(stream, openOptions)
  if (!Number.isInteger(opened.tailSeq) || opened.tailSeq < 0) {
    throw new TypeError(
      `driver returned a non-integer tail ${opened.tailSeq} for stream ${streamKey(stream)}`,
    )
  }
  return new LogWriter(stream, opened.handle, opened.tailSeq, notifier)
}
