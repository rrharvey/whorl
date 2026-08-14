/**
 * How far behind a reader is, measured from outside it.
 *
 * This is the number that keeps a dead projection from quietly holding up every
 * deletion behind it. Two-phase deletion destroys a record once every reader
 * has folded past it, so a reader that stops forever pins the watermark where
 * it stopped and nothing says so. Lag is what says so, and it needs nothing new
 * — a checkpoint and the end of the stream.
 *
 * It is deliberately computed from the driver rather than asked of the reader,
 * because the reader in question may be gone.
 *
 * The end of the stream is found by reading forward, not by opening it.
 * `open` mints a fresh epoch, so using it to peek would fence whichever writer
 * currently holds the stream.
 *
 * The cost grows with the lag, which is backwards from what you want: a reader
 * that stopped a month ago is both the one worth asking about and the most
 * expensive to ask about. A caught-up reader costs one short read. Nothing in
 * the driver interface offers a cheaper tail, and adding one is a change to
 * every driver.
 */

import type { StorageDriver, StreamId } from '@rharvey/whorl-log'

export interface ReaderLag {
  readonly reader: string
  readonly stream: StreamId
  /** Where the reader saved its place. 0 when it has never saved one. */
  readonly checkpointSeq: number
  /** The highest `seq` the stream holds. Equal to `checkpointSeq` when the reader is caught up. */
  readonly tailSeq: number
  /** Records folded by nobody yet: `tailSeq` minus `checkpointSeq`. */
  readonly lag: number
}

export interface ReaderLagOptions {
  /** Records per read while walking to the end. Defaults to 256. */
  readonly batchSize?: number
}

const DEFAULT_BATCH_SIZE = 256

/** Reads one reader's position on one stream, and how far that is from the end. */
export async function readerLag(
  driver: StorageDriver,
  reader: string,
  stream: StreamId,
  options: ReaderLagOptions = {},
): Promise<ReaderLag> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const checkpointSeq = await driver.loadCheckpoint(reader, stream)

  let tailSeq = checkpointSeq
  for (;;) {
    // Paging to the end: each read starts where the last one stopped.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const batch = await driver.read(stream, tailSeq + 1, batchSize)
    const last = batch.at(-1)
    if (last !== undefined) tailSeq = last.seq
    if (batch.length < batchSize) break
  }

  return { reader, stream, checkpointSeq, tailSeq, lag: tailSeq - checkpointSeq }
}
