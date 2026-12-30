/**
 * A variant: one declared change to the configuration a case is replayed
 * under.
 *
 * The knobs are the ones `context.assembled` already records — the model, the
 * model settings, the system prompt version, the tool schemas, the placement,
 * where the slot block goes. So a run under a variant records the variant
 * automatically, and there is no second vocabulary for configuration to drift
 * out of step with the first.
 *
 * **A delta is a closed record and applying one is field by field.** Every key
 * is written out below, so a variant naming something this build cannot set is
 * a compile error for a host writing TypeScript and a refusal at declaration
 * time for one reading config off disk. A deep merge of unknown keys would take
 * either without a word and run something nobody declared.
 *
 * **Two kinds of knob, and only one of them fits in a stored declaration.** The
 * model name, a temperature, a step ceiling — those are values, and a
 * declaration holds them as they are. The adapter, the renderer, the assembly
 * policy, the estimator, the resolvers and the per-step settings function are
 * code, and no stored row can hold any of them. A variant names those by id, and the host hands the runner
 * a catalog mapping ids to the objects at start. Naming an id the catalog does
 * not hold is refused before any run.
 *
 * **A field a variant sets replaces the baseline's, whole.** Half a settings
 * block is not a settings block: a variant that names `modelSettings` states the
 * model settings in full, including the ones it is not changing. The same goes
 * for the restatement cadence and the slot declarations. `specs` is the one
 * exception and it is per tool name, because a miss-policy override is about
 * one tool and says nothing about the rest.
 */

import type {
  AssemblyConfig,
  AssemblyPolicy,
  Estimator,
  ModelAdapter,
  PlacementPolicy,
  Renderer,
  ResolverRegistry,
  RestatementSteps,
  ModelSettings,
  SlotBlockPosition,
  StepSettingsFunction,
  SystemPrompt,
} from '../run/index.js'
import type { SlotDeclaration } from '../slots/index.js'
import { type ToolDeclaration, type ToolEvalSpec } from '../tools/index.js'
import { parseToolEvalSpec } from '../tools/parse.js'
import type { ReplayCaseRequest } from './replay-case.js'

/**
 * The variant every experiment runs whether or not anyone declares it: the
 * baseline itself, with no delta on top.
 *
 * It has a name so that every eval run in an experiment carries a `variantId`.
 * Letting the baseline's runs carry none would leave a nameless group in every
 * report, and every reader of every report would have to know that the nameless
 * group is the baseline.
 *
 * @internal
 */
export const BASELINE_VARIANT_ID = 'baseline'

/**
 * The assembly knobs a declaration can hold.
 *
 * `estimator` is not here. It is code, so it is named by `estimatorId` on the
 * delta instead.
 *
 * @stable
 */
export interface AssemblyConfigDelta {
  readonly systemPrompt?: SystemPrompt
  readonly tools?: readonly ToolDeclaration[]
  readonly maxSteps?: number
  readonly defaultSuspensionTimeoutMs?: number
  readonly budgetLimit?: number
  readonly headroom?: number
  /**
   * Replaced whole, so a variant naming this states the cadence of every
   * restated field.
   *
   * Not a partial one, and the difference is bytes: a key left out does not fall
   * back to the baseline's number, it falls back to the framework's — so a
   * variant meaning to move one cadence would move all three and the report
   * would credit the change to the one it named.
   */
  readonly restatementSteps?: RestatementSteps
  readonly includeDate?: boolean
  readonly includeInterrupted?: boolean
  readonly placementPolicy?: PlacementPolicy
  readonly slotBlockPosition?: SlotBlockPosition
  /** Whether the system region ends with the notice on how to read slot content and tool results. */
  readonly dataNotice?: boolean
}

/**
 * A change over the baseline, in the same terms the recipe records.
 *
 * Every field left out means "whatever the baseline said". The six `*Id`
 * fields name something in the runner's catalog rather than carrying it,
 * because they are code and a stored row holds none.
 *
 * @stable
 */
export interface VariantDelta {
  readonly model?: string
  /** Replaced whole, not merged. Half a settings block is not a settings block. */
  readonly modelSettings?: ModelSettings
  readonly assembly?: AssemblyConfigDelta
  /** Replaced whole. These are what the run declares, not what the case holds. */
  readonly slotDeclarations?: readonly SlotDeclaration[]
  /** Miss-policy overrides by tool name. Layered per name over whatever was under them. */
  readonly specs?: Readonly<Record<string, ToolEvalSpec>>
  /** Picks the model adapter, and with it the provider the recipe records. */
  readonly adapterId?: string
  readonly rendererId?: string
  readonly policyId?: string
  readonly estimatorId?: string
  /** Picks the whole resolver registry the `ref` slot members are read through. */
  readonly resolversId?: string
  /**
   * Picks the function that chooses each step's model, its settings and tool
   * choice, so two variants can compare two turn shapes.
   *
   * A function and not a table of steps, because a turn's shape can depend on
   * what earlier steps did. "Answer with no tools once the search tool has run"
   * is a rule about the calls so far, and a table keyed by step number cannot
   * say it. Whatever the function picks is still recorded per step on
   * `context.assembled`, so the record shows each step's values even though the
   * declaration only holds a name.
   */
  readonly stepSettingsId?: string
}

/**
 * One change to test in an experiment, written as a change over the baseline configuration.
 *
 * @stable
 */
export interface Variant {
  /** Unique within an experiment, and written onto every run this variant produces. */
  readonly variantId: string
  /** For a human. Never parsed. */
  readonly label?: string
  readonly delta: VariantDelta
}

/**
 * The code a variant can pick between, by id.
 *
 * Handed to the runner at start by the host, never stored. A delta naming an id
 * that is not here is refused before anything runs, because the alternative is
 * a variant that reads as "policy v3" and ran as whatever the baseline had.
 *
 * @stable
 */
export interface VariantCatalog {
  readonly adapters?: Readonly<Record<string, ModelAdapter>>
  readonly renderers?: Readonly<Record<string, Renderer>>
  readonly policies?: Readonly<Record<string, AssemblyPolicy>>
  readonly estimators?: Readonly<Record<string, Estimator>>
  readonly resolvers?: Readonly<Record<string, ResolverRegistry>>
  readonly stepSettings?: Readonly<Record<string, StepSettingsFunction>>
}

/**
 * The configuration half of a case replay: what a variant produces, and exactly
 * what `replayCase` takes.
 *
 * Taken off `ReplayCaseRequest` rather than restated, so the two cannot drift
 * and the result spreads straight into a replay with nothing left to remember.
 * `tools` is in here because the registry is where a tool's own eval spec comes
 * from: drop it and every tool the variant did not name explicitly falls back
 * to the strictest miss policy with nothing saying so.
 *
 * @stable
 */
export type VariantConfig = Pick<
  ReplayCaseRequest,
  | 'renderer'
  | 'adapter'
  | 'model'
  | 'modelSettings'
  | 'stepSettings'
  | 'assembly'
  | 'tools'
  | 'policy'
  | 'slots'
  | 'specs'
>

/**
 * A variant cannot be turned into a configuration. Nothing was written and no
 * run was started.
 *
 * Thrown rather than returned, for the reason `ReplayError` is: this is not a
 * race anybody lost, it is a declaration that does not describe a run this
 * build can make.
 *
 * @advanced
 */
export class VariantError extends Error {
  override readonly name = 'VariantError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Puts a delta on top of a configuration and returns the configuration that
 * results.
 *
 * Field by field, every key written out. A spread would carry a key that is
 * present and holding `undefined` — which JSON produces and
 * `exactOptionalPropertyTypes` treats as different from absent — straight into
 * the config, and `budgetLimit: undefined` fails the turn rather than falling
 * back to what the baseline said.
 *
 * Apply these in layers to compose them: the baseline over the runner's own
 * defaults, then the variant over that.
 *
 * @internal
 */
export function applyVariant(
  base: VariantConfig,
  delta: VariantDelta,
  catalog: VariantCatalog = {},
): VariantConfig {
  const policy = pick(catalog.policies, delta.policyId, 'policy', base.policy)
  const slots = applySlots(base.slots, delta, catalog)
  const specs = applySpecs(base.specs, delta.specs)
  const stepSettings = pick(
    catalog.stepSettings,
    delta.stepSettingsId,
    'step-settings',
    base.stepSettings,
  )
  return {
    renderer: pick(catalog.renderers, delta.rendererId, 'renderer', base.renderer),
    adapter: pick(catalog.adapters, delta.adapterId, 'adapter', base.adapter),
    model: delta.model ?? base.model,
    modelSettings: delta.modelSettings ?? base.modelSettings,
    assembly: applyAssembly(base.assembly, delta.assembly, delta.estimatorId, catalog),
    // The tool registry itself is handlers, which no declaration can name. The
    // declarations a variant does vary live on `assembly.tools`.
    ...(base.tools === undefined ? {} : { tools: base.tools }),
    ...(stepSettings === undefined ? {} : { stepSettings }),
    ...(policy === undefined ? {} : { policy }),
    ...(slots === undefined ? {} : { slots }),
    ...(specs === undefined ? {} : { specs }),
  }
}

/**
 * The half of a miss-policy override that only the tools can settle.
 *
 * Two of the three rules a spec has to keep are about the tool's own effect: an
 * effectful tool may only fail on a miss, and only a tool that says it is safe
 * to replay live may go live. A stored declaration holds no tool declarations,
 * so those cannot be checked when it is written — they are checked here,
 * against the configuration a variant produced, before the first run.
 *
 * An override naming a tool this configuration does not offer is refused too.
 * Nothing would ever look it up, so it is a rule the person wrote and the run
 * never followed.
 *
 * Which tools count is the same rule the replay itself follows: the assembly's
 * own list when it has one, and the registry's otherwise. Never both — a config
 * that offers one tool and registers two would otherwise let an override for
 * the tool it does not offer pass here and go unread in the run.
 *
 * @internal
 */
export function checkSpecsAgainstTools(config: VariantConfig): readonly string[] {
  const offered = config.assembly.tools ?? config.tools?.declarations ?? []
  const declarations = new Map(offered.map((one) => [one.name, one]))
  const issues: string[] = []
  for (const [name, spec] of config.specs ?? []) {
    const declaration = declarations.get(name)
    if (declaration === undefined) {
      issues.push(`specs.${name}: this run offers no tool called "${name}", so nothing reads it`)
      continue
    }
    const checked = parseToolEvalSpec(spec, declaration)
    if (!checked.ok) {
      for (const issue of checked.issues) issues.push(`specs.${name}: ${issue}`)
    }
  }
  return issues
}

function applyAssembly(
  base: AssemblyConfig,
  delta: AssemblyConfigDelta | undefined,
  estimatorId: string | undefined,
  catalog: VariantCatalog,
): AssemblyConfig {
  const systemPrompt = over(delta?.systemPrompt, base.systemPrompt)
  const tools = over(delta?.tools, base.tools)
  const maxSteps = over(delta?.maxSteps, base.maxSteps)
  const timeout = over(delta?.defaultSuspensionTimeoutMs, base.defaultSuspensionTimeoutMs)
  const headroom = over(delta?.headroom, base.headroom)
  const estimator = pick(catalog.estimators, estimatorId, 'estimator', base.estimator)
  const restatementSteps = over(delta?.restatementSteps, base.restatementSteps)
  const includeDate = over(delta?.includeDate, base.includeDate)
  const includeInterrupted = over(delta?.includeInterrupted, base.includeInterrupted)
  const placementPolicy = over(delta?.placementPolicy, base.placementPolicy)
  const slotBlockPosition = over(delta?.slotBlockPosition, base.slotBlockPosition)
  const dataNotice = over(delta?.dataNotice, base.dataNotice)
  return {
    // The one required field, so it always has a value and never needs the
    // absent-or-present dance the rest do.
    budgetLimit: delta?.budgetLimit ?? base.budgetLimit,
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    ...(tools === undefined ? {} : { tools }),
    ...(maxSteps === undefined ? {} : { maxSteps }),
    ...(timeout === undefined ? {} : { defaultSuspensionTimeoutMs: timeout }),
    ...(headroom === undefined ? {} : { headroom }),
    ...(estimator === undefined ? {} : { estimator }),
    ...(restatementSteps === undefined ? {} : { restatementSteps }),
    ...(includeDate === undefined ? {} : { includeDate }),
    ...(includeInterrupted === undefined ? {} : { includeInterrupted }),
    ...(placementPolicy === undefined ? {} : { placementPolicy }),
    ...(slotBlockPosition === undefined ? {} : { slotBlockPosition }),
    ...(dataNotice === undefined ? {} : { dataNotice }),
    // The catalog comes with the agent's skills, which a variant does not
    // change, so it passes through as the base has it.
    ...(base.skills === undefined ? {} : { skills: base.skills }),
    ...(base.skillLimit === undefined ? {} : { skillLimit: base.skillLimit }),
  }
}

function applySlots(
  base: VariantConfig['slots'],
  delta: VariantDelta,
  catalog: VariantCatalog,
): VariantConfig['slots'] {
  const declarations = over(delta.slotDeclarations, base?.declarations)
  const resolvers = pick(catalog.resolvers, delta.resolversId, 'resolvers', base?.resolvers)
  if (declarations === undefined && resolvers === undefined) return undefined
  return {
    declarations: declarations ?? [],
    ...(resolvers === undefined ? {} : { resolvers }),
  }
}

/**
 * Miss-policy overrides, layered one name at a time.
 *
 * Per name rather than whole, because an override says something about one tool
 * and nothing at all about the others — replacing the map would silently take
 * every other tool back to the policy it was registered with.
 */
function applySpecs(
  base: ReadonlyMap<string, ToolEvalSpec> | undefined,
  delta: Readonly<Record<string, ToolEvalSpec>> | undefined,
): ReadonlyMap<string, ToolEvalSpec> | undefined {
  if (delta === undefined) return base
  const specs = new Map(base ?? [])
  for (const [name, spec] of Object.entries(delta)) specs.set(name, spec)
  return specs
}

/** A field the delta states wins; one it leaves out keeps whatever was underneath. */
function over<T>(delta: T | undefined, base: T | undefined): T | undefined {
  return delta === undefined ? base : delta
}

/**
 * Reads a named piece of code out of the catalog, or keeps the one already
 * there when the delta names none.
 *
 * An id the catalog does not hold throws. The alternative is a variant that
 * says it swapped the renderer and ran with the baseline's, scored against the
 * baseline, with nothing anywhere saying the swap never happened.
 */
function pick<T>(
  catalog: Readonly<Record<string, T>> | undefined,
  id: string | undefined,
  kind: string,
  base: T,
): T {
  if (id === undefined) return base
  const found = catalog?.[id]
  if (found === undefined) {
    throw new VariantError(
      `unknown-${kind}`,
      `this variant names ${kind} "${id}", and the runner's catalog has no ${kind} under that` +
        ` id — so the run would use the baseline's and the recipe would say the swap happened`,
    )
  }
  return found
}
