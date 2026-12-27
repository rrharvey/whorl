/**
 * An experiment: a dataset, a baseline, some variants, and what it may cost.
 *
 * Declared, versioned, and stored before anything runs. A declaration is
 * immutable — editing one writes the next version beside it — because a score
 * is meaningless without the exact configuration it ran under, and a
 * declaration that could be edited underneath a finished run would make every
 * one of its scores unreadable.
 *
 * **The spend ceiling is a required field, not a checked one.** An experiment
 * is a dataset times variants times trials, and that multiplication is easy to
 * write and hard to feel. A declaration without a ceiling does not compile and
 * does not parse, so the person who wrote the multiplication is the person who
 * says what it may cost. There is no default, because every number is wrong for
 * somebody and being wrong in this direction is silent.
 *
 * **There is no clock-policy field, and the reason is worth stating.** The only
 * clock this build has is the `now` a turn is handed, and pinning that pins
 * every timestamp the log writes — so every step duration and every latency in
 * the meter reads zero for the whole experiment. The clock knob that does
 * something useful is `includeDate` in the assembly delta, which fixes whether
 * the date reaches the prompt at all. A real policy waits for a way to pin the
 * assembly date without pinning the log's clock.
 *
 * **What `experimentRef` on a run names is the execution, not this row.** Two
 * runs of the same declaration are two executions with two refs, so "what has
 * this experiment spent so far" is a query that selects exactly the runs one
 * ceiling governs. The execution names the declaration and its version, so
 * pooling them is a join anybody can do; splitting a pooled ref afterwards is
 * not possible at all.
 */

import type { PrincipalId, TenantId } from '../events/index.js'
import { renameKey } from '../events/upcast.js'
import type { ToolEvalSpec } from '../tools/index.js'
import type { DatasetId } from './case.js'
import {
  applyVariant,
  BASELINE_VARIANT_ID,
  type Variant,
  type VariantCatalog,
  type VariantConfig,
  type VariantDelta,
} from './variant.js'

/**
 * An experiment's identifier, unique within a tenant.
 *
 * Keyed across the whole store rather than per tenant, the same as a dataset
 * id: declaring one another tenant already holds is refused rather than given
 * its own namespace. Both change together when per-tenant namespacing is done.
 *
 * @advanced
 */
export type ExperimentId = string

/**
 * What an experiment may spend before it stops.
 *
 * Two units, because both are honest and neither covers the other. Tokens are
 * always countable — the meter produces them with no price sheet at all. Money
 * needs a sheet, which is the host's and which this framework ships none of, so
 * a money ceiling on a runner with no sheet is a ceiling that reads zero
 * forever and never fires. The runner refuses that rather than running under
 * it.
 *
 * It is a soft ceiling either way. Spend is checked between runs, so the
 * overshoot is at most one run per worker: a run already in flight finishes,
 * because aborting it would leave a truncated run whose spend is real and whose
 * score is noise.
 *
 * It counts harness spend only: the model calls whorl made for the experiment's
 * runs, as the metrics projection reports them. Host code that runs during an
 * experiment, such as a slot resolver or a scorer that calls a paid service,
 * spends where whorl cannot see, and none of that reaches the reading. The
 * total includes the sub-runs the projection has recorded under each trial.
 *
 * @stable
 */
export type SpendCeiling =
  | {
      readonly kind: 'money'
      /** The host's own currency code. Never converted, only compared. */
      readonly currency: string
      readonly amount: number
    }
  | { readonly kind: 'tokens'; readonly totalTokens: number }

/**
 * What a person writes. {@link ExperimentStore.declare} fills in the rest.
 *
 * @stable
 */
export interface ExperimentInput {
  readonly experimentId: ExperimentId
  readonly tenantId: TenantId
  /** For a human. Never parsed, never unique. */
  readonly label?: string
  readonly datasetId: DatasetId
  /** The membership every variant runs over. Pinned, so a later capture cannot change the run set. */
  readonly datasetVersion: number
  /** The configuration every variant starts from, over the runner's own defaults. */
  readonly baseline?: VariantDelta
  /** Each one a delta over the baseline. The baseline itself always runs and is not listed here. */
  readonly variants?: readonly Variant[]
  /** Runs per case per variant. Defaults to 1, so the expensive part of the multiplication is opt-in. */
  readonly trials?: number
  /** Required, and there is no default. */
  readonly ceiling: SpendCeiling
  /**
   * Give up on a variant after this many failed runs in a row from its start.
   * Defaults to 3. Zero runs every variant to the end.
   */
  readonly failFastAfter?: number
  /** Miss-policy overrides by tool name, under every variant. A variant may override these again. */
  readonly specs?: Readonly<Record<string, ToolEvalSpec>>
  /** Scorer ids, looked up in the runner's own scorer set at start. At least one. */
  readonly scorers: readonly string[]
  readonly declaredBy: PrincipalId
  readonly declaredAt: number
}

/**
 * A stored declaration: the input with the two defaults resolved and a version
 * on it.
 *
 * `trials` and `failFastAfter` are numbers here rather than optional, so the
 * runner never has to know what the default was. The row says what it ran.
 *
 * @stable
 */
export interface ExperimentDeclaration {
  readonly experimentId: ExperimentId
  readonly tenantId: TenantId
  /** Starts at 1 and goes up by one on every edit. Never rewritten. */
  readonly version: number
  readonly label?: string
  readonly datasetId: DatasetId
  readonly datasetVersion: number
  readonly baseline: VariantDelta
  readonly variants: readonly Variant[]
  readonly trials: number
  readonly ceiling: SpendCeiling
  readonly failFastAfter: number
  readonly specs?: Readonly<Record<string, ToolEvalSpec>>
  readonly scorers: readonly string[]
  readonly declaredBy: PrincipalId
  readonly declaredAt: number
}

/**
 * How many trials a declaration gets when it does not say.
 *
 * @internal
 */
export const DEFAULT_TRIALS = 1

/**
 * How many failures in a row abandon a variant when a declaration does not say.
 *
 * @internal
 */
export const DEFAULT_FAIL_FAST_AFTER = 3

/**
 * A declaration this build cannot run, or one that belongs to somebody else.
 *
 * Thrown rather than returned. A declaration is written by a person and read
 * back much later — after the budget is spent — so a mistake in one is a
 * startup error, the same as a typo in a tool's eval spec is.
 *
 * @advanced
 */
export class ExperimentError extends Error {
  override readonly name = 'ExperimentError'
  readonly code: string
  /** Every problem found, not just the first. One at a time means another round trip. */
  readonly issues: readonly string[]

  constructor(code: string, message: string, issues: readonly string[] = []) {
    super(message)
    this.code = code
    this.issues = issues
  }
}

/**
 * Every variant this declaration runs, the baseline first.
 *
 * The baseline is a variant with an empty delta and a reserved id, so every run
 * an experiment produces carries a `variantId` and no report has to have a rule
 * about the group with no name.
 *
 * @internal
 */
export function variantsOf(declaration: ExperimentDeclaration): readonly Variant[] {
  return [{ variantId: BASELINE_VARIANT_ID, delta: {} }, ...declaration.variants]
}

/**
 * The configuration one variant runs under.
 *
 * Three layers, applied in this order: the runner's own defaults, then the
 * declaration's baseline and its miss-policy overrides, then the variant. So a
 * variant naming a tool the experiment already overrode wins for that tool, and
 * leaves every other override standing.
 *
 * Throws when a delta names code the catalog does not hold. That is a refusal
 * of the whole variant and it happens before any run.
 *
 * @internal
 */
export function configFor(
  base: VariantConfig,
  declaration: ExperimentDeclaration,
  variant: Variant,
  catalog: VariantCatalog = {},
): VariantConfig {
  const baseline = applyVariant(base, declaration.baseline, catalog)
  const overridden =
    declaration.specs === undefined
      ? baseline
      : applyVariant(baseline, { specs: declaration.specs }, catalog)
  return applyVariant(overridden, variant.delta, catalog)
}

/**
 * Reads a declaration back from the JSON text a store kept.
 *
 * A store hands back exactly what it was given. A declaration that Whorl 0.3
 * stored calls a variant's model settings `sampling`. They come back under
 * `modelSettings`, so that experiment still runs. The stored text is not
 * changed.
 *
 * @advanced
 */
export function readDeclaration(text: string): ExperimentDeclaration {
  // A store only ever holds declarations that were checked on the way in.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const stored = JSON.parse(text) as ExperimentDeclaration
  return {
    ...stored,
    baseline: currentDelta(stored.baseline),
    variants: stored.variants.map(currentVariant),
  }
}

function currentVariant(variant: Variant): Variant {
  return { ...variant, delta: currentDelta(variant.delta) }
}

function currentDelta(delta: VariantDelta): VariantDelta {
  return renameKey({ ...delta }, 'sampling', 'modelSettings')
}
