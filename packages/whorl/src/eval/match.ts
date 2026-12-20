/**
 * Picking the recorded call that answers a live one.
 *
 * A replayed model does not ask for exactly the calls the recording holds.
 * Different arguments, a different order, extra calls, missing ones. Often
 * that difference is the thing an experiment set out to measure, so nothing
 * here tries to stop it. The job is to answer where an honest answer exists
 * and to say so plainly where one does not.
 *
 * Everything in this file is a pure function of what it is handed. No clock,
 * no network, no randomness. A replay you cannot run twice and get the same
 * fixtures from tells you nothing.
 */

import { type ToolArguments, type ToolEvalSpec } from '../tools/index.js'
import { allowsTier } from '../tools/eval.js'
import { canonicalArgumentsHash, identityArguments } from '../tools/canonicalize.js'
import { type MatchTier } from '../tools/matching.js'
import type { Fixture } from './fixtures.js'

/**
 * The tiers a replay tries, strongest first, and the only ones that exist.
 *
 * Two of the four named tiers are not built. `matcher` runs a function the
 * host supplies and nothing supplies one yet. `positional` answers with "the
 * next unconsumed call to this tool", which is quiet and wrong often enough
 * that it waits until someone asks for it by name.
 *
 * So a tool whose spec opted into positional matching still misses here when
 * neither tier below answers. That is the point of driving the loop off this
 * list rather than off the full set: a call can only ever be answered at a
 * tier that is actually implemented.
 *
 * @internal
 */
export const REPLAY_TIERS = ['exact', 'identity'] as const satisfies readonly MatchTier[]

/**
 * A way a replay may match a live tool call to a recorded one: exactly by
 * arguments, or by the call's identity.
 *
 * @internal
 */
export type ReplayTier = (typeof REPLAY_TIERS)[number]

/**
 * A recorded call chosen to answer a live one, and how closely it matched.
 *
 * @internal
 */
export interface FixtureMatch {
  readonly fixture: Fixture
  readonly tier: ReplayTier
}

/**
 * The fixtures a replay has left.
 *
 * Stateful and single-use: one pool belongs to one replayed run, and taking a
 * fixture spends it.
 *
 * @internal
 */
export interface FixturePool {
  /**
   * The first unspent fixture that answers this call, or `undefined` for none.
   *
   * A returned fixture leaves the pool and never answers again. That is what
   * makes a tool called twice in a loop see the first recorded answer and then
   * the second, instead of the first one twice.
   */
  take(name: string, args: ToolArguments, spec: ToolEvalSpec): FixtureMatch | undefined

  /**
   * How many fixtures have not been taken. For reporting, not control.
   *
   * Taken, not answered. A fixture the shim picked and then could not read the
   * content of has still left the pool, and this counts it as gone — which is
   * what it is.
   */
  readonly remaining: number
}

/**
 * Builds a pool over a fixed set of fixtures.
 *
 * Only the grouping by tool name is worked out ahead of time. A fixture's
 * comparison key depends on the spec of the tool being called — which fields
 * are incidental, which are the identity — and that is not known until the
 * call arrives, so the keys are computed then.
 *
 * @internal
 */
export function createFixturePool(fixtures: readonly Fixture[]): FixturePool {
  const spent = new Set<Fixture>()
  const byName = new Map<string, Fixture[]>()
  for (const fixture of fixtures) {
    const recorded = byName.get(fixture.name)
    if (recorded === undefined) byName.set(fixture.name, [fixture])
    else recorded.push(fixture)
  }

  return {
    take(name, args, spec) {
      const candidates = (byName.get(name) ?? []).filter((fixture) => !spent.has(fixture))
      for (const tier of REPLAY_TIERS) {
        if (!allowsTier(spec, tier)) continue
        const wanted = keyFor(tier, spec, args)
        if (wanted === undefined) continue
        const hit = candidates.find((fixture) => keyFor(tier, spec, fixture.arguments) === wanted)
        if (hit !== undefined) {
          spent.add(hit)
          return { fixture: hit, tier }
        }
      }
      return undefined
    },

    get remaining() {
      return fixtures.length - spent.size
    },
  }
}

/**
 * The string two calls have to agree on at this tier, or `undefined` when there
 * is nothing to compare at it.
 *
 * Only the identity tier declines, and it declines for a call that supplied
 * none of the arguments the tool calls its identity — including a tool that
 * named none at all. Two such calls have equal keys no matter how different
 * they are, so matching them would answer every call to that tool with the
 * first recording of it.
 */
function keyFor(tier: ReplayTier, spec: ToolEvalSpec, args: ToolArguments): string | undefined {
  return tier === 'exact' ? canonicalArgumentsHash(spec, args) : identityArguments(spec, args)
}
