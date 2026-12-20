/**
 * Reading a stream back.
 *
 * This reads every durable event on one stream, in order, and decodes it. It
 * keeps no projection, no checkpoint, and does no redaction. Readers that need
 * those use the log package's projections and the client package.
 */

import { type DurableEvent } from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import type { StorageDriver, StreamId } from '../log/index.js'

/**
 * Reads a stream from `fromSeq` and decodes it, stopping after `through`.
 *
 * Pages until a short batch comes back, the same loop `foldStream` uses.
 * Records this build cannot decode are skipped rather than thrown on — a reader
 * that stops at the first record it does not understand can never read past it.
 *
 * @stable
 */
export async function readStream(
  driver: StorageDriver,
  stream: StreamId,
  through: number = Number.MAX_SAFE_INTEGER,
  batchSize = 256,
): Promise<readonly DurableEvent[]> {
  const events: DurableEvent[] = []
  let fromSeq = 1
  for (;;) {
    // Paging: each read starts where the last one ended, so these cannot run
    // in parallel.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const batch = await driver.read(stream, fromSeq, batchSize)
    const wanted = batch.filter((record) => record.seq <= through)
    for (const record of wanted) {
      const decoded = decodeEvent(record.bytes)
      // Transient events never enter the log, so one here is a driver's mistake.
      if (decoded.ok && decoded.value.durability === 'durable') events.push(decoded.value)
    }
    if (wanted.length < batch.length || batch.length < batchSize) return events
    fromSeq = (batch.at(-1)?.seq ?? fromSeq) + 1
  }
}
