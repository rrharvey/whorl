/**
 * The faults, and where they come from.
 *
 * These are the third input, and the reason diagnostics is a subsystem rather
 * than a sixth projection. Each one is something that goes wrong today and is
 * reported nowhere, and none of them can become a log event:
 *
 * - A write rejected for a stale epoch is a storage fact, and the epoch is kept
 *   out of every event on purpose.
 * - A record nothing can decode cannot be written about in the log it failed to
 *   be read from.
 * - A writer poisoned by a failed flush is a writer that cannot write.
 * - A transient sink that threw is swallowed by the run writer, because a sink
 *   taking a model call down with it would be worse.
 * - A reader falling behind is a fact about a checkpoint, computed from outside
 *   the reader precisely because the reader may be gone.
 */

import { StaleEpochError, StreamDestroyedError } from '../log/index.js'

/**
 * What went wrong, for each kind of fault diagnostics reports.
 *
 * @stable
 */
export type FaultDetail =
  /** A write arrived under an epoch that has been superseded. The writer is a zombie and must halt. */
  | {
      readonly kind: 'stale-epoch'
      readonly streamKey: string
      readonly attemptedEpoch: number
      readonly currentEpoch: number
    }
  /** A write arrived for a conversation that was destroyed. */
  | { readonly kind: 'stream-destroyed'; readonly streamKey: string }
  /** A reader stopped at a record it could not decode, and will not pass it. */
  | {
      readonly kind: 'unreadable-record'
      readonly reader: string
      readonly seq: number
      readonly issues: readonly string[]
    }
  /** A flush failed, so the writer refuses everything after it. */
  | { readonly kind: 'write-failed'; readonly message: string }
  /** A transient sink threw and was swallowed, so the run could keep going. */
  | { readonly kind: 'sink-threw'; readonly message: string }
  /**
   * A reader is further behind than the threshold allows. Two-phase deletion
   * waits for every registered reader, so this is what stands between a stalled
   * projection and a deletion that never completes.
   */
  | {
      readonly kind: 'reader-lag'
      readonly reader: string
      readonly checkpointSeq: number
      readonly tailSeq: number
      readonly lag: number
    }
  /** Anything a host wants to report through the same channel. */
  | { readonly kind: 'other'; readonly message: string }

/**
 * Turns a caught error into a fault, for the places the framework hands one
 * back rather than reporting it itself.
 *
 * A stale epoch and a destroyed stream both come out of `driver.append`, which
 * means they surface at whichever call awaited the flush. That call site is the
 * host's, so the classifier is here and the catch is theirs.
 *
 * @stable
 */
export function classifyWriteFault(error: unknown): FaultDetail {
  if (error instanceof StaleEpochError) {
    return {
      kind: 'stale-epoch',
      streamKey: error.streamKey,
      attemptedEpoch: error.attemptedEpoch,
      currentEpoch: error.currentEpoch,
    }
  }
  if (error instanceof StreamDestroyedError) {
    return { kind: 'stream-destroyed', streamKey: error.streamKey }
  }
  return { kind: 'write-failed', message: messageOf(error) }
}

/**
 * A record below a checkpoint that could not be read, as a fault.
 *
 * `UnreadableRecordError` is not matched by class, because both projections
 * hand their `onError` an `unknown` and the class lives in `packages/log` where
 * a duck check costs nothing and survives a bundling accident that breaks
 * `instanceof`.
 *
 * @internal
 */
export function classifyReaderFault(error: unknown, reader: string): FaultDetail {
  if (isUnreadableRecord(error)) {
    return {
      kind: 'unreadable-record',
      reader: error.reader,
      seq: error.seq,
      issues: error.issues,
    }
  }
  return { kind: 'other', message: `${reader}: ${messageOf(error)}` }
}

interface UnreadableShape {
  readonly reader: string
  readonly seq: number
  readonly issues: readonly string[]
}

function isUnreadableRecord(error: unknown): error is UnreadableShape {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { name?: unknown; reader?: unknown; seq?: unknown; issues?: unknown }
  return (
    candidate.name === 'UnreadableRecordError' &&
    typeof candidate.reader === 'string' &&
    typeof candidate.seq === 'number' &&
    Array.isArray(candidate.issues)
  )
}

/**
 * The message of a thrown value, whether or not it is an `Error`.
 *
 * @advanced
 */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
