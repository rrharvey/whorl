/**
 * How a replayed run answers a tool call it did not record.
 *
 * A replayed model never asks for exactly the recorded calls. Different
 * arguments, different order, extra calls, missing calls. Often that divergence
 * *is* the result an experiment set out to measure, so the matcher never
 * polices it. The matcher answers what it honestly can and records the rest.
 */

/**
 * Tried in order, first hit wins. Every fixture answers once, then leaves the
 * pool.
 *
 * The tiers get weaker down the list, so the tier that answered is worth
 * recording. A trajectory that resolved below `identity` has drifted from its
 * recording, and comparisons to that recording should say so.
 *
 * @internal
 */
export const MATCH_TIERS = [
  /** Same tool, canonicalized arguments hash equal. */
  'exact',
  /** Same tool, the declared `identityFields` equal. */
  'identity',
  /** A host-supplied matcher accepted a candidate. */
  'matcher',
  /** Same tool, next unconsumed call in recorded order. */
  'positional',
] as const

/**
 * One of the ways a replay can match a recorded tool call. {@link MATCH_TIERS} lists them.
 *
 * @internal
 */
export type MatchTier = (typeof MATCH_TIERS)[number]

/**
 * Tells whether a string names a {@link MatchTier}.
 *
 * @internal
 */
export function isMatchTier(value: string): value is MatchTier {
  return (MATCH_TIERS as readonly string[]).includes(value)
}

/**
 * What happens when no tier answered.
 *
 * Declared per tool, overridable per experiment. There is no safe default here,
 * which is why the declaration must state one.
 *
 * @stable
 */
export const MISS_POLICIES = [
  /**
   * The call fails and events say so — the step carries on, and the model gets
   * an error result the way it would from a tool that threw. The only honest
   * answer for most tools.
   */
  'fail',
  /** A declared static result, for tools whose result rarely matters. */
  'stub',
  /** A sub-run invents a result. Tagged `simulated` so scorers can discount it. */
  'simulate',
  /** Execute against the world. Read-only tools only, and the experiment opts in. */
  'live',
] as const

/**
 * What a replay does when no recorded call matches. {@link MISS_POLICIES} lists the choices.
 *
 * @stable
 */
export type MissPolicy = (typeof MISS_POLICIES)[number]

/**
 * Tells whether a string names a {@link MissPolicy}.
 *
 * @internal
 */
export function isMissPolicy(value: string): value is MissPolicy {
  return (MISS_POLICIES as readonly string[]).includes(value)
}

/**
 * What an effectful tool may do on a miss.
 *
 * An effectful tool never executes live under the shim, so `live` is gone. A
 * static `stub` is gone too: pretending a payment succeeded is worse than
 * failing.
 *
 * @stable
 */
export type EffectfulMissPolicy = Extract<MissPolicy, 'fail' | 'simulate'>

/**
 * What a tool with no `safeToReplayLive` claim may do on a miss.
 *
 * @stable
 */
export type OfflineMissPolicy = Exclude<MissPolicy, 'live'>
