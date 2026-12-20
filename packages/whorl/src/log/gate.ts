/**
 * The deletion gate: whether a conversation's bytes may be destroyed yet.
 *
 * Deletion happens in two phases. A mark closes the conversation to users and
 * to further writes, which is immediate. Destruction removes the bytes, and it
 * waits until every reader that is supposed to have read them has. This is the
 * waiting half.
 *
 * The driver stores where each reader got to and never who ought to be reading,
 * so the list of readers to wait for lives here, as plain configuration a host
 * passes in. A reader in that list with no saved position has folded nothing,
 * counts as 0, and holds up everything — which is the safe direction, and
 * already how the driver reports a reader it has never heard from.
 *
 * A checkpoint is a read position, not a record position. A reader that folds a
 * stream and finds nothing worth keeping still moves its checkpoint to the end.
 * The gate depends on that completely: most run streams hold nothing an audit
 * trail wants, and a reader that only saved its place after writing something
 * would sit at 0 on them forever, so no conversation without a tool call could
 * ever be destroyed.
 */

import type { StorageDriver, VerifiedTail } from './driver.js'
import type { ConversationScope, StreamId } from './stream.js'

/**
 * Whether a reader's position holds up destruction.
 *
 * A rebuild starts at 0 and would drag the gate to the floor for as long as it
 * takes to catch up, so it says `catching-up` until it is serving reads, and
 * `gating` from then on. Leaving the state out means `gating`, because a reader
 * nobody classified is one destruction should wait for.
 *
 * @stable
 */
export type ReaderState = 'gating' | 'catching-up'

/**
 * A reader a deletion waits for, by the name it saves its position under.
 *
 * @stable
 */
export interface ReaderRegistration {
  /** The same name the reader saves its checkpoints under. */
  readonly reader: string
  /** Defaults to `gating`. */
  readonly state?: ReaderState
}

/**
 * Which readers destruction waits for.
 *
 * Empty is legal and means nothing is waited for. It has to be passed rather
 * than defaulted, because a host running no projections and a host that forgot
 * to list the ones it runs look identical to any code that fills this in on its
 * own — and only one of them is safe.
 *
 * @stable
 */
export type ReaderRegister = readonly ReaderRegistration[]

/**
 * One reader that has not folded one stream to the end yet.
 *
 * @stable
 */
export interface ReaderBehind {
  readonly reader: string
  readonly stream: StreamId
  /** Where it saved its place. 0 when it never has. */
  readonly foldedSeq: number
  /** Where the stream ends. */
  readonly tailSeq: number
}

/**
 * Whether a marked conversation may be destroyed yet, and how far each of its streams reached.
 *
 * @internal
 */
export interface DeletionGate {
  /** True when every gating reader has folded every stream to its end. */
  readonly open: boolean
  /**
   * Every stream under the conversation and how far it reached, ready to hand
   * to {@link StorageDriver.destroyConversation}. Filled in whether the gate is
   * open or not, since the same walk answers both.
   */
  readonly verified: readonly VerifiedTail[]
  /** Why the gate is shut, empty when it is open. */
  readonly behind: readonly ReaderBehind[]
}

/**
 * How many records to read at a time while checking the gate.
 *
 * @internal
 */
export interface DeletionGateOptions {
  /** Records per read while walking a stream to its end. Defaults to 256. */
  readonly batchSize?: number
}

const DEFAULT_BATCH_SIZE = 256

/**
 * Walks to the end of a stream from `fromSeq`, returning the highest `seq` it
 * found — or `fromSeq - 1` when there is nothing there.
 *
 * Starting part-way is what lets a caller that already knows a position pay for
 * the distance from it rather than for the whole stream. Not exported from the
 * package; `streamTail` and `readerLag` are the two ways in.
 */
export async function walkTail(
  driver: StorageDriver,
  stream: StreamId,
  fromSeq: number,
  batchSize: number,
): Promise<number> {
  let tailSeq = fromSeq - 1
  for (;;) {
    // Paging to the end: each read starts where the last one stopped.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const batch = await driver.read(stream, tailSeq + 1, batchSize)
    const last = batch.at(-1)
    if (last !== undefined) tailSeq = last.seq
    if (batch.length < batchSize) return tailSeq
  }
}

/**
 * The highest `seq` a stream holds, found by reading forward rather than by
 * opening it. `open` mints a fresh epoch, so peeking that way would take over from
 * whichever writer holds the stream.
 *
 * @internal
 */
export function streamTail(
  driver: StorageDriver,
  stream: StreamId,
  batchSize = DEFAULT_BATCH_SIZE,
): Promise<number> {
  return walkTail(driver, stream, 1, batchSize)
}

/**
 * Asks whether every registered reader has folded this conversation to the end.
 *
 * Every stream under the conversation is checked, not only the one carrying the
 * mark. A run's own stream holds most of what a reader came for, and a run that
 * opened and died before its first append is in the list too — at tail 0, which
 * everything has already folded past.
 *
 * The answer is a snapshot and can be stale the moment it returns, which is why
 * it carries the tails it measured. `destroyConversation` takes those back and
 * refuses if anything moved.
 *
 * @internal
 */
export async function checkDeletionGate(
  driver: StorageDriver,
  register: ReaderRegister,
  scope: ConversationScope,
  options: DeletionGateOptions = {},
): Promise<DeletionGate> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE
  const gating = register.filter((entry) => (entry.state ?? 'gating') === 'gating')
  const streams = await driver.listStreams(scope)

  const verified: VerifiedTail[] = []
  const behind: ReaderBehind[] = []

  for (const stream of streams) {
    // One stream at a time: a conversation has few, and a gate that is going to
    // be shut usually finds out on the first one.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const tailSeq = await streamTail(driver, stream, batchSize)
    verified.push({ stream, tailSeq })
    if (tailSeq === 0 || gating.length === 0) continue

    // oxlint-disable-next-line eslint/no-await-in-loop
    const checkpoints = await driver.listCheckpoints(stream)
    const positions = new Map(checkpoints.map((point) => [point.reader, point.seq]))
    for (const entry of gating) {
      const foldedSeq = positions.get(entry.reader) ?? 0
      if (foldedSeq < tailSeq) {
        behind.push({ reader: entry.reader, stream, foldedSeq, tailSeq })
      }
    }
  }

  return { open: behind.length === 0, verified, behind }
}
