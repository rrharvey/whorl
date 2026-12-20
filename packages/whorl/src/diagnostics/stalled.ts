/**
 * Runs that stopped part-way through a model call.
 *
 * The metrics projection deliberately emits nothing for these. A run stream
 * whose last record is `model.request.started` has a span that never closed,
 * and inventing a timeout to close it would invent spend. A host closes them
 * instead, when it starts: `recoverAbandonedRequests` in `@rrharvey/whorl/run`
 * writes `model.request.abandoned` on each, and metrics then counts the request
 * as spend nobody measured. What this finds is the set no recovery has closed
 * yet, which is either a slow model or a process that died since.
 *
 * A run waiting on a client-side tool is a different case. A suspension that
 * runs out ends its run with a `run.failed`, so a stream still sitting on
 * `run.paused` is one that is
 * genuinely still waiting and within its deadline. Expiring those is
 * `findExpiredSuspensions`, which is a different question with a different
 * answer: this reports, that one gives a host something to act on.
 *
 * **This keeps nothing.** It is a question asked of the log when somebody asks
 * it, not a projection with a store and a checkpoint. That is the preferred
 * shape for anything diagnostics can answer by going and looking: an answer
 * computed on demand cannot be stale, and something that holds nothing can
 * never hold a deletion.
 *
 * The cost is a read per run stream, so this belongs on an operator's command
 * or a health endpoint rather than in a loop.
 */

import { decodeEvent } from '../events/codec.js'
import type { ConversationScope, StorageDriver, StreamId } from '../log/index.js'
import { streamTail } from '../log/gate.js'

/**
 * The event a stalled run's stream ends on.
 *
 * @stable
 */
export const MODEL_REQUEST_STARTED = 'model.request.started'

/**
 * A run stream that ends on an event that should have been followed by more.
 *
 * @stable
 */
export interface StalledRun {
  readonly stream: StreamId
  /** The type its stream ends on. */
  readonly lastType: string
  readonly lastSeq: number
  /** The last event's own timestamp, so a caller can see how long it has been like this. */
  readonly lastTs: number
}

/**
 * Which conversation to look in, and which last event types count as stalled.
 *
 * @stable
 */
export interface StalledRunQuery {
  readonly driver: StorageDriver
  readonly scope: ConversationScope
  /**
   * Types that count as stalled when a stream ends on one. Defaults to
   * `model.request.started` alone.
   *
   * A host with its own long-running seam adds to this rather than editing it,
   * because what counts as a span that should have closed is its judgement.
   */
  readonly openSpanTypes?: readonly string[]
}

/**
 * Every run stream under one conversation whose last record leaves a span open.
 *
 * A conversation's own stream is skipped: it has no spans, and it is the one
 * stream that is meant to sit idle between turns.
 *
 * @stable
 */
export async function findStalledRuns(query: StalledRunQuery): Promise<readonly StalledRun[]> {
  const open = new Set(query.openSpanTypes ?? [MODEL_REQUEST_STARTED])
  const streams = await query.driver.listStreams(query.scope)
  const stalled: StalledRun[] = []

  for (const stream of streams) {
    if (stream.scope !== 'run') continue
    // Sequential: this walks each stream to its end, and running every stream
    // at once would turn an operator's question into a load spike.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const last = await lastEvent(query.driver, stream)
    if (last === undefined || !open.has(last.type)) continue
    stalled.push({ stream, lastType: last.type, lastSeq: last.seq, lastTs: last.ts })
  }
  return stalled
}

interface LastEvent {
  readonly type: string
  readonly seq: number
  readonly ts: number
}

/**
 * The last event on a stream, or nothing when the stream is empty or ends on a
 * record this build cannot read.
 *
 * An unreadable tail is treated as "no answer" rather than as a stall. Guessing
 * either way would be worse: reporting it as stalled invents an incident, and
 * this function's job is to answer a question, not to raise one.
 */
async function lastEvent(driver: StorageDriver, stream: StreamId): Promise<LastEvent | undefined> {
  const tailSeq = await streamTail(driver, stream)
  if (tailSeq < 1) return undefined
  const records = await driver.read(stream, tailSeq, 1)
  const record = records.at(-1)
  if (record === undefined) return undefined
  const decoded = decodeEvent(record.bytes)
  if (!decoded.ok) return undefined
  return { type: decoded.value.type, seq: record.seq, ts: decoded.value.ts }
}
