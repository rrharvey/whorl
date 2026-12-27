/**
 * The cells of a row in the inspector's outline: token counts, cost, time, and
 * the hovers that say what a figure is made of.
 *
 * A row rounds for a glance and its hover has the exact figure. A cell with
 * nothing in it means the row has no such figure. A dash means it should have
 * one and the record holds none, which is not a zero.
 */

import {
  formatCallCost,
  formatExactMs,
  formatInt,
  formatMoney,
  formatShare,
  formatTook,
} from '../format.js'
import { costGaps } from '../run-report.js'
import type { HostCost, RowCost, TokenSums, TraceRow } from '../trace.js'

/** The token counts of a row, or of a sum of rows. */
export type TokenCells = Partial<TokenSums>

/** Everything the row's requests sent, tokens the provider's cache covered included. */
function sentTokens(counts: TokenCells): number | undefined {
  if (counts.inputTokens === undefined) return undefined
  return counts.inputTokens + (counts.cacheReadTokens ?? 0) + (counts.cacheWriteTokens ?? 0)
}

/** Whether a row with no token count is missing one, or is a kind of row that has none. */
function missesTokens(row: TraceRow): boolean {
  return row.kind === 'model' && row.outcome !== 'not sent' && row.outcome !== 'open'
}

export function tokensIn(row: TraceRow): string {
  const sent = sentTokens(row)
  if (sent !== undefined) return formatInt(sent)
  return missesTokens(row) ? '—' : ''
}

export function tokensOut(row: TraceRow): string {
  if (row.outputTokens !== undefined) return formatInt(row.outputTokens)
  return missesTokens(row) ? '—' : ''
}

/** A cache count in words. */
function cached(count: number | undefined, words: string): string {
  return count === undefined ? `${words}: not reported` : `${words}: ${formatInt(count)}`
}

/** What the "in" figure is made of. A count the provider did not report says so, because it is not a zero. */
export function tokensInHint(counts: TokenCells): string | undefined {
  const sent = sentTokens(counts)
  if (sent === undefined) return undefined
  const share =
    counts.cacheReadTokens === undefined || counts.cacheReadTokens === 0
      ? ''
      : ` (${formatShare(counts.cacheReadTokens, sent)})`
  return [
    `new tokens: ${formatInt(counts.inputTokens ?? 0)}`,
    `${cached(counts.cacheReadTokens, 'read from the provider’s cache')}${share}`,
    cached(counts.cacheWriteTokens, 'written to the cache'),
  ].join('\n')
}

/** A row's cost at a glance, or why there is no figure. A plus means the figure is a floor. */
export function costCell(cost: RowCost | undefined): string {
  if (cost === undefined) return ''
  if (cost.kind === 'figure') {
    if (cost.figure.state === 'priced') return formatMoney(cost.figure.amount, cost.figure.currency)
    return cost.figure.reason === 'no-usage' ? '—' : 'no price'
  }
  if (cost.kind === 'host') {
    const host = cost.cost
    if (host.basis === 'priced') return formatMoney(host.figure.amount, host.figure.currency)
    if (host.basis === 'stated') return formatMoney(host.amount, host.currency)
    return host.basis === 'unpriced' ? 'no price' : ''
  }
  const rollup = cost.cost
  if (rollup.total === undefined) return rollup.complete ? '' : 'no price'
  return `${formatMoney(rollup.total.amount, rollup.total.currency)}${rollup.complete ? '' : '+'}`
}

/** Where an outside call's cost came from, in words. */
export function hostCostWords(cost: HostCost): string {
  if (cost.basis === 'priced') {
    return `price sheet ${cost.figure.priceSheetVersion}, from what your code recorded`
  }
  if (cost.basis === 'stated') {
    return cost.unpriced === undefined
      ? 'the amount your code gave'
      : `the amount your code gave. The price sheet could not price the call: ${cost.unpriced.reason}`
  }
  if (cost.basis === 'unpriced') return `no price: ${cost.figure.reason}`
  return 'your code recorded nothing to price'
}

export function costHint(cost: RowCost | undefined): string | undefined {
  if (cost === undefined) return undefined
  if (cost.kind === 'figure') {
    const figure = cost.figure
    return figure.state === 'priced'
      ? `${formatCallCost(figure.amount, figure.currency)}, from price sheet ${figure.priceSheetVersion}`
      : `No price: ${figure.reason}`
  }
  if (cost.kind === 'host') {
    const host = cost.cost
    if (host.basis === 'priced') {
      return `${formatCallCost(host.figure.amount, host.figure.currency)}, from ${hostCostWords(host)}`
    }
    if (host.basis === 'stated') {
      return `${formatCallCost(host.amount, host.currency)}, ${hostCostWords(host)}`
    }
    return hostCostWords(host)
  }
  const { total } = cost.cost
  const gaps = costGaps(cost.cost)
  const sum =
    total === undefined
      ? 'Everything under this row, added up'
      : `${formatCallCost(total.amount, total.currency)}, everything under this row added up`
  return gaps.length === 0 ? sum : `${sum}. Left out: ${gaps.join(', ')}`
}

/** How long a row took, at a glance. A dash means it has not ended. */
export function tookCell(row: TraceRow): string {
  return row.tookMs === undefined ? '—' : formatTook(row.tookMs)
}

/** A row's time in full: its exact length, where it sits in the run, and what it was spent on. */
export function timeHint(row: TraceRow, axis: { readonly startTs: number }): string {
  const from = row.startTs - axis.startTs
  const to = row.endTs === undefined ? undefined : row.endTs - axis.startTs
  const parts = [
    to === undefined
      ? `still open, started ${formatInt(from)} ms into the run`
      : `${formatExactMs(to - from)}, from ${formatInt(from)} to ${formatInt(to)} ms into the run`,
  ]
  if (row.retryWaitMs !== undefined && row.retryWaitMs > 0) {
    parts.push(`${formatInt(row.retryWaitMs)} ms of it planned as waits between retries`)
  }
  if (row.outsideMs !== undefined && row.outsideMs > 0) {
    parts.push(`${formatInt(row.outsideMs)} ms of it in outside calls`)
  }
  return parts.join(', ')
}
