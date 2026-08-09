/**
 * How a replay matches calls to a tool — opt-in, and separate from the
 * declaration on purpose.
 *
 * A host registers one of these next to a tool's declaration when it wants that
 * tool to take part in eval and replay. Most tools never will, and the point of
 * the split is that their authors never have to read this file.
 *
 * The price of opt-in is stated rather than hidden. A tool with no spec gets
 * {@link defaultEvalSpec}: it matches only when every argument agrees, never by
 * position, and a miss fails the step. That is the strict end of the range, so
 * the cost of skipping this is a replay that misses, not a replay that quietly
 * answers with the wrong fixture.
 *
 * Nothing reads any of this yet. Replay arrives in stage 7.
 */

import {
  MATCH_TIERS,
  type EffectfulMissPolicy,
  type MissPolicy,
  type OfflineMissPolicy,
} from './matching.js'

interface ToolEvalSpecBase {
  /**
   * The arguments that *are* the call: `path` for a file read, `query` for a
   * search.
   *
   * Two calls agreeing on these are the same call, whatever else differs. Empty
   * means the tool declines identity matching and falls back a tier.
   */
  readonly identityFields: readonly string[]

  /**
   * Arguments stripped before the exact-tier hash: `pageSize`, `requestId`, a
   * caller-supplied timestamp.
   *
   * Without this, one incidental difference drops a call to a weaker tier for
   * no reason a person would recognize.
   */
  readonly incidentalFields: readonly string[]

  /**
   * Whether "the next unconsumed call to this tool" may answer.
   *
   * Opt-in, never a silent default. It is right for idempotent reads in a loop
   * and wrong nearly everywhere else, and the failure is quiet: the wrong
   * fixture answers and the run continues.
   */
  readonly allowPositionalMatch: boolean

  /** What a simulating sub-run should know about this tool. Ignored otherwise. */
  readonly simulateHint?: string
}

/**
 * The spec for a tool that changes the world.
 *
 * It never executes live under the shim, so `safeToReplayLive` is meaningless
 * and the miss policy narrows to the two honest answers.
 */
export interface EffectfulEvalSpec extends ToolEvalSpecBase {
  /** Meaningless on an effectful tool, so the type refuses it. */
  readonly safeToReplayLive?: never

  readonly defaultMissPolicy: EffectfulMissPolicy
}

/**
 * The spec for a read-only tool whose source may drift between recording and
 * replay: a search index, a document store.
 *
 * The drift is the point. Holding the input constant is impossible here, so an
 * experiment may opt into running it live and accept that comparisons are no
 * longer apples to apples.
 */
export interface ReplayableEvalSpec extends ToolEvalSpecBase {
  readonly safeToReplayLive: true
  readonly defaultMissPolicy: MissPolicy
}

/** The spec for a read-only tool that may not run during replay. The common case. */
export interface OfflineEvalSpec extends ToolEvalSpecBase {
  readonly safeToReplayLive: false
  readonly defaultMissPolicy: OfflineMissPolicy
}

/** Either read-only spec. What a {@link ReadOnlyTool} may be registered with. */
export type ReadOnlyEvalSpec = ReplayableEvalSpec | OfflineEvalSpec

/**
 * Three variants rather than one interface with optional fields, so two rules
 * from the eval design are compile errors instead of review comments: an
 * effectful tool may only `fail` or `simulate`, and only a tool claiming
 * `safeToReplayLive` may go `live`.
 */
export type ToolEvalSpec = EffectfulEvalSpec | ReadOnlyEvalSpec

/**
 * What a tool that registered no spec gets.
 *
 * The strictest reading of every field, because the alternative to a miss is a
 * fixture answering a call it was not recorded for. Named and exported rather
 * than inlined into the matcher, so a host can see exactly what opting out
 * costs.
 */
export function defaultEvalSpec(effectful: boolean): ToolEvalSpec {
  const base = {
    identityFields: [],
    incidentalFields: [],
    allowPositionalMatch: false,
    defaultMissPolicy: 'fail',
  } as const
  return effectful ? base : { ...base, safeToReplayLive: false }
}

/** Whether a spec allows the tier a replay is about to use. */
export function allowsTier(spec: ToolEvalSpec, tier: string): boolean {
  if (!(MATCH_TIERS as readonly string[]).includes(tier)) {
    return false
  }
  return tier !== 'positional' || spec.allowPositionalMatch
}
