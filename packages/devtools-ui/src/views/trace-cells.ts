/**
 * The cells of a row in the inspector's outline: token counts, cost, and the
 * hovers that say what a figure is made of. A dash in a token cell means the
 * record holds no count for it, which is not a zero.
 */

import { formatCallCost, formatInt } from '../format.js'
import { costGaps } from '../run-report.js'
import type { RowCost, TraceBatch, TraceRow } from '../trace.js'

/** A token cell: the count in full, or a dash when the row holds none. */
export function tokens(count: number | undefined): string {
  return count === undefined ? '—' : formatInt(count)
}

/** Rows that never carry tokens leave the token cells empty, so a dash means "none recorded". */
export function hasTokens(row: TraceRow): boolean {
  return (
    row.kind === 'model' || row.kind === 'record' || row.kind === 'run' || row.kind === 'cancelled'
  )
}

/**
 * A row's cost: six decimal places, or why there is no figure. `currency` is
 * the total's, so an amount in another currency names its own.
 */
export function costCell(cost: RowCost | undefined, currency: string | undefined): string {
  if (cost === undefined) return ''
  if (cost.kind === 'figure') {
    if (cost.figure.state === 'priced') return cost.figure.amount.toFixed(6)
    return cost.figure.reason === 'no-usage' ? '—' : 'unpriced'
  }
  if (cost.kind === 'host') {
    const host = cost.cost
    if (host.basis === 'priced') return host.figure.amount.toFixed(6)
    if (host.basis === 'stated') {
      return host.currency === currency
        ? host.amount.toFixed(6)
        : `${host.amount.toFixed(6)} ${host.currency}`
    }
    return host.basis === 'unpriced' ? 'unpriced' : '—'
  }
  const rollup = cost.cost
  if (rollup.total === undefined) return rollup.complete ? '' : 'unpriced'
  return `${rollup.total.amount.toFixed(6)}${rollup.complete ? '' : ' +'}`
}

export function costHint(cost: RowCost | undefined): string | undefined {
  if (cost === undefined) return undefined
  if (cost.kind === 'figure') {
    const figure = cost.figure
    return figure.state === 'priced'
      ? `${formatCallCost(figure.amount, figure.currency)} under price sheet ${figure.priceSheetVersion}`
      : `No price: ${figure.reason}`
  }
  if (cost.kind === 'host') {
    const host = cost.cost
    if (host.basis === 'priced') {
      return `Priced by price sheet ${host.figure.priceSheetVersion} from what the host recorded`
    }
    if (host.basis === 'stated') {
      return host.unpriced === undefined
        ? 'The amount the host stated'
        : `The amount the host stated. The price sheet could not price it: ${host.unpriced.reason}`
    }
    if (host.basis === 'unpriced') return `No price: ${host.figure.reason}`
    return 'The host recorded nothing to price'
  }
  const gaps = costGaps(cost.cost)
  return gaps.length === 0
    ? 'Everything under this row, added up'
    : `Everything under this row, added up. Left out: ${gaps.join(', ')}`
}

/** What a row is called in the hover of its time bar. */
export function barHint(row: TraceRow, axis: { readonly startTs: number }): string {
  const from = row.startTs - axis.startTs
  const to = row.endTs === undefined ? undefined : row.endTs - axis.startTs
  const span =
    to === undefined
      ? `${formatInt(from)} ms, still open`
      : `${formatInt(from)}–${formatInt(to)} ms`
  const parts = [`${span} into the run`]
  if (row.retryWaitMs !== undefined && row.retryWaitMs > 0) {
    parts.push(`${formatInt(row.retryWaitMs)} ms of it planned as waits between retries`)
  }
  if (row.outsideMs !== undefined && row.outsideMs > 0) {
    parts.push(`${formatInt(row.outsideMs)} ms in the host's outside calls`)
  }
  return parts.join(', ')
}

/** What the batch chip says on hover. */
export function batchHint(batch: TraceBatch): string {
  const cap =
    batch.concurrency < batch.size
      ? ` At most ${batch.concurrency} ran at once, so a call waited for a place.`
      : ''
  return `These ${batch.size} calls ran at the same time, because each tool sets concurrent. Their results reached the conversation in the order the model asked.${cap}`
}
