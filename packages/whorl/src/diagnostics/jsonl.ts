/**
 * A destination that writes records to a file, one JSON object per line.
 *
 * **A destination is not a store.** Diagnostics keeps no store in the sense
 * that matters — no records it must not lose, and no checkpoint claiming it
 * holds them — which is what keeps it out of the deletion register. Where a
 * host chooses to put what it was handed is the host's business, and this is
 * one such choice, shipped because an example that prints to a console teaches
 * nothing about retention.
 *
 * **Nothing blocks in `emit`.** Records go into an array and the call returns.
 * A write is scheduled when the buffer fills or a timer fires, and writes never
 * overlap because each waits on the last. This is why the file is JSON lines
 * and not a SQLite table: the reference driver is `node:sqlite`, which is
 * synchronous, and a synchronous write inside `emit` would put disk latency in
 * the middle of a model call — exactly what a sink that cannot be awaited
 * exists to prevent.
 *
 * **Losing the tail is inside the promise.** A crash between a buffered record
 * and its write loses it. Diagnostics is best-effort and every trace record
 * restates something the log already holds durably, so the loss costs a line of
 * detail and no facts. A sink that could not afford that would need a different
 * shape.
 *
 * **Retention is rotation.** The file rotates at a size and old files are
 * deleted, because short retention is what keeps the promise that a deletion
 * cascade cannot reach — the cascade destroys events, content, and blobs, and
 * has no reach into a host's diagnostics. Nothing here carries content, and
 * these files age out.
 */

import { appendFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DiagnosticRecord } from './record.js'
import type { DiagnosticSink } from './sink.js'

/**
 * Where a {@link JsonlDiagnosticSink} writes, and how it batches.
 *
 * @stable
 */
export interface JsonlSinkOptions {
  /** The file to write. Its directory is created if missing. */
  readonly path: string
  /** Records buffered before a write is scheduled. Defaults to 64. */
  readonly batchSize?: number
  /** How long a partial batch waits before being written. Defaults to 1s. */
  readonly flushIntervalMs?: number
  /** Size at which the file rotates. Defaults to 8MB. */
  readonly maxBytes?: number
  /**
   * Rotated files kept beside the live one. Defaults to 2, so the most that
   * survives is three files' worth.
   *
   * This is the retention policy, and it is deliberately a small number: these
   * records are for looking at an incident that happened recently.
   */
  readonly keepFiles?: number
  /**
   * Records held before the oldest is dropped. Defaults to 10,000.
   *
   * A destination that fell behind without this would grow until the process
   * died, turning a slow disk into an outage. Dropping is what best effort
   * means when the alternative is taking the process down.
   */
  readonly maxBuffered?: number
  /** Told when a write fails, since nothing else will be. Defaults to dropping it. */
  readonly onError?: (error: unknown) => void
}

const DEFAULT_BATCH_SIZE = 64
const DEFAULT_FLUSH_INTERVAL_MS = 1000
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const DEFAULT_KEEP_FILES = 2
const DEFAULT_MAX_BUFFERED = 10_000

/**
 * A sink that writes diagnostic records to a file, one JSON record per line. It
 * buffers records and writes them in batches.
 *
 * @stable
 */
export class JsonlDiagnosticSink implements DiagnosticSink {
  readonly #options: Required<Omit<JsonlSinkOptions, 'onError'>>
  readonly #onError: (error: unknown) => void
  #buffer: string[] = []
  /** Serializes writes, so two batches never reach the file out of order. */
  #chain: Promise<void> = Promise.resolve()
  #timer: NodeJS.Timeout | undefined
  #bytesWritten = 0
  #directoryReady = false
  #closed = false
  /** Records thrown away because the buffer was full. Reported on close. */
  #dropped = 0

  constructor(options: JsonlSinkOptions) {
    this.#options = {
      path: options.path,
      batchSize: options.batchSize ?? DEFAULT_BATCH_SIZE,
      flushIntervalMs: options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
      maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
      keepFiles: options.keepFiles ?? DEFAULT_KEEP_FILES,
      maxBuffered: options.maxBuffered ?? DEFAULT_MAX_BUFFERED,
    }
    this.#onError = options.onError ?? (() => {})
  }

  /** How many records were dropped because the buffer was full. */
  get dropped(): number {
    return this.#dropped
  }

  emit(record: DiagnosticRecord): void {
    if (this.#closed) return
    if (this.#buffer.length >= this.#options.maxBuffered) {
      // Oldest first: during an incident the newest records are the ones being
      // looked for, and the oldest have usually already been written.
      this.#buffer.shift()
      this.#dropped += 1
    }
    this.#buffer.push(JSON.stringify(serializable(record)))
    if (this.#buffer.length >= this.#options.batchSize) {
      this.#schedule()
      return
    }
    this.#startTimer()
  }

  /** Writes everything buffered and waits for it to land. */
  flush(): Promise<void> {
    this.#schedule()
    return this.#chain
  }

  /** Flushes and stops. Further records are dropped. */
  async close(): Promise<void> {
    this.#closed = true
    this.#stopTimer()
    this.#schedule()
    await this.#chain
  }

  #startTimer(): void {
    if (this.#timer !== undefined) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.#schedule()
    }, this.#options.flushIntervalMs)
    // A forgotten sink must not hold the process open.
    this.#timer.unref()
  }

  #stopTimer(): void {
    if (this.#timer === undefined) return
    clearTimeout(this.#timer)
    this.#timer = undefined
  }

  /** Takes what is buffered and adds a write for it to the chain. */
  #schedule(): void {
    this.#stopTimer()
    if (this.#buffer.length === 0) return
    const batch = this.#buffer
    this.#buffer = []
    this.#chain = this.#chain.then(() => this.#write(batch)).catch(this.#onError)
  }

  async #write(lines: readonly string[]): Promise<void> {
    const text = `${lines.join('\n')}\n`
    if (!this.#directoryReady) {
      await mkdir(dirname(this.#options.path), { recursive: true })
      this.#directoryReady = true
      // Pick up a file left by an earlier process, so rotation counts the
      // whole file rather than only this run's share of it.
      this.#bytesWritten = await fileSize(this.#options.path)
    }
    await appendFile(this.#options.path, text, 'utf8')
    this.#bytesWritten += Buffer.byteLength(text, 'utf8')
    if (this.#bytesWritten >= this.#options.maxBytes) await this.#rotate()
  }

  /**
   * Shifts `.1` to `.2`, the live file to `.1`, and drops what falls off the
   * end. Rotating after the write rather than before means a single record
   * larger than the limit still lands somewhere.
   */
  async #rotate(): Promise<void> {
    const { path, keepFiles } = this.#options
    if (keepFiles <= 0) {
      await rm(path, { force: true })
      this.#bytesWritten = 0
      return
    }
    await rm(`${path}.${keepFiles}`, { force: true })
    for (let index = keepFiles - 1; index >= 1; index -= 1) {
      // Each rename has to finish before the next one takes its place.
      // oxlint-disable-next-line eslint/no-await-in-loop
      await renameIfPresent(`${path}.${index}`, `${path}.${index + 1}`)
    }
    await renameIfPresent(path, `${path}.1`)
    this.#bytesWritten = 0
  }
}

/**
 * The last `limit` records in a file, oldest first.
 *
 * Reads the whole file, which is bounded by rotation. That is fine for showing
 * someone what just happened and is not a query surface — a host wanting to ask
 * questions of these records points the sink at something that answers
 * questions.
 *
 * **Only the file named, never the rotated ones beside it.** So just after a
 * rotation this returns almost nothing while `.1` holds what was written a
 * moment ago. That is the right trade for a debugging aid — reading across
 * files to paper over it would make an easy function into a merge — and it is
 * why the size to rotate at wants to be large enough that rotation is rare.
 * Pass the rotated path to read one.
 *
 * A line that will not parse is skipped rather than thrown on. The last line of
 * a file being written to may be half there, and refusing to show any of the
 * others because of it would be the wrong trade for a debugging aid.
 *
 * @stable
 */
export async function readJsonlTail(
  path: string,
  limit = 50,
): Promise<readonly DiagnosticRecord[]> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    // Nothing written yet.
    return []
  }
  const lines = text.split('\n').filter((line) => line.length > 0)
  const records: DiagnosticRecord[] = []
  for (const line of lines.slice(-limit)) {
    const record = parseRecord(line)
    if (record !== undefined) records.push(record)
  }
  return records
}

const KINDS: ReadonlySet<string> = new Set(['trace', 'delta', 'fault', 'measurement'])

/**
 * One line back into a record, or nothing.
 *
 * The `kind` is checked because these bytes come off a disk this process may not
 * have written — a file from an older build, or one somebody edited. Everything
 * past `kind` is taken on trust, which is the right depth for a debugging aid:
 * a reader of these records is a person looking at a screen.
 */
function parseRecord(line: string): DiagnosticRecord | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    // A half-written last line.
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  if (!('kind' in parsed) || typeof parsed.kind !== 'string') return undefined
  if (!KINDS.has(parsed.kind)) return undefined
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `kind` is checked above, and the rest is a debugging aid
  return parsed as DiagnosticRecord
}

/**
 * Replaces anything `JSON.stringify` would turn into `{}`.
 *
 * A `FaultRecord` carries the error it was built from, and an `Error`
 * serializes to an empty object — which would make the most useful field of the
 * most important record kind silently blank.
 */
function serializable(record: DiagnosticRecord): unknown {
  if (record.kind !== 'fault' || record.error === undefined) return record
  return { ...record, error: describeError(record.error) }
}

interface DescribedError {
  readonly name: string
  readonly message: string
  readonly stack?: string
  readonly cause?: DescribedError
}

function describeError(error: unknown, depth = 0): DescribedError {
  if (!(error instanceof Error)) return { name: 'unknown', message: String(error) }
  return {
    name: error.name,
    message: error.message,
    ...(error.stack === undefined ? {} : { stack: error.stack }),
    // One level of cause. Deeper chains are rare and the record is not a place
    // to put an unbounded structure.
    ...(depth === 0 && error.cause !== undefined
      ? { cause: describeError(error.cause, depth + 1) }
      : {}),
  }
}

async function fileSize(path: string): Promise<number> {
  try {
    const stats = await stat(path)
    return stats.size
  } catch {
    // No file yet, which is the ordinary first run.
    return 0
  }
}

async function renameIfPresent(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch {
    // The file is not there, which is what happens until enough have rotated.
  }
}
