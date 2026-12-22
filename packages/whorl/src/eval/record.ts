/**
 * One score: what a scorer said about one recorded run.
 *
 * The design names this payload `score.evaluated`. It is a row rather than an
 * event, because there is nowhere for such an event to go. A stream is named by
 * a conversation or by a run, and a score belongs to neither — it is written
 * afterwards, possibly again later under a new scorer version, by somebody who
 * must not reopen a finished run's stream. The taxonomy says the same thing by
 * omission: it lists every entity as conversation-scoped or run-scoped, and
 * Score is in neither list. A third scope would change the storage driver
 * interface for every driver anyone has written.
 *
 * So the fields below are the documented payload, name for name, plus the
 * envelope facts a row needs to stand on its own. If a score ever does become
 * an event, its shape is already this shape.
 *
 * `judgeRunId` is the one documented field missing, and deliberately. A judge
 * is a model call, which is a sub-run, which needs a writer and a model adapter
 * — none of which a projection fold has. The field arrives with the scorers
 * that can produce one.
 */

import type {
  ConversationId,
  EventId,
  PrincipalId,
  RunId,
  TenantId,
  TraceId,
} from '../events/index.js'
import type { RunKind } from '../run/index.js'

/**
 * The version of the run summary every scorer here reads.
 *
 * A scorer carries its own version, and that covers a change to the scorer. It
 * does not cover a change underneath it: every scorer in this package is handed
 * one summary derived from the run's events, so if what `steps` counts ever
 * changes, every scorer's numbers change with its own version standing still.
 * This moves when the same events would come out as a different summary.
 *
 * It moved to 2 when the recipe grew three fields it had been dropping: where
 * the slot block went, which member renderers ran, and where the cache was cut.
 * Rows already written stay correct — every scorer reads recipe fields by name,
 * so none of their numbers change — and this says which derivation each row
 * came out of.
 *
 * It moved to 3 for three more: the model settings, the restatement cadence,
 * and the pre-assembly hooks. Nothing rescores. `recipeMatches` builds its
 * scorer id out of the field names it was handed, so a check that names
 * `sampling` is a different scorer whose scores pool on their own, and no check
 * anybody could already have written gets a different answer. This number is in
 * neither the record id nor the store's conflict key, so the bump writes no
 * rows. What it does mean: a row at version 2 was scored against a summary whose
 * recipe carried no `sampling`, so a check on one could not have run there —
 * the recipe itself is never stored on a row, and this number is the only thing
 * that says which derivation a score came out of.
 *
 * It moved to 4 when the recipe's model settings took the name `modelSettings`.
 * At 3 the same value was called `sampling`, so a check stored at 3 under that
 * name and one stored at 4 under the new name looked at the same thing.
 *
 * @internal
 */
export const SUMMARY_VERSION = 4

/**
 * What the scorer said, or that it could not say anything.
 *
 * A union rather than an optional number, for the reason a cost figure is one:
 * an absent score and a zero score are the same thing to an average, and a
 * scorer that threw silently averaging in as nothing is worse than no average.
 *
 * @stable
 */
export type ScoreOutcome =
  | {
      readonly state: 'scored'
      readonly value: number
      /** Set only by a scorer that makes a pass/fail claim. A number alone makes none. */
      readonly passed?: boolean
    }
  | {
      readonly state: 'failed'
      /** Whatever the scorer threw, as text. Host code failing is not the run failing. */
      readonly message: string
    }

/**
 * One score: which scorer gave it, to which run, its value and whether it passed.
 *
 * @stable
 */
export interface ScoreRecord {
  /**
   * The dedupe key, within a reader.
   *
   * It is the closing event's id, the scorer, and the scorer's version, because
   * one run yields one row per scorer rather than one row. The version is in
   * the key because re-scoring is append: a new version of a scorer writes
   * beside the old score, never over it.
   */
  readonly id: string
  /** Which projection wrote this. `scores` unless a rebuild is running beside it. */
  readonly reader: string
  readonly scorerId: string
  readonly scorerVersion: number
  /** The summary derivation these numbers came out of. See {@link SUMMARY_VERSION}. */
  readonly summaryVersion: number

  /** The `run.completed`, `run.failed`, or `run.cancelled` that triggered scoring. */
  readonly sourceEventId: EventId
  /** That event's position in the run's stream. */
  readonly seq: number
  /** That event's timestamp, not the time the score was computed. */
  readonly ts: number

  readonly tenantId: TenantId
  readonly conversationId: ConversationId
  readonly traceId: TraceId
  readonly runId: RunId
  /** Set on a sub-run. A compaction and a judge each score as themselves, so a report can filter. */
  readonly parentRunId?: RunId
  readonly principal: PrincipalId
  readonly runKind: RunKind

  /**
   * From the scored run's own `run.started`, and absent on production traffic,
   * which is what mode 0 scores. A case is a thing a replay was launched from,
   * so there is nothing to synthesize one out of here.
   */
  readonly caseRef?: string
  readonly experimentRef?: string
  readonly variantId?: string
  readonly trialIndex?: number
  /**
   * The recorded run this one re-ran, and the conversation holding it. Both
   * absent unless the scored run was a replay.
   *
   * Here so a row can say what it is a score *of*. Without them a replay's row
   * says only that it was an eval, and finding out which run it re-ran means
   * going back to that run's own `run.started`.
   */
  readonly sourceRunId?: RunId
  readonly sourceConversationId?: ConversationId

  readonly outcome: ScoreOutcome
}
