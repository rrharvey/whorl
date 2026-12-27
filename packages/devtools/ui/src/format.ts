import type { CostRollup } from '../../dist/advanced.js'

/**
 * A whole number as recorded, with a comma between each three digits so a
 * long one can be read at a glance. Never rounded and never abbreviated: a
 * developer comparing two calls needs `18,204`, and `18.2k` hides the
 * difference they are looking for.
 */
export function formatInt(count: number): string {
  const whole = Math.round(count)
  const digits = String(Math.abs(whole)).replaceAll(/\B(?=(\d{3})+(?!\d))/g, ',')
  return whole < 0 ? `-${digits}` : digits
}

/** A duration rounded for a glance, such as how long a run has been quiet. */
export function formatMs(ms: number | undefined): string {
  if (ms === undefined) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/**
 * A duration in whole milliseconds, which is the unit the record keeps. The
 * inspector uses this one, because two calls that both read `1.2s` can be
 * ninety milliseconds apart.
 */
export function formatExactMs(ms: number | undefined): string {
  if (ms === undefined) return '—'
  return `${formatInt(ms)} ms`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

/** A byte count in full, such as `8,412 B`. */
export function formatExactBytes(bytes: number): string {
  return `${formatInt(bytes)} B`
}

/** A token count in full. */
export function formatTokens(count: number): string {
  return formatInt(count)
}

export function formatCost(cost: { currency: string; amount: number } | undefined): string {
  if (cost === undefined) return 'unpriced'
  return `${cost.amount.toFixed(4)} ${cost.currency}`
}

/**
 * Money for one model call, to six decimal places. One call often costs less
 * than a hundredth of a cent, and four places would print most of them as
 * zero.
 */
export function formatCallCost(amount: number, currency: string): string {
  return `${amount.toFixed(6)} ${currency}`
}

/**
 * Money at a glance, for a row: `$0.0062`, `$12.35`, or `0.0062 EUR` in any
 * other currency. An amount too small for four places reads `<$0.0001`, so a
 * call that cost something never reads as free. The hover beside it has the
 * exact amount.
 */
export function formatMoney(amount: number, currency: string): string {
  const smallest = 0.0001
  const small = amount > 0 && amount < smallest
  const digits = amount === 0 ? '0' : (small ? smallest : amount).toFixed(amount >= 1 ? 2 : 4)
  const money = currency === 'USD' ? `$${digits}` : `${digits} ${currency}`
  return small ? `<${money}` : money
}

/**
 * A duration at a glance, for a row: `172 ms`, `2.1 s`, `1 m 4 s`, `1 h 25 m`
 * or `2 d 3 h`. The hover beside it has the exact figure.
 */
export function formatTook(ms: number): string {
  if (ms < 1000) return `${formatInt(ms)} ms`
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`
  const seconds = Math.round(ms / 1000)
  if (seconds < 3600) return `${Math.floor(seconds / 60)} m ${seconds % 60} s`
  const minutes = Math.round(ms / 60_000)
  if (minutes < 2880) return `${Math.floor(minutes / 60)} h ${minutes % 60} m`
  const hours = Math.round(ms / 3_600_000)
  return `${formatInt(Math.floor(hours / 24))} d ${hours % 24} h`
}

/** A rate per million tokens, as the price sheet states it. */
export function formatRate(perMillion: number | undefined, currency: string): string {
  return perMillion === undefined ? '—' : `${perMillion} ${currency} / 1M`
}

/** A share of a whole as a percentage with one decimal place, or a dash when the whole is zero. */
export function formatShare(part: number, whole: number): string {
  return whole <= 0 ? '—' : `${((part / whole) * 100).toFixed(1)}%`
}

/**
 * What a run or a tool call cost in full, from its report, or `undefined`
 * when nothing beneath it carried a cost. A total that leaves something out
 * reads "at least", because it is a floor and not the bill.
 */
export function formatRollup(cost: CostRollup): string | undefined {
  if (cost.total === undefined) return cost.complete ? undefined : 'unpriced'
  const money = formatCost(cost.total)
  return cost.complete ? money : `at least ${money}`
}

export function formatTimestamp(ts: number | undefined): string {
  if (ts === undefined) return '—'
  return new Date(ts).toISOString()
}

/**
 * How long ago `ts` was, in the coarsest unit that still says something:
 * "just now" inside a minute, then minutes, hours and days. Beyond a week the
 * date itself reads better than a count, so it falls back to the date.
 */
export function formatRelative(ts: number | undefined, now: number = Date.now()): string {
  if (ts === undefined) return '—'
  const seconds = Math.max(0, Math.round((now - ts) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days} d ago`
  return new Date(ts).toISOString().slice(0, 10)
}

/**
 * A recorded value as text: a string as it is, a number or boolean in full,
 * anything else as JSON. `missing` stands in for a value the record lacks.
 */
export function recordedText(value: unknown, missing = '?'): string {
  if (value === undefined || value === null) return missing
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}
