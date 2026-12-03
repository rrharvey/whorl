/**
 * The label and value rows the side panel draws, worked out here so the event
 * panel and the panels for a model call or a message read a figure the same
 * way. Framework-free.
 */

import type { ModelCall, Totals } from './folds.js'
import { stopPhrase } from './event-detail.js'
import { formatMs, formatTokens } from './format.js'
import type { StreamEvent, StreamItem } from './stream.js'

export interface Row {
  readonly label: string
  readonly value: string
}

/**
 * A row is left out when neither column has anything to say. A conversation
 * with no tools should not carry three empty tool rows, and a provider that
 * never reports when the first token arrived should not imply it was instant.
 */
export const SPEND_ROWS: readonly {
  readonly label: string
  readonly read: (totals: Totals) => string
  readonly has?: (totals: Totals) => boolean
}[] = [
  { label: 'tokens sent', read: (totals) => formatTokens(totals.inputTokens) },
  { label: 'tokens back', read: (totals) => formatTokens(totals.outputTokens) },
  {
    label: 'read from cache',
    read: (totals) => formatTokens(totals.cachedTokens),
    has: (totals) => totals.cachedTokens > 0,
  },
  { label: 'model calls', read: (totals) => String(totals.modelCalls) },
  { label: 'time in the model', read: (totals) => formatMs(totals.modelMs) },
  {
    label: 'slowest call',
    read: (totals) => formatMs(totals.slowestModelMs),
    has: (totals) => totals.modelCalls > 1,
  },
  {
    label: 'first token',
    read: (totals) => (totals.firstTokenMs === undefined ? '—' : formatMs(totals.firstTokenMs)),
    has: (totals) => totals.firstTokenMs !== undefined,
  },
  {
    label: 'tool calls',
    read: (totals) => String(totals.toolCalls),
    has: (totals) => totals.toolCalls > 0,
  },
  {
    label: 'time in tools',
    read: (totals) => formatMs(totals.toolMs),
    has: (totals) => totals.toolMs > 0,
  },
  {
    label: 'slowest tool',
    read: (totals) => formatMs(totals.slowestToolMs),
    has: (totals) => totals.toolCalls > 1,
  },
  { label: 'messages', read: (totals) => String(totals.messages) },
  { label: 'wall clock', read: (totals) => formatMs(totals.elapsedMs) },
]

/** True when either column has something to say on this row. */
export function shows(
  row: { readonly has?: (totals: Totals) => boolean },
  spend: { readonly conversation: Totals; readonly run?: Totals },
): boolean {
  if (row.has === undefined) return true
  return row.has(spend.conversation) || (spend.run !== undefined && row.has(spend.run))
}

/**
 * What one call has to say for itself. Time to the first token is the figure a
 * total cannot give. It says how long the reader waited before anything
 * appeared, as against how long the whole answer took.
 */
export function callRows(call: ModelCall): readonly Row[] {
  const rows: Row[] = []
  const add = (label: string, value: string | undefined): void => {
    if (value !== undefined) rows.push({ label, value })
  }
  add('model', call.model)
  add('took', call.tookMs === undefined ? undefined : formatMs(call.tookMs))
  add('first token', call.firstTokenMs === undefined ? undefined : formatMs(call.firstTokenMs))
  add('then streamed', call.streamedMs === undefined ? undefined : formatMs(call.streamedMs))
  add('tokens sent', call.inputTokens === undefined ? undefined : formatTokens(call.inputTokens))
  add('tokens back', call.outputTokens === undefined ? undefined : formatTokens(call.outputTokens))
  add(
    'read from cache',
    call.cachedTokens === undefined || call.cachedTokens === 0
      ? undefined
      : formatTokens(call.cachedTokens),
  )
  add('stopped because', call.stopReason === undefined ? undefined : stopPhrase(call.stopReason))
  add(
    'arrived in',
    call.pieces === undefined
      ? undefined
      : `${call.pieces} ${call.pieces === 1 ? 'piece' : 'pieces'}`,
  )
  return rows
}

/** Which way was taken at the last split before this event. */
export function branchReason<E extends StreamEvent>(
  items: readonly StreamItem<E>[],
  event: E,
): string | undefined {
  let reason: string | undefined
  for (const item of items) {
    if (item.kind === 'event') {
      if (item.event === event) return reason
      continue
    }
    reason = item.options.find((option) => option.chosen)?.reason
  }
  return reason
}

/** How many splits are still to come on the path on screen. */
export function forksAhead<E extends StreamEvent>(
  items: readonly StreamItem<E>[],
  event: E,
): number {
  const at = items.findIndex((item) => item.kind === 'event' && item.event === event)
  if (at < 0) return 0
  return items.slice(at).filter((item) => item.kind === 'fork').length
}
