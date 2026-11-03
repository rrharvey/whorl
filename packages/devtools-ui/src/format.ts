export function formatMs(ms: number | undefined): string {
  if (ms === undefined) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

export function formatTokens(count: number): string {
  if (count < 1000) return String(count)
  return `${(count / 1000).toFixed(1)}k`
}

export function formatCost(cost: { currency: string; amount: number } | undefined): string {
  if (cost === undefined) return 'unpriced'
  return `${cost.amount.toFixed(4)} ${cost.currency}`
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
