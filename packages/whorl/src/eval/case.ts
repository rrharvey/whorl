/**
 * A case: one recorded exchange, copied out of the operational log so a suite
 * can keep running it after the log has forgotten it.
 *
 * **Capture is promotion, because the log forgets.** Log retention is bounded
 * and a regression suite must not be, so a case takes its own copy of the
 * content it needs — the transcript up to the entry point, the slot members the
 * prompt held, the recorded tool calls, what the run produced, and the bytes of
 * every blob any of those point at. It holds no reference into a log that will
 * age out beneath it, and destroying the source conversation never waits on a
 * dataset.
 *
 * **A case is one exchange**: the path up to the point the recorded run
 * assembled from, plus everything that run appended. Cut at that boundary, and
 * let divergence taint flag the cases that were cut badly.
 *
 * **Cases are immutable.** Nothing here is edited after capture. Adding one to
 * a dataset or tombstoning one changes the dataset's membership, and a
 * membership change bumps the dataset version — a score is meaningless without
 * the exact membership it ran over.
 *
 * The one thing that does change is that the copies can be destroyed. That is
 * why they sit together in {@link CaseContent} under a single optional field: a
 * tombstoned case keeps its row, its provenance, its asserted basis, and every
 * score anyone ever computed from it, and loses the copies. Making that one
 * field rather than a rule spread over six means a reader that has content in
 * hand has all of it, and a reader that has none cannot half-read a case that
 * was erased.
 */

import type { ConversationId, NodeId, PrincipalId, RunId, TenantId } from '../events/index.js'
import type { MessageDraft } from '../conversation/index.js'
import type { BlobRecord } from '../log/index.js'
import type { Failure, RenderedSlot } from '../run/index.js'
import type { Fixture } from './fixtures.js'

/**
 * A case's identifier, unique within a tenant.
 *
 * This is a minted id and never a position in a dataset, because it is written
 * into `run.started` as `sourceCaseRef` and that record is permanent. A reader
 * holding only that event and the dataset store has to be able to say which
 * case ran, and an index into a membership that changes could not tell it.
 *
 * The stores key case ids across the whole store rather than per tenant, which
 * is stricter than that needs and costs nothing for a minted id.
 *
 * @advanced
 */
export type CaseId = string

/**
 * A dataset's identifier.
 *
 * Keyed across the whole store rather than per tenant: `createDataset` refuses
 * an id another tenant already holds instead of giving each tenant its own
 * namespace, so two tenants cannot both call a dataset `regression`. Giving
 * them one means a tenant argument on every lookup here, which is a change
 * worth making deliberately rather than in passing.
 *
 * @advanced
 */
export type DatasetId = string

/**
 * The host's claim that it has a reason to keep this copy.
 *
 * **Capture refuses without one.** What counts as a valid basis — consent, a
 * contract term, synthetic derivation — is a legal question this framework does
 * not answer and should not pretend to. What it can refuse is to hold a copy of
 * someone's content that nothing claims a reason to hold. Recording the claim
 * at capture time means whichever answer legal eventually gives is a filter
 * over rows rather than a rebuild.
 *
 * Nothing here is validated. A basis is compared against exactly one fact —
 * whether the content it was copied from has since been erased — and that
 * comparison reads {@link survivesSourceErasure} and nothing else.
 *
 * @stable
 */
export interface RetentionBasis {
  /**
   * The host's own vocabulary: `consent`, `contract`, `synthetic`, whatever it
   * uses. Never enumerated here — a fixed list would be this framework
   * answering the legal question.
   */
  readonly kind: string
  /** For a human. Never parsed. */
  readonly statement?: string
  /** Whatever the host points at: a consent record, a contract clause, a ticket. */
  readonly reference?: string
  readonly assertedBy: PrincipalId
  readonly assertedAt: number
  /**
   * Whether this basis outlives erasure of the content the case was copied
   * from. Required and with no default: a host that decided and a host that
   * forgot must not produce the same row.
   */
  readonly survivesSourceErasure: boolean
  /** When the claim lapses, if it does. Nothing here acts on it; it is recorded so a sweep can. */
  readonly expiresAt?: number
}

/**
 * Which source content this case was copied from, and who copied it.
 *
 * Every field is a recorded id and nothing more. An id holds no bytes in place,
 * makes no deletion wait, and stays readable after what it names is destroyed —
 * which is exactly what "fixtures copy, they do not pin" has to mean for a
 * dataset that outlives its source.
 *
 * This is the block a sweep looking for erased sources reads: one case is one
 * run in one conversation, so a store indexes on the tenant and conversation
 * here to answer "which cases came from this conversation" without opening any.
 *
 * @stable
 */
export interface CaseProvenance {
  readonly sourceTenantId: TenantId
  readonly sourceConversationId: ConversationId
  readonly sourceRunId: RunId
  /** The head the recorded run assembled its first step against — where the exchange was cut. */
  readonly sourceEntryNodeId: NodeId
  readonly capturedAt: number
  readonly capturedBy: PrincipalId
}

/**
 * One copied message.
 *
 * No node ids: a copy gets its own when it is written into an eval
 * conversation, and carrying the source's would name nodes in a tree this copy
 * is not in. The order of the list is the order of the path, oldest first,
 * which is all a reader needs to rebuild it.
 *
 * @internal
 */
export type CaseMessage = MessageDraft

/**
 * How the recorded run ended, and what the model said as it went.
 *
 * @stable
 */
export interface CaseTerminal {
  /** `run.completed`, `run.failed`, or `run.cancelled`. Absent for a run whose stream has no ending. */
  readonly type?: string
  readonly stepCount?: number
  /** Present when the run failed, exactly as the recording wrote it. */
  readonly failure?: Failure
  /** Why each model response stopped, in step order. */
  readonly stopReasons: readonly string[]
}

/**
 * What the recorded run produced, kept so a scorer has something to compare a
 * replay against.
 *
 * These are reference outputs, not instructions. Nothing replays them; a case
 * that reproduces them exactly and a case that departs are both valid runs, and
 * which of those matters is a scorer's decision.
 *
 * @stable
 */
export interface CaseReference {
  /** Every message the recorded run appended, oldest first — the model's and the tools' alike. */
  readonly outputs: readonly CaseMessage[]
  readonly terminal: CaseTerminal
}

/**
 * The half of a case that is a copy of somebody's content, and the half a
 * tombstone destroys.
 *
 * `blobs` is why this is worth copying at all. A `ContentPart` that points at a
 * blob carries a `blob:<hash>` address with no conversation in it, so the same
 * part resolves in any namespace holding those bytes under that hash. The parts
 * are therefore copied untouched and the bytes travel beside them.
 *
 * @stable
 */
export interface CaseContent {
  /** The transcript up to the entry point, oldest first. This is what the recorded prompt was built from. */
  readonly transcript: readonly CaseMessage[]
  /**
   * The slot members the recorded prompt held at the entry point, in render
   * order. Post-budget: this is what the prompt held, which can be fewer
   * members than the slot did.
   */
  readonly slots: readonly RenderedSlot[]
  /**
   * The recorded run's slot block changed after its first step — a hook wrote
   * one mid-run, or something else did.
   *
   * A case can carry the state the prompt had at the entry point and nothing
   * else: the writes that came later went to a stream the case does not hold.
   * So this says the case cannot reproduce the recording past the step it
   * moved at, and a replay refuses rather than sending a prompt that is quietly
   * wrong. Recorded at capture, because the run's own stream is the only place
   * the answer is, and it may be gone by the time anyone asks.
   */
  readonly slotsChangedMidRun: boolean
  /** Every recorded tool call a replay of this case may answer from. */
  readonly fixtures: readonly Fixture[]
  readonly reference: CaseReference
  /** The bytes behind every blob-backed part in any of the above, by content hash. */
  readonly blobs: readonly BlobRecord[]
}

/**
 * Why a case's copies were destroyed.
 *
 * Only `source-erased` has a writer in the framework — the sweep that finds the
 * content a case was copied from erased. The other two are for a host to pass
 * to `DatasetStore.tombstoneCase` itself, because the framework cannot know
 * that a basis was withdrawn or that somebody simply wants a case gone.
 *
 * @stable
 */
export type TombstoneReason = 'source-erased' | 'basis-withdrawn' | 'host'

/**
 * When a case was taken out of use, and why.
 *
 * @stable
 */
export interface CaseTombstone {
  readonly tombstonedAt: number
  readonly reason: TombstoneReason
}

/**
 * One case in a dataset: a recorded exchange with copies of the content it
 * needs, so it can be replayed after its source is gone.
 *
 * @stable
 */
export interface EvalCase {
  readonly caseId: CaseId
  readonly datasetId: DatasetId
  /**
   * The tenant. A case never crosses one: capture refuses a dataset in a
   * different tenant from the source, the same outright refusal a replay makes.
   */
  readonly tenantId: TenantId
  readonly provenance: CaseProvenance
  readonly basis: RetentionBasis
  /**
   * The copies. Absent once the case is tombstoned — the row, the provenance,
   * the basis and every score computed from it survive, and the content does
   * not.
   */
  readonly content?: CaseContent
  /**
   * When the content this case was copied from was found erased.
   *
   * Written whichever way the case then went. Without it, "kept because the
   * basis said it survives erasure" and "never had an erased source" would be
   * the same row, and that is exactly the population a later legal answer needs
   * to be able to select.
   */
  readonly sourceErasedAt?: number
  readonly tombstone?: CaseTombstone
}
