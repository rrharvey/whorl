/**
 * Folding newly arrived events into the timeline already on screen.
 *
 * Two rules matter, and both are about not disturbing a reader who is looking
 * at something. An event already on screen keeps the exact object it had, so
 * the rail holding it does not tear down and rebuild. And the merged order is
 * the same order the server would have returned had the page been loaded a
 * moment later, so what you see live matches what you see after a reload.
 *
 * Framework-free and unit-tested.
 */

import type { TimelineRun } from '../../dist/index.js'
import type { ConversationTimeline, TimelineEvent } from '../../dist/advanced.js'
import { compositeKey } from './keys.js'

/**
 * What names an event. `seq` counts within one stream and so repeats across
 * runs; the run it was written by is the other half.
 */
function keyOf(event: TimelineEvent): string {
  return compositeKey(event.runId ?? '', String(event.seq))
}

/** The conversation's own stream sorts before any run's. */
function streamOf(event: TimelineEvent): string {
  return event.runId ?? ''
}

/**
 * Time first. Where two events share a millisecond, the conversation's own
 * comes first — a run starts because a message landed, never the other way
 * round — and two events from one stream stay in the order that stream wrote
 * them. The same comparison the server sorts by, so live order and reloaded
 * order agree.
 */
function byTime(a: TimelineEvent, b: TimelineEvent): number {
  if (a.ts !== b.ts) return a.ts - b.ts
  if (streamOf(a) !== streamOf(b)) return streamOf(a) < streamOf(b) ? -1 : 1
  return a.seq - b.seq
}

/** What a tail delivers: some events, and whatever it knows about their runs. */
export interface TimelineBatch {
  readonly events?: readonly TimelineEvent[]
  readonly runs?: readonly TimelineRun[]
  /** What the whole conversation has spent so far. */
  readonly metrics?: ConversationTimeline['metrics']
  /** Every model call priced on its own, as the server has them now. */
  readonly calls?: ConversationTimeline['calls']
  readonly priceSheet?: ConversationTimeline['priceSheet']
  /** The report of every run no other run started, as the server built them on this look. */
  readonly reports?: ConversationTimeline['reports']
  /** Whether the server could read the host's records into the reports. */
  readonly hostRecords?: ConversationTimeline['hostRecords']
  /** The whole conversation added up, as the server built it on this look. */
  readonly report?: ConversationTimeline['report']
}

/**
 * The timeline with the batch folded in. Returns the timeline it was given,
 * unchanged and identical, when the batch holds nothing new — so a poll that
 * finds nothing costs no render.
 */
export function mergeTimeline(
  current: ConversationTimeline,
  batch: TimelineBatch,
): ConversationTimeline {
  const events = mergeEvents(current.events, batch.events ?? [])
  const runs = mergeRuns(current.runs, batch.runs ?? [])
  const metrics =
    batch.metrics === undefined || sameMetrics(current.metrics, batch.metrics)
      ? current.metrics
      : batch.metrics
  // The calls arrive whole on every look, like the totals, so a later list
  // replaces the held one. An unchanged list keeps the object it had.
  const calls =
    batch.calls === undefined || sameJson(current.calls, batch.calls) ? current.calls : batch.calls
  const priceSheet =
    batch.priceSheet === undefined || sameJson(current.priceSheet, batch.priceSheet)
      ? current.priceSheet
      : batch.priceSheet
  // The reports and the state of the host's records also arrive whole. A
  // record can finish or a run can end with no new event on screen, so these
  // are compared by what they hold, not by whether the events moved.
  const reports =
    batch.reports === undefined || sameJson(current.reports, batch.reports)
      ? current.reports
      : batch.reports
  const hostRecords =
    batch.hostRecords === undefined || sameJson(current.hostRecords, batch.hostRecords)
      ? current.hostRecords
      : batch.hostRecords
  const report =
    batch.report === undefined || sameJson(current.report, batch.report)
      ? current.report
      : batch.report
  if (
    events === current.events &&
    runs === current.runs &&
    metrics === current.metrics &&
    calls === current.calls &&
    priceSheet === current.priceSheet &&
    reports === current.reports &&
    hostRecords === current.hostRecords &&
    report === current.report
  ) {
    return current
  }
  return {
    events,
    runs,
    metrics,
    calls,
    ...(priceSheet === undefined ? {} : { priceSheet }),
    ...(reports === undefined ? {} : { reports }),
    ...(hostRecords === undefined ? {} : { hostRecords }),
    ...(report === undefined ? {} : { report }),
  }
}

function mergeEvents(
  current: readonly TimelineEvent[],
  incoming: readonly TimelineEvent[],
): readonly TimelineEvent[] {
  const seen = new Set(current.map(keyOf))
  const fresh = incoming.filter((event) => !seen.has(keyOf(event)))
  if (fresh.length === 0) return current
  // Sorting the whole list rather than the new tail alone: an event can arrive
  // with a timestamp earlier than one already shown, and a stable sort leaves
  // everything else exactly where it was.
  return [...current, ...fresh].toSorted(byTime)
}

/**
 * Runs merge by id, and a later description of a run wins — a run that was
 * `running` when the page loaded is `succeeded` by the time it ends, and the
 * ending is the truth.
 */
function mergeRuns(
  current: readonly TimelineRun[],
  incoming: readonly TimelineRun[],
): readonly TimelineRun[] {
  if (incoming.length === 0) return current
  const byId = new Map(current.map((run) => [run.runId, run] as const))
  let changed = false
  for (const run of incoming) {
    const held = byId.get(run.runId)
    if (held !== undefined && same(held, run)) continue
    byId.set(run.runId, run)
    changed = true
  }
  if (!changed) return current
  return [...byId.values()].toSorted((a, b) => a.sequence - b.sequence)
}

/**
 * Field by field. Every field of a run listing is a string or a number except
 * `metrics`, which arrives as a new object on every look and is compared by
 * what it holds.
 */
function same(a: TimelineRun, b: TimelineRun): boolean {
  const left: Record<string, unknown> = { ...a, metrics: undefined }
  const right: Record<string, unknown> = { ...b, metrics: undefined }
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const key of keys) {
    if (left[key] !== right[key]) return false
  }
  return sameMetrics(a.metrics, b.metrics)
}

/** The server builds these totals the same way every time, so equal totals write out equal. */
function sameMetrics(
  a: ConversationTimeline['metrics'],
  b: ConversationTimeline['metrics'],
): boolean {
  return sameJson(a, b)
}

/** Two values the server built the same way, compared by what they hold. */
function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
