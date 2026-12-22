/**
 * Turning token counts into money, and refusing to when it cannot be done
 * honestly.
 *
 * The framework ships the mechanism and none of the numbers. That is the same
 * split as the logger: prices change, providers issue retroactive corrections,
 * hosts negotiate private rates, and currencies move — so a price table
 * maintained here would be wrong within a quarter, and wrong in the one place
 * where being wrong costs money. A host supplies the sheet.
 *
 * What a host that writes no code still gets is a working meter: every model
 * call, its tokens, its latency and its time to first token, rolled up by run,
 * by conversation and by experiment. Dollars appear the moment a sheet arrives,
 * and {@link staticPriceSheet} makes supplying one about ten lines.
 *
 * The rule underneath all of it: **never guess.** Three ways a figure can be
 * unavailable, each with its own name, and none of them produces a number.
 */

import type { NormalizedUsage } from '../run/index.js'
import { contentLabel } from '../run/content.js'
import { canonicalize } from '../tools/canonicalize.js'
import type { CostBreakdown, CostFigure } from './record.js'

/**
 * Rates per million tokens, which is how providers publish them. Per-token
 * rates would be a config file full of `3e-6` that nobody can proofread.
 *
 * @stable
 */
export interface ModelPrice {
  readonly inputPerMillion: number
  readonly outputPerMillion: number
  readonly cacheReadPerMillion?: number
  readonly cacheWritePerMillion?: number
}

/**
 * Turns token counts and other quantities into money, for each provider and model.
 *
 * @stable
 */
export interface PriceSheet {
  /**
   * Stamped on every figure priced under it. Required rather than defaulted,
   * for the same reason `AuditFilter.version` is: a row that claims a version
   * it was not priced under makes "why does this number say what it says"
   * permanently unanswerable.
   */
  readonly version: string
  /** ISO 4217. One currency per sheet — mixing them inside one sum is the bug this prevents. */
  readonly currency: string
  /** `undefined` when this sheet has no entry. Never a guess, never a zero. */
  priceFor(providerId: string, model: string): ModelPrice | undefined
  /**
   * The price of one unit of something that is not a model call, such as one
   * paid search query. `undefined` when this sheet has no entry. Optional, so
   * a sheet with only model prices still compiles, and every such quantity
   * reads `unpriced` under it.
   */
  priceForMeter?(meter: string): MeterPrice | undefined
}

/**
 * One unit of a named meter, in the sheet's currency.
 *
 * @stable
 */
export interface MeterPrice {
  readonly perUnit: number
}

/**
 * A quantity of something paid for that is not a model call, such as one
 * search query against a paid API, named the way the price sheet names it.
 *
 * Whorl records no such spend itself. A tool's calls to outside services
 * happen where whorl cannot see them, so the host records them in its own
 * store and prices them with {@link priceSpend} against the same sheet the
 * metrics projection uses.
 *
 * @stable
 */
export interface MeteredSpend {
  /** What was used. The price sheet looks it up by this name. */
  readonly meter: string
  readonly quantity: number
}

/**
 * The prices a static price sheet holds, with the version stamped on every figure it prices.
 *
 * @stable
 */
export interface PriceSheetSpec {
  /**
   * Leave it out and the version is the start of a hash of the currency, prices
   * and meters, such as `sha256:9f2c41d07ab3`, so it changes when a price does.
   * The order the prices are listed in does not count.
   */
  readonly version?: string
  /** Defaults to `USD`. */
  readonly currency?: string
  /** Keyed `providerId/model`, matched exactly. */
  readonly prices: Readonly<Record<string, ModelPrice>>
  /** Keyed by meter name, matched exactly. */
  readonly meters?: Readonly<Record<string, MeterPrice>>
}

/**
 * A sheet from a plain table.
 *
 * Matching is exact, never by prefix. A model name comes from the renderer's
 * own output, and a fuzzy match on something like `claude-opus-*` is how a new
 * model silently gets last year's price.
 *
 * @stable
 */
export function staticPriceSheet(spec: PriceSheetSpec): PriceSheet {
  const prices = new Map(Object.entries(spec.prices))
  const meters = new Map(Object.entries(spec.meters ?? {}))
  const currency = spec.currency ?? 'USD'
  return {
    version:
      spec.version ??
      contentLabel(canonicalize({ currency, prices: spec.prices, meters: spec.meters ?? {} })),
    currency,
    priceFor: (providerId, model) => prices.get(`${providerId}/${model}`),
    priceForMeter: (meter) => meters.get(meter),
  }
}

/**
 * Which model a figure is being priced for.
 *
 * @stable
 */
export interface PricedModel {
  readonly providerId: string
  readonly model: string
}

/**
 * Prices one response's usage, or says why it could not.
 *
 * A usage field that is present and non-zero with no rate behind it refuses the
 * whole figure rather than dropping the field. Pricing cache reads at the input
 * rate overbills by a known factor and leaving them out underbills, and either
 * produces a number that looks whole and is not.
 *
 * @stable
 */
export function priceUsage(
  usage: NormalizedUsage | undefined,
  sheet: PriceSheet | undefined,
  model: PricedModel | undefined,
): CostFigure {
  if (sheet === undefined) return { state: 'unpriced', reason: 'no-price-sheet' }
  if (usage === undefined) {
    return { state: 'unpriced', reason: 'no-usage', priceSheetVersion: sheet.version }
  }
  if (model === undefined) {
    return { state: 'unpriced', reason: 'unknown-model', priceSheetVersion: sheet.version }
  }

  const price = sheet.priceFor(model.providerId, model.model)
  if (price === undefined) {
    return { state: 'unpriced', reason: 'no-entry', priceSheetVersion: sheet.version }
  }

  const missing = missingRate(usage, price)
  if (missing !== undefined) {
    return {
      state: 'unpriced',
      reason: 'missing-rate',
      priceSheetVersion: sheet.version,
      field: missing,
    }
  }

  const breakdown: CostBreakdown = {
    input: perMillion(usage.inputTokens, price.inputPerMillion),
    output: perMillion(usage.outputTokens, price.outputPerMillion),
    ...(usage.cacheReadTokens === undefined
      ? {}
      : { cacheRead: perMillion(usage.cacheReadTokens, price.cacheReadPerMillion ?? 0) }),
    ...(usage.cacheWriteTokens === undefined
      ? {}
      : { cacheWrite: perMillion(usage.cacheWriteTokens, price.cacheWritePerMillion ?? 0) }),
  }

  return {
    state: 'priced',
    priceSheetVersion: sheet.version,
    currency: sheet.currency,
    amount:
      breakdown.input + breakdown.output + (breakdown.cacheRead ?? 0) + (breakdown.cacheWrite ?? 0),
    breakdown,
  }
}

/** The first usage field that was actually used and has no rate behind it. */
function missingRate(usage: NormalizedUsage, price: ModelPrice): string | undefined {
  // A field present and zero prices fine — there is nothing to charge for it.
  if ((usage.cacheReadTokens ?? 0) > 0 && price.cacheReadPerMillion === undefined) {
    return 'cacheReadTokens'
  }
  if ((usage.cacheWriteTokens ?? 0) > 0 && price.cacheWritePerMillion === undefined) {
    return 'cacheWriteTokens'
  }
  return undefined
}

function perMillion(tokens: number, rate: number): number {
  return (tokens * rate) / 1_000_000
}

/**
 * Prices quantities that are not model calls, or says why it could not.
 *
 * A host calls this for spend whorl never sees, such as the paid searches a
 * tool made, and adds the figure to what the metrics projection reports.
 *
 * The same rule as {@link priceUsage}: one meter with no rate refuses the whole
 * figure, because a total that silently left out the search queries it could
 * not price would look like a bill and not be one. Tokens are zero on this
 * figure because a meter counts no tokens.
 *
 * @stable
 */
export function priceSpend(
  spend: readonly MeteredSpend[],
  sheet: PriceSheet | undefined,
): CostFigure {
  if (sheet === undefined) return { state: 'unpriced', reason: 'no-price-sheet' }
  const meters: Record<string, number> = {}
  let amount = 0
  for (const entry of spend) {
    const price = sheet.priceForMeter?.(entry.meter)
    if (price === undefined) {
      return {
        state: 'unpriced',
        reason: 'missing-rate',
        priceSheetVersion: sheet.version,
        field: entry.meter,
      }
    }
    const cost = entry.quantity * price.perUnit
    meters[entry.meter] = cost
    amount += cost
  }
  return {
    state: 'priced',
    priceSheetVersion: sheet.version,
    currency: sheet.currency,
    amount,
    breakdown: { input: 0, output: 0, meters },
  }
}
