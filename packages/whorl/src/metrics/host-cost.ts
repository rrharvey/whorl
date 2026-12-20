/**
 * Pricing one host record against the price sheet.
 *
 * A host record can carry the facts of what an outside call used: the tokens
 * of a model call the host made, and quantities of named meters such as one
 * paid search query. It can also carry an amount in US dollars the host
 * already knows. `priceHostRecord` turns those into one answer.
 *
 * The sheet wins over a stated amount whenever it can price everything the
 * record used. Tokens and quantities are facts, so a new sheet reprices old
 * records the same way it reprices whorl's own model calls. A stated amount
 * fills in only when the sheet cannot price the record, and the reason the
 * sheet failed stays beside it.
 */

import type { HostRecord } from './host-record.js'
import { priceSpend, priceUsage, type PriceSheet } from './price.js'
import type { CostBreakdown, CostFigure } from './record.js'

type Priced = Extract<CostFigure, { state: 'priced' }>
type Unpriced = Extract<CostFigure, { state: 'unpriced' }>

/**
 * What one host record cost, and on what grounds.
 *
 * - `priced`: the price sheet priced every token and every meter the record used.
 * - `stated`: the host's own `costUsd`, always in US dollars. When the record
 *   also used tokens or meters the sheet could not price, `unpriced` says why.
 * - `unpriced`: the record used tokens or meters, the sheet could not price
 *   them, and the host stated no amount.
 * - `none`: the record carries nothing to price. It still has its time.
 *
 * @stable
 */
export type HostCost =
  | { readonly basis: 'priced'; readonly figure: Priced }
  | {
      readonly basis: 'stated'
      readonly currency: 'USD'
      readonly amount: number
      readonly unpriced?: Unpriced
    }
  | { readonly basis: 'unpriced'; readonly figure: Unpriced }
  | { readonly basis: 'none' }

/**
 * The four token counts, summed. Used wherever a report totals tokens.
 *
 * @advanced
 */
export interface TokenSums {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

/**
 * Prices one host record, or says why it could not.
 *
 * A record that used both tokens and meters is priced whole or not at all. One
 * missing rate refuses the whole figure, for the same reason `priceUsage`
 * refuses. A total that silently dropped the part it could not price would
 * look like a bill and not be one.
 *
 * A stated amount is in US dollars whatever the sheet's currency. Whether it
 * may join a total in the sheet's currency is the reader's decision, so this
 * function reports it as stated and never converts it.
 *
 * @stable
 */
export function priceHostRecord(record: HostRecord, sheet: PriceSheet | undefined): HostCost {
  const figure = priceLineItems(record, sheet)
  if (figure?.state === 'priced') return { basis: 'priced', figure }
  if (record.costUsd !== undefined) {
    return {
      basis: 'stated',
      currency: 'USD',
      amount: record.costUsd,
      ...(figure === undefined ? {} : { unpriced: figure }),
    }
  }
  if (figure !== undefined) return { basis: 'unpriced', figure }
  return { basis: 'none' }
}

/** The sheet's figure for the record's tokens and meters. `undefined` when it used neither. */
function priceLineItems(record: HostRecord, sheet: PriceSheet | undefined): CostFigure | undefined {
  const spend = record.spend ?? []
  if (record.modelUsage === undefined && spend.length === 0) return undefined

  const model =
    record.modelUsage === undefined
      ? undefined
      : priceUsage(record.modelUsage.usage, sheet, {
          providerId: record.modelUsage.providerId,
          model: record.modelUsage.model,
        })
  if (model?.state === 'unpriced') return model

  const meters = spend.length === 0 ? undefined : priceSpend(spend, sheet)
  if (meters?.state === 'unpriced') return meters

  // Neither is unpriced here. The early return above means one is present.
  const first = model ?? meters
  if (first === undefined) return undefined
  const breakdown: CostBreakdown = {
    ...(model?.breakdown ?? { input: 0, output: 0 }),
    ...(meters?.breakdown.meters === undefined ? {} : { meters: meters.breakdown.meters }),
  }
  return {
    state: 'priced',
    priceSheetVersion: first.priceSheetVersion,
    currency: first.currency,
    amount: (model?.amount ?? 0) + (meters?.amount ?? 0),
    breakdown,
  }
}
