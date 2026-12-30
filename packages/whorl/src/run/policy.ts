/**
 * What an assembly policy is, and what the framework's own one is configured
 * with.
 *
 * A policy has three methods. `decide` picks the blocks for a step, and
 * `render` turns them into the request. `replay` applies deviations that were
 * already recorded, without running the token estimator. Rebuilding a past
 * request uses `replay`, so it gets back the same blocks. Deciding again could
 * pick different blocks, and `deviations[]` is recorded to prevent that.
 */

import type { MessageNode } from '../conversation/index.js'
import type { ContentHash } from '../events/index.js'
import type { ToolDeclaration } from '../tools/index.js'
import { contentLabel } from './content.js'
import type {
  ContextAssembledPayload,
  Deviation,
  PlacementPolicy,
  RecordedDeviation,
  RestatementSteps,
  SlotBlockPosition,
  Substitution,
} from './events.js'
import type { Block, ModelSettings } from './render.js'
import { LOAD_SKILL_TOOL, type SkillCatalogEntry } from './skills.js'
import type { ResolvedSlot } from './slot-assembly.js'

export type { SlotBlockPosition } from './events.js'

/**
 * How the policy measures. It takes a byte count and nothing else, which is
 * what lets a `ref` part be measured without being resolved.
 *
 * @stable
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
 *
 * @advanced
 */
export const CHARS_4: Estimator = {
  version: 'whorl/chars-4@1',
  measure(bytes: number): number {
    return Math.ceil(bytes / 4)
  },
}

/**
 * The system prompt text, with a version that is recorded on each `context.assembled` event.
 *
 * @stable
 */
export interface SystemPrompt {
  readonly text: string
  /**
   * Lands on `context.assembled` as `systemPromptVersion`. Leave it out and the
   * label is the start of the text's hash, such as `sha256:9f2c41d07ab3`, so it
   * changes whenever the text does. Set it for a prompt built from a template,
   * where every user would otherwise get a label of their own.
   */
  readonly version?: string
}

/**
 * How often a restated field is stated in full on steps where it has not
 * changed, when the host does not set its own cadence for that field.
 *
 * The default lives here rather than in `default.ts`, because it is a host
 * knob that `resolveConfig` fills in, the way it fills in `headroom` — and
 * `default.ts` reads config, so the dependency only runs one way.
 *
 * The cadence bounds how far back a pointer can reach, so a point read of one
 * step walks back at most this many events instead of scanning to step 0. A
 * run shorter than the cadence never triggers it — under the default
 * {@link MAX_STEPS} no run is longer — so it matters only when a host raises
 * `maxSteps` and lets runs go long.
 *
 * @internal
 */
export const RESTATEMENT_STEPS = 20

/**
 * How many steps one turn may take before the loop gives up.
 *
 * A tool loop that never converges is the failure mode this exists for: the
 * model calls a tool, reads the result, calls it again, forever. Twenty is
 * generous for real work and short enough that a runaway costs a few dollars
 * rather than a few hundred.
 *
 * @internal
 */
export const MAX_STEPS = 20

/**
 * How many calls of one step may run at the same time when their tools set
 * `concurrent`.
 *
 * Four lets a model that asks for a handful of lookups get them in about the
 * time of the slowest, without letting one step open dozens of requests to the
 * services behind its tools.
 *
 * @internal
 */
export const TOOL_CONCURRENCY = 4

/**
 * Everything a host can set on the default assembly policy.
 *
 * @stable
 */
export interface AssemblyConfig {
  readonly systemPrompt?: SystemPrompt
  /**
   * The tools this run offers, in the order they go out.
   *
   * Declared configuration rather than a per-call argument, because the schemas
   * enter the payload and so are covered by `renderedHash` — which makes them
   * the same kind of thing as the system prompt, not the same kind of thing as
   * the user's message.
   */
  readonly tools?: readonly ToolDeclaration[]
  /** How many steps one turn may take. Defaults to {@link MAX_STEPS}. */
  readonly maxSteps?: number
  /**
   * How many calls of one step may run at the same time, when their tools set
   * `concurrent`. Defaults to {@link TOOL_CONCURRENCY}. `1` runs every call
   * alone, whatever its tool declares.
   */
  readonly toolConcurrency?: number
  /**
   * How long one turn may spend working, in milliseconds. Time the run spends
   * paused, waiting for an approval or a client-side tool, does not count.
   * When it runs out, the run fails with the code `turn-timeout`. Left out,
   * a turn has no time limit.
   */
  readonly turnTimeoutMs?: number
  /**
   * How long one model request may take, in milliseconds, with the adapter's
   * own retries inside it. When it runs out, the run fails with the code
   * `model-call-timeout`. Left out, a model request has no time limit.
   */
  readonly modelCallTimeoutMs?: number
  /**
   * How long one tool call may take, in milliseconds, when its tool sets no
   * `timeoutMs` of its own. When it runs out, the call fails with the code
   * `tool-timeout`, and the model reads the failure and the run goes on.
   * Left out, a call has no time limit.
   */
  readonly toolTimeoutMs?: number
  /**
   * How long a suspended call may wait when its declaration does not say.
   *
   * The middle of the three layers in `@rharvey/whorl/tools`: a tool's own
   * `suspensionTimeoutMs` wins over this, and the framework's constant is
   * underneath both. `findExpiredSuspensions` reads it to measure each wait.
   */
  readonly defaultSuspensionTimeoutMs?: number
  /**
   * In the estimator's own units, and required. A number that pretends to know
   * the model is worse than a startup error, so there is no default.
   */
  readonly budgetLimit: number
  /** Fraction of `budgetLimit` the eviction search holds back. */
  readonly headroom?: number
  readonly estimator?: Estimator
  /**
   * The cadence of each restated field. Any key left out gets
   * {@link RESTATEMENT_STEPS}.
   */
  readonly restatementSteps?: Partial<RestatementSteps>
  readonly includeDate?: boolean
  readonly includeInterrupted?: boolean
  readonly placementPolicy?: PlacementPolicy
  /**
   * Where the slot block goes. Defaults to `after`, meaning after the
   * transcript.
   *
   * Slot content changes from step to step, and a provider caches the front of
   * the payload that did not change, so putting the slot block last keeps a
   * slot change from invalidating everything ahead of it. `before` puts it
   * between the system prompt and the transcript, which a host may want when
   * the transcript is long enough that state at the end reads as an
   * afterthought — at the cost of most of that caching.
   */
  readonly slotBlockPosition?: SlotBlockPosition
  /**
   * Whether the system region ends with the framework's notice on how to read
   * slot content and tool results. Defaults to `true`.
   *
   * The notice is the only place the model learns what the tags around slot
   * content mean. A host turns it off when its own system prompt says the
   * same thing in its own words.
   */
  readonly dataNotice?: boolean
  /**
   * The catalog of skills the model may load, one entry per skill.
   *
   * The default policy writes it into the system part, after the system
   * prompt, and records it on `context.assembled`. A host that declares
   * skills also offers the `load_skill` tool, whose results the policy then
   * leaves unescaped. Left out, the agent has no skills and the request reads
   * as it would without the feature.
   *
   * An entry with `calledBy: 'person'` stays out of the text and is still
   * recorded.
   *
   * An entry's `tools` are held back until that skill is loaded. The run
   * loop works out which, and hands the policy only the tools it offers.
   */
  readonly skills?: readonly SkillCatalogEntry[]
  /**
   * How many of the newest skill loads stay in view when old turns are
   * trimmed, counting the model's loads and the skills a person called
   * together. Read only when `tools` has no `load_skill` with a
   * `keepNewestResults` of its own, as for an agent whose every skill only a
   * person can call.
   */
  readonly skillLimit?: number
}

/**
 * The same config with every default filled in and no optional keys.
 *
 * `exactOptionalPropertyTypes` is on, so "absent" and "present and undefined"
 * are different types, and code that reads config should not have to care which
 * one it got.
 *
 * @stable
 */
export interface ResolvedConfig {
  /** Its version is always filled in, from the text when the host gave none. */
  readonly systemPrompt: Required<SystemPrompt> | undefined
  readonly tools: readonly ToolDeclaration[]
  readonly maxSteps: number
  readonly toolConcurrency: number
  readonly turnTimeoutMs: number | undefined
  readonly modelCallTimeoutMs: number | undefined
  readonly toolTimeoutMs: number | undefined
  readonly defaultSuspensionTimeoutMs: number | undefined
  readonly budgetLimit: number
  readonly headroom: number
  readonly estimator: Estimator
  readonly restatementSteps: RestatementSteps
  readonly includeDate: boolean
  readonly includeInterrupted: boolean
  readonly placementPolicy: PlacementPolicy
  readonly slotBlockPosition: SlotBlockPosition
  readonly dataNotice: boolean
  /**
   * Each declared tool's `keepNewestResults`, by tool name, for the tools that
   * set one. The `load_skill` entry counts the skills a person called as well,
   * and is there whenever the agent's skills have a limit.
   *
   * Read from every tool the run declares, once, before any step narrows the
   * offered tools. A step that does not offer a tool still keeps that tool's
   * earlier results, because the results are already in the conversation.
   */
  readonly keepNewestResults: ReadonlyMap<string, number>
  /** Empty when the agent declares no skills. */
  readonly skills: readonly SkillCatalogEntry[]
}

/**
 * Throws a `TypeError` for a time limit that is not a positive, finite number
 * of milliseconds. `undefined` means no limit and passes.
 *
 * @internal
 */
export function checkTimeLimit(field: string, ms: number | undefined): void {
  if (ms === undefined) return
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
    throw new TypeError(`${field} must be a positive number of milliseconds, got ${String(ms)}`)
  }
}

/**
 * Checks an {@link AssemblyConfig}, fills in its defaults, and throws a
 * `TypeError` on a value out of range.
 *
 * @stable
 */
export function resolveConfig(config: AssemblyConfig): ResolvedConfig {
  if (!Number.isFinite(config.budgetLimit) || config.budgetLimit <= 0) {
    throw new TypeError(`budgetLimit must be a positive number, got ${config.budgetLimit}`)
  }
  const headroom = config.headroom ?? 0.05
  if (!(headroom >= 0 && headroom < 1)) {
    throw new TypeError(`headroom must be in [0, 1), got ${headroom}`)
  }
  const restatementSteps: RestatementSteps = {
    systemPrompt: config.restatementSteps?.systemPrompt ?? RESTATEMENT_STEPS,
    tools: config.restatementSteps?.tools ?? RESTATEMENT_STEPS,
    slots: config.restatementSteps?.slots ?? RESTATEMENT_STEPS,
  }
  // Zero or less would mean a full statement on every step, which a host can
  // already ask for with 1. A non-integer would make "every N steps" depend on
  // how the comparison rounds.
  for (const [field, steps] of Object.entries(restatementSteps)) {
    if (!Number.isInteger(steps) || steps < 1) {
      throw new TypeError(`restatementSteps.${field} must be a positive integer, got ${steps}`)
    }
  }
  const maxSteps = config.maxSteps ?? MAX_STEPS
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new TypeError(`maxSteps must be a positive integer, got ${maxSteps}`)
  }
  const toolConcurrency = config.toolConcurrency ?? TOOL_CONCURRENCY
  if (!Number.isInteger(toolConcurrency) || toolConcurrency < 1) {
    throw new TypeError(`toolConcurrency must be a positive integer, got ${toolConcurrency}`)
  }
  for (const field of ['turnTimeoutMs', 'modelCallTimeoutMs', 'toolTimeoutMs'] as const) {
    checkTimeLimit(field, config[field])
  }
  const tools = config.tools ?? []
  const names = new Set(tools.map((tool) => tool.name))
  if (names.size !== tools.length) {
    throw new TypeError('two tools are declared with the same name')
  }
  const keepNewestResults = new Map<string, number>()
  for (const tool of tools) {
    const keep = tool.keepNewestResults
    if (keep === undefined) continue
    if (!Number.isInteger(keep) || keep < 1) {
      throw new TypeError(`${tool.name}: keepNewestResults must be a positive integer, got ${keep}`)
    }
    keepNewestResults.set(tool.name, keep)
  }
  const skills = config.skills ?? []
  if (new Set(skills.map((skill) => skill.name)).size !== skills.length) {
    throw new TypeError('two skills are declared with the same name')
  }
  if (config.skillLimit !== undefined && skills.length > 0) {
    if (!Number.isInteger(config.skillLimit) || config.skillLimit < 1) {
      throw new TypeError(`skillLimit must be a positive integer, got ${config.skillLimit}`)
    }
    if (!keepNewestResults.has(LOAD_SKILL_TOOL)) {
      keepNewestResults.set(LOAD_SKILL_TOOL, config.skillLimit)
    }
  }
  return {
    systemPrompt: labeledPrompt(config.systemPrompt),
    tools,
    maxSteps,
    toolConcurrency,
    turnTimeoutMs: config.turnTimeoutMs,
    modelCallTimeoutMs: config.modelCallTimeoutMs,
    toolTimeoutMs: config.toolTimeoutMs,
    defaultSuspensionTimeoutMs: config.defaultSuspensionTimeoutMs,
    budgetLimit: config.budgetLimit,
    headroom,
    estimator: config.estimator ?? CHARS_4,
    restatementSteps,
    includeDate: config.includeDate ?? false,
    includeInterrupted: config.includeInterrupted ?? false,
    placementPolicy: config.placementPolicy ?? 'substitute',
    slotBlockPosition: config.slotBlockPosition ?? 'after',
    dataNotice: config.dataNotice ?? true,
    keepNewestResults,
    skills,
  }
}

/**
 * Everything assembly is allowed to read.
 *
 * There is no clock here and no entropy. `assembledAt` is the clock, passed in,
 * because a policy that reads the wall clock cannot be reconstructed and there
 * is nothing to show for it.
 *
 * @stable
 */
export interface AssemblyInput {
  /** Root to head, oldest first. That is `pathTo` from `@rharvey/whorl/conversation`. */
  readonly path: readonly MessageNode[]
  readonly model: string
  /** Compared against a node's `reasoning.provider`, never switched on. */
  readonly providerId: string
  readonly modelSettings: ModelSettings
  readonly assembledAt: number
  /** Which step of the run this is, counting from 0. */
  readonly stepIndex: number
  /** Every declared slot's current members, already resolved. Empty if the run declares none. */
  readonly slots: readonly ResolvedSlot[]
  /**
   * Every substitution still active on this path — resolved the same way as
   * `slots`, by the loop, before `decide` runs. Empty on a run that has never
   * compacted, or where every past compaction was abandoned by a fork.
   */
  readonly substitutions: readonly Substitution[]
  /**
   * The bytes of every `ref` part on the path, keyed by its `uri`. The loop
   * reads them from the conversation's blob store before `decide` runs, so a
   * policy can send a file without waiting on storage. Absent or missing a
   * uri, a policy treats that part as one it cannot read.
   */
  readonly refContent?: ReadonlyMap<string, Uint8Array>
  /**
   * The last full statement of each restated field on this run, or absent on
   * the first step.
   *
   * The loop threads it, because the loop is what knows where the run has
   * been. A policy that tracked it in a field of its own would be a policy
   * with state, and two runs sharing one policy object would restate on each
   * other's cadence.
   */
  readonly prior?: PriorStatements
}

/**
 * What a pointer needs to point back at an earlier full statement.
 *
 * @stable
 */
export interface PriorStatement {
  readonly hash: ContentHash
  /** The `seq` of the event that carried the value. */
  readonly seq: number
  /** Which step wrote it, which is what the restatement cadence counts from. */
  readonly stepIndex: number
}

/**
 * One entry per restated field, keyed the way the recipe keys them.
 *
 * @stable
 */
export interface PriorStatements {
  readonly systemPrompt?: PriorStatement
  readonly tools?: PriorStatement
  readonly slots?: PriorStatement
  readonly skills?: PriorStatement
}

/**
 * The recipe fields the policy knows. The renderer supplies `rendererVersion`
 * and `renderedHash`. The loop supplies `toolChoice`, which changes the request
 * and never the blocks, so a policy has nothing to decide about it. The loop
 * supplies `guardrailNotes` too, because it adds them after the policy decided,
 * and `replySchema`, which changes the request and never the blocks.
 *
 * @stable
 */
export type PolicyRecipe = Omit<
  ContextAssembledPayload,
  'rendererVersion' | 'renderedHash' | 'toolChoice' | 'guardrailNotes' | 'replySchema'
>

/**
 * What an {@link AssemblyPolicy} chose for one step: the blocks to send, the
 * rules it bent, and how it got there.
 *
 * @stable
 */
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
 *
 * @advanced
 */
export class AssemblyError extends Error {
  override readonly name = 'AssemblyError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Decides which blocks go into the model's context on each step, and in what
 * order. The run loop calls `decide` once per step.
 *
 * @stable
 */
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
   * something to guess at — it throws and reports its inputs as unavailable
   * rather than re-deciding a question the recorded deviation already
   * answered.
   */
  replay(
    input: AssemblyInput,
    config: ResolvedConfig,
    deviations: readonly RecordedDeviation[],
  ): readonly Block[]
}

/**
 * The prompt with its version filled in, from the text when the host gave none.
 *
 * @internal
 */
export function labeledPrompt(
  prompt: SystemPrompt | undefined,
): Required<SystemPrompt> | undefined {
  if (prompt === undefined) return undefined
  return { text: prompt.text, version: prompt.version ?? contentLabel(prompt.text) }
}
