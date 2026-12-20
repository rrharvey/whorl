/**
 * The label and value rows the side panel draws, worked out here so the event
 * panel and the panels for a model call or a message read a figure the same
 * way. Framework-free.
 */

import type { ModelCall, Totals } from './folds.js'
import { stopPhrase } from './event-detail.js'
import { formatExactMs, formatTokens } from './format.js'
import type { StreamEvent, StreamItem } from './stream.js'

export interface Row {
  readonly label: string
  readonly value: string
  /** A plain sentence on what the figure is, for the hover. */
  readonly hint?: string
}

/**
 * A row is left out when neither column has anything to say. A conversation
 * with no tools should not carry three empty tool rows, and a provider that
 * never reports when the first token arrived should not imply it was instant.
 *
 * A token row is labelled with the usage field it sums. The other rows count
 * events, and no field holds a count, so they are labelled in short plain words.
 */
export const SPEND_ROWS: readonly {
  readonly label: string
  readonly hint?: string
  readonly read: (totals: Totals) => string
  readonly has?: (totals: Totals) => boolean
}[] = [
  {
    label: 'inputTokens',
    hint: 'Tokens the requests sent, summed over the model calls.',
    read: (totals) => formatTokens(totals.inputTokens),
  },
  {
    label: 'outputTokens',
    hint: 'Tokens the model wrote, summed over the model calls.',
    read: (totals) => formatTokens(totals.outputTokens),
  },
  {
    label: 'cacheReadTokens',
    hint: 'Tokens the provider read from its cache and did not process again.',
    read: (totals) => formatTokens(totals.cachedTokens),
    has: (totals) => totals.cachedTokens > 0,
  },
  {
    label: 'cacheWriteTokens',
    hint: 'Tokens the provider wrote to its cache for a later request to read.',
    read: (totals) => formatTokens(totals.cacheWriteTokens),
    has: (totals) => totals.cacheWriteTokens > 0,
  },
  { label: 'model calls', read: (totals) => String(totals.modelCalls) },
  {
    label: 'model time',
    hint: 'Request sent to response recorded, summed over the model calls.',
    read: (totals) => formatExactMs(totals.modelMs),
  },
  {
    label: 'slowest model call',
    read: (totals) => formatExactMs(totals.slowestModelMs),
    has: (totals) => totals.modelCalls > 1,
  },
  {
    label: 'first token, mean',
    hint: 'Request sent to firstTokenAt, averaged over the calls that recorded it.',
    read: (totals) =>
      totals.firstTokenMs === undefined ? '—' : formatExactMs(totals.firstTokenMs),
    has: (totals) => totals.firstTokenMs !== undefined,
  },
  {
    label: 'tool calls',
    read: (totals) => String(totals.toolCalls),
    has: (totals) => totals.toolCalls > 0,
  },
  {
    label: 'tool time',
    hint: 'durationMs, summed over the tool calls.',
    read: (totals) => formatExactMs(totals.toolMs),
    has: (totals) => totals.toolMs > 0,
  },
  {
    label: 'slowest tool call',
    read: (totals) => formatExactMs(totals.slowestToolMs),
    has: (totals) => totals.toolCalls > 1,
  },
  { label: 'messages', read: (totals) => String(totals.messages) },
  {
    label: 'elapsed',
    hint: 'First event counted to the last.',
    read: (totals) => formatExactMs(totals.elapsedMs),
  },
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
 * What one call has to say for itself, one row per recorded field.
 *
 * A row read straight off the record carries the field's name. A row worked
 * out from two timestamps says which two in its hint, so the figure can be
 * checked against the events.
 */
export function callRows(call: ModelCall): readonly Row[] {
  const rows: Row[] = []
  const add = (label: string, value: string | undefined, hint?: string): void => {
    if (value !== undefined) rows.push({ label, value, ...(hint === undefined ? {} : { hint }) })
  }
  add('model', call.model)
  add(
    'latency',
    call.tookMs === undefined ? undefined : formatExactMs(call.tookMs),
    'model.request.started to the response event, retries and their waits included.',
  )
  add(
    'first token',
    call.firstTokenMs === undefined ? undefined : formatExactMs(call.firstTokenMs),
    'model.request.started to firstTokenAt.',
  )
  add(
    'streaming',
    call.streamedMs === undefined ? undefined : formatExactMs(call.streamedMs),
    'firstTokenAt to lastTokenAt.',
  )
  add('inputTokens', call.inputTokens === undefined ? undefined : formatTokens(call.inputTokens))
  add('outputTokens', call.outputTokens === undefined ? undefined : formatTokens(call.outputTokens))
  add(
    'cacheReadTokens',
    call.cachedTokens === undefined ? undefined : formatTokens(call.cachedTokens),
  )
  add(
    'cacheWriteTokens',
    call.cacheWriteTokens === undefined ? undefined : formatTokens(call.cacheWriteTokens),
  )
  add(
    'stopReason',
    call.stopReason,
    call.stopReason === undefined
      ? undefined
      : `The model stopped because ${stopPhrase(call.stopReason)}.`,
  )
  add(
    'deltaCount',
    call.pieces === undefined ? undefined : String(call.pieces),
    'How many pieces the answer arrived in.',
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
