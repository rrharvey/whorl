/**
 * How a deletion reaches the copies a dataset took.
 *
 * A case holds its own copy of somebody's content, so erasing the original does
 * not erase the copy. Something has to carry the deletion across, and this is
 * it: read whether a case's source conversation has been erased, and if it has,
 * ask the basis the host asserted at capture whether the copy outlives that. A
 * basis that does not survive means the case is tombstoned — its row, its
 * provenance, its asserted basis and every score anyone computed from it stay,
 * and the copies go.
 *
 * **This is a sweep, and never a registration.** The obvious design is to have
 * the dataset store register as a reader of the log so deletion marks are
 * delivered to it. That design is the failure this one exists to avoid. A
 * registered reader holds destruction until it has caught up, so a dataset
 * store that fell behind — or was simply switched off — would keep a deleted
 * person's bytes in the log for as long as it stayed behind. The whole reason
 * capture copies instead of pinning is that no dataset should be able to do
 * that. So the store keeps no read position anywhere, appears in no register,
 * and asks the log rather than being told by it.
 *
 * What that costs is latency: between the mark and the next sweep, a copy
 * outlives its source. What it buys is that the copy can never delay the
 * source's erasure, which is the direction that matters — a late copy is a
 * copy the next sweep destroys, and a pinned watermark is bytes nobody can
 * remove.
 *
 * It also covers a case a registration could not. A mark can be delivered, but
 * a conversation that was marked and then destroyed before the store ever heard
 * has no mark left to deliver. A sweep still finds it, because a destroyed
 * conversation reads as an empty stream and a case is proof that stream was not
 * always empty.
 *
 * Nothing here decides when to run. That is the same split
 * `findMarkedConversations` and `checkDeletionGate` take: the framework works
 * out the facts and the host owns the schedule.
 */

import { applyEvent, EMPTY_TREE } from '../conversation/fold.js'
import type { ConversationId, TenantId } from '../events/index.js'
import type { StorageDriver } from '../log/index.js'
import { readStream } from '../run/index.js'
import type { CaseId, CaseProvenance, DatasetId, EvalCase } from './case.js'
import type { DatasetStore } from './dataset-store.js'

/**
 * What the log says about the content a case was copied from.
 *
 * `marked` is deletion's first phase: the owner has asked for the conversation
 * to go and it is closed to everything, but the bytes are still there.
 * `destroyed` is the second: the bytes are gone. Both mean erased, and the
 * sweep treats them the same — waiting for the bytes to go before propagating
 * would make a dataset erase later than the log did, for no reason.
 *
 * @internal
 */
export type SourceState = 'live' | 'marked' | 'destroyed'

/**
 * One source conversation the sweep found erased.
 *
 * @stable
 */
export interface ErasedSource {
  readonly conversationId: ConversationId
  readonly state: 'marked' | 'destroyed'
  /** When the mark was written, or — for a conversation already destroyed — when the sweep found it gone. */
  readonly erasedAt: number
}

/**
 * What the sweep did about one case.
 *
 * @stable
 */
export interface SweptCase {
  readonly caseId: CaseId
  readonly datasetId: DatasetId
  readonly conversationId: ConversationId
  /**
   * `kept` is a case whose host asserted a basis that outlives erasure of what
   * it was copied from. It keeps its copies, and it records the date the source
   * went — which is the only thing separating it from a case that never had an
   * erased source at all.
   */
  readonly outcome: 'tombstoned' | 'kept'
}

/**
 * What an erasure sweep found: the conversations it read and the cases it took out of use.
 *
 * @stable
 */
export interface ErasureSweep {
  /**
   * The source conversations the sweep read the log for.
   *
   * A conversation whose cases have all been tombstoned already is not read and
   * so is not here, even when a caller named it. There is nothing left for an
   * erasure to reach, and nothing to prove the stream ever held anything.
   */
  readonly checked: readonly ConversationId[]
  readonly erased: readonly ErasedSource[]
  /** Every case the sweep decided about, in the order it did. */
  readonly cases: readonly SweptCase[]
}

/**
 * What an erasure sweep needs: the driver, the dataset store, the tenant, and
 * optionally which source conversations to check.
 *
 * @stable
 */
export interface ErasureSweepRequest {
  readonly driver: StorageDriver
  readonly store: DatasetStore
  readonly tenantId: TenantId
  /**
   * Which source conversations to ask about. Left out means every one the store
   * still holds copies from, which is the sweep proper.
   *
   * Naming them is for a host that has just marked a conversation and wants the
   * copies of it gone now rather than at the next sweep. It is a shortcut to
   * the same answer and never a substitute: a host that only ever names
   * conversations it knows about misses the ones it crashed halfway through.
   */
  readonly sources?: readonly ConversationId[]
  /** Injectable so tests get fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * Carries every erasure of a source conversation into the cases copied from it.
 *
 * Safe to run again at any time, and meant to be. It reads what the log says
 * now rather than a position it saved, so nothing is missed by a sweep that did
 * not run and nothing is done twice by one that ran already.
 *
 * **What it costs**: one read of a conversation's own stream per source the
 * store still holds copies from. That is the same price `findMarkedConversations`
 * pays and it puts this on an operator's command or a slow timer, not in a
 * request path. A destroyed source is the cheapest read there is — the stream
 * is empty — and a source whose cases have all been tombstoned is not read at
 * all, so the work shrinks as erasure does its job.
 *
 * A read that fails stops the sweep and throws, rather than being collected the
 * way capture collects its refusals. Capture is one exchange a caller asked
 * for, so its answer is an outcome; this is a walk, and a driver that will not
 * answer is a fault for the operator running it, not a fact about a case. Every
 * case it got to is already written and writing one again does nothing, so a
 * re-run is safe — but it starts over rather than carrying on, and a source
 * that fails the same way every time stops it at the same place. Nothing after
 * that source is ever reached, which is a fault to fix rather than to retry.
 *
 * @stable
 */
export async function sweepErasedSources(request: ErasureSweepRequest): Promise<ErasureSweep> {
  const { driver, store, tenantId } = request
  const now = request.now ?? Date.now
  const sources = request.sources ?? (await store.sources(tenantId))

  const checked: ConversationId[] = []
  const erased: ErasedSource[] = []
  const cases: SweptCase[] = []

  for (const conversationId of sources) {
    // One conversation at a time. Reading a whole tenant's streams at once
    // would turn a background sweep into a load spike.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const held = await store.casesFromSource(tenantId, conversationId)
    // A case with no copies left has nothing an erasure could reach, and it is
    // also no longer proof the source ever held anything — which is what the
    // read below needs.
    const live = held.filter((one) => one.tombstone === undefined)
    const proof = live[0]
    if (proof === undefined) continue

    // oxlint-disable-next-line eslint/no-await-in-loop
    const found = await readSource(driver, proof.provenance, now())
    checked.push(conversationId)
    if (found.state === 'live') continue
    erased.push({ conversationId, state: found.state, erasedAt: found.erasedAt })

    for (const one of live) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const swept = await decide(store, one, found.erasedAt, now)
      if (swept !== undefined) cases.push({ ...swept, conversationId })
    }
  }

  return { checked, erased, cases }
}

/**
 * Records the erasure on one case and then tombstones it if its basis does not
 * outlive it.
 *
 * The two writes are in that order on purpose. A crash between them leaves a
 * case that knows its source is gone and still has its copies, which the next
 * sweep finds and finishes — where the other order would leave a destroyed case
 * that cannot say why.
 *
 * `undefined` means another sweep got there first and there is nothing to
 * report.
 */
async function decide(
  store: DatasetStore,
  evalCase: EvalCase,
  erasedAt: number,
  now: () => number,
): Promise<Omit<SweptCase, 'conversationId'> | undefined> {
  const seen = { caseId: evalCase.caseId, datasetId: evalCase.datasetId }
  // Already recorded on an earlier sweep. The date is kept as first found, so
  // writing it again would only be a chance to move it later.
  if (evalCase.sourceErasedAt === undefined) {
    await store.recordSourceErased(evalCase.caseId, erasedAt)
  }

  // The whole comparison, and the only one. Two recorded facts: the source was
  // erased, and the host said at capture whether this copy outlives that.
  // Whether the host was right is the legal question, and it stays on the row
  // with who asserted it and when.
  if (evalCase.basis.survivesSourceErasure) return { ...seen, outcome: 'kept' }

  const done = await store.tombstoneCase(evalCase.caseId, {
    tombstonedAt: now(),
    reason: 'source-erased',
  })
  return done ? { ...seen, outcome: 'tombstoned' } : undefined
}

/**
 * What the log says about the conversation a case was copied from.
 *
 * It takes a case's provenance rather than a conversation id because of the
 * `destroyed` answer below, which is only sound for a conversation something
 * proves once held records. Handed a bare id, this would call a conversation
 * that never existed destroyed.
 *
 * An empty stream is that answer. Destroying a conversation removes every
 * record under it — every driver is held to that — so a stream a case was cut
 * out of and that now reads as empty is one that was destroyed. There is no
 * mark left to read at that point, which is exactly why nothing here waits to
 * be told about marks.
 */
async function readSource(
  driver: StorageDriver,
  proof: CaseProvenance,
  foundAt: number,
): Promise<{ state: SourceState; erasedAt: number }> {
  const events = await readStream(driver, {
    scope: 'conversation',
    tenantId: proof.sourceTenantId,
    conversationId: proof.sourceConversationId,
  })
  if (events.length === 0) return { state: 'destroyed', erasedAt: foundAt }

  let tree = EMPTY_TREE
  for (const event of events) tree = applyEvent(tree, event)
  if (!tree.deleted) return { state: 'live', erasedAt: foundAt }
  // The mark carries when the obligation started, on its envelope. A deleted
  // tree always has that time — the fold sets the two together — and the
  // fallback is only so this cannot invent a date it does not have.
  return { state: 'marked', erasedAt: tree.deletedAt ?? foundAt }
}
