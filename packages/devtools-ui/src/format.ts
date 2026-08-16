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
