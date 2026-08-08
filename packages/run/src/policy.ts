/**
 * What an assembly policy is, and what the framework's own one is configured
 * with.
 *
 * The policy has three methods rather than the two `default-assembly-policy.md`
 * names. `decide` and `render` are that document's two passes. `replay` is the
 * third: it applies deviations that were already recorded, without running the
 * estimator, and it is how reconstruction gets back to the same blocks. Without
 * it, reconstruction would have to re-decide — which is the exact drift
 * `deviations[]` exists to prevent.
 */

import type { MessageNode } from '@rharvey/whorl-conversation'
import type {
  ContextAssembledPayload,
  Deviation,
  PlacementPolicy,
  RecordedDeviation,
} from './events.js'
import type { Block, SamplingParams } from './render.js'

/**
 * How the policy measures. It takes a byte count and nothing else, which is
 * what lets a `ref` part be measured without being resolved.
 */
export interface Estimator {
  /** Lands on `context.assembled` as `budgetEstimatorVersion`. */
  readonly version: string
  measure(bytes: number): number
}

/**
 * `whorl/chars-4`: byte length divided by four.
 *
 * **It rounds up.** Under-counting is the dangerous direction for a budget —
 * it lets a payload through that the provider then refuses, which is a failure
 * with no useful record. Over-counting evicts one message too many, which is
 * visible in `deviations[]` and costs a sentence of context.
 *
 * The version never changes. It is a pure function of bytes the store already
 * holds, so there is no cache to invalidate and nothing to get better at.
 */
export const CHARS_4: Estimator = {
  version: 'whorl/chars-4@1',
  measure(bytes: number): number {
    return Math.ceil(bytes / 4)
  },
}

export interface SystemPrompt {
  readonly text: string
  /** Lands on `context.assembled` as `systemPromptVersion`. */
  readonly version: string
}

/** Everything a host can set. See the config table in `default-assembly-policy.md`. */
export interface AssemblyConfig {
  readonly systemPrompt?: SystemPrompt
  /**
   * In the estimator's own units, and required. A number that pretends to know
   * the model is worse than a startup error, so there is no default.
   */
  readonly budgetLimit: number
  /** Fraction of `budgetLimit` the eviction search holds back. */
  readonly headroom?: number
  readonly estimator?: Estimator
  readonly includeDate?: boolean
  readonly includeInterrupted?: boolean
  readonly placementPolicy?: PlacementPolicy
}

/**
 * The same config with every default filled in and no optional keys.
 *
 * `exactOptionalPropertyTypes` is on, so "absent" and "present and undefined"
 * are different types, and code that reads config should not have to care which
 * one it got.
 */
export interface ResolvedConfig {
  readonly systemPrompt: SystemPrompt | undefined
  readonly budgetLimit: number
  readonly headroom: number
  readonly estimator: Estimator
  readonly includeDate: boolean
  readonly includeInterrupted: boolean
  readonly placementPolicy: PlacementPolicy
}

export function resolveConfig(config: AssemblyConfig): ResolvedConfig {
  if (!Number.isFinite(config.budgetLimit) || config.budgetLimit <= 0) {
    throw new TypeError(`budgetLimit must be a positive number, got ${config.budgetLimit}`)
  }
  const headroom = config.headroom ?? 0.05
  if (!(headroom >= 0 && headroom < 1)) {
    throw new TypeError(`headroom must be in [0, 1), got ${headroom}`)
  }
  return {
    systemPrompt: config.systemPrompt,
    budgetLimit: config.budgetLimit,
    headroom,
    estimator: config.estimator ?? CHARS_4,
    includeDate: config.includeDate ?? false,
    includeInterrupted: config.includeInterrupted ?? false,
    placementPolicy: config.placementPolicy ?? 'substitute',
  }
}

/**
 * Everything assembly is allowed to read.
 *
 * There is no clock here and no entropy. `assembledAt` is the clock, passed in,
 * because a policy that reads the wall clock cannot be reconstructed and there
 * is nothing to show for it.
 */
export interface AssemblyInput {
  /** Root to head, oldest first. That is `pathTo` from `@rharvey/whorl-conversation`. */
  readonly path: readonly MessageNode[]
  readonly model: string
  /** Compared against a node's `reasoning.provider`, never switched on. */
  readonly providerId: string
  readonly sampling: SamplingParams
  readonly assembledAt: number
}

/**
 * The recipe fields the policy knows. The renderer supplies the other two, so
 * they are the two this type leaves out.
 */
export type PolicyRecipe = Omit<ContextAssembledPayload, 'rendererVersion' | 'renderedHash'>

export interface Decision {
  readonly blocks: readonly Block[]
  readonly deviations: readonly Deviation[]
  readonly recipe: PolicyRecipe
  /**
   * The eviction search ran out of things it was allowed to drop and is still
   * over its target.
   *
   * Advisory, not a failure. The target sits below the real limit by `headroom`,
   * and the estimator is an approximation of an approximation. What decides the
   * step is the hard-limit check against the rendered payload, which the loop
   * does after the renderer has run.
   */
  readonly overBudget: boolean
}

/**
 * Something about the input assembly cannot honestly render.
 *
 * Thrown rather than returned, because none of these are races a caller lost.
 * The loop turns it into `step.failed` carrying `code`.
 */
export class AssemblyError extends Error {
  override readonly name = 'AssemblyError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export interface AssemblyPolicy {
  /** Which policy ran. Lands on `context.assembled` as `assemblyPolicyId`. */
  readonly id: string
  /** How it behaved. Every rule is covered, so changing one bumps this. */
  readonly version: number
  decide(input: AssemblyInput, config: ResolvedConfig): Decision
  /**
   * The same blocks, from recorded deviations instead of a fresh decision.
   *
   * Runs no estimator. A deviation kind this build does not know is not
   * something to guess at — it throws, which is the taxonomy's third
   * reconstruction outcome, "inputs unavailable".
   */
  replay(
    input: AssemblyInput,
    config: ResolvedConfig,
    deviations: readonly RecordedDeviation[],
  ): readonly Block[]
}
