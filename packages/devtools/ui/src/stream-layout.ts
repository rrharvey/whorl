/**
 * What the event stream draws around its rows: a heading where a run or a step
 * begins, each row's time since its run started, and a line where the run
 * waited.
 *
 * It reads the rows in the order the log holds them. The rows of one run can be
 * split by another run's, because a run inside another happens in the middle of
 * it. A run that comes back after such a break gets its heading again, so a
 * row's nearest heading above is always its own run.
 *
 * Headings come from the rows on show, so a run or a step with nothing on show
 * has no heading. Framework-free and unit-tested.
 */

import { stepApplies } from './event-detail.js'
import type { StreamItem } from './stream.js'

/** What the layout reads off an event. */
export interface LayoutEvent {
  readonly seq: number
  readonly ts: number
  readonly type: string
  readonly runId?: string | undefined
  /** The run whose work wrote a conversation event, such as a reply. */
  readonly causedByRunId?: string | undefined
  readonly stepIndex?: number | undefined
  readonly toolCallId?: string | undefined
  readonly durationMs?: number | undefined
  readonly payload: unknown
}

export interface LayoutRun {
  /** The run that started this one, when another did. */
  readonly parentRunId?: string | undefined
}

/** A stretch with nothing recorded, before a row. */
export interface Wait {
  readonly ms: number
  /**
   * `approval` and `answer` are a paused run waiting for a person or for the
   * host's code. `run` is any other silence inside a run. `between` is the time
   * between two runs, or between a run and the next message.
   */
  readonly kind: 'approval' | 'answer' | 'run' | 'between'
}

export interface RowLayout {
  /** Whether the row itself is on show. A shut run's first row keeps its heading and hides itself. */
  readonly shown: boolean
  /** The run whose heading sits above this row. */
  readonly run?: { readonly runId: string; readonly again: boolean }
  /** The step whose heading sits above this row. */
  readonly step?: number
  /** Milliseconds since the first event of the row's own run. Absent outside every run. */
  readonly sinceRun?: number
  readonly wait?: Wait
}

const HIDDEN: RowLayout = { shown: false }

/** How long a silence has to be before the stream says so. */
const QUIET_MS = 1000

/** The run a row belongs to, or undefined for something no run did. */
export function runOf(event: LayoutEvent): string | undefined {
  return event.runId ?? event.causedByRunId
}

/** Whether a run is shut, or sits inside one that is. */
function isShut(
  runId: string | undefined,
  shut: ReadonlySet<string>,
  runs: ReadonlyMap<string, LayoutRun>,
): boolean {
  const seen = new Set<string>()
  for (let at = runId; at !== undefined && !seen.has(at); at = runs.get(at)?.parentRunId) {
    if (shut.has(at)) return true
    seen.add(at)
  }
  return false
}

/** Whether a row can be seen: its filter shows it and no run around it is shut. */
export function rowShows<E extends LayoutEvent>(
  passes: (event: E) => boolean,
  shut: ReadonlySet<string>,
  runs: ReadonlyMap<string, LayoutRun>,
): (event: E) => boolean {
  return (event) => passes(event) && !isShut(runOf(event), shut, runs)
}

/** One entry per item, in order. A fork is always on show and has no run. */
export function layoutStream<E extends LayoutEvent>(
  items: readonly StreamItem<E>[],
  runs: ReadonlyMap<string, LayoutRun>,
  passes: (event: E) => boolean,
  shut: ReadonlySet<string>,
): readonly RowLayout[] {
  const startOf = new Map<string, number>()
  for (const item of items) {
    if (item.kind !== 'event') continue
    const runId = runOf(item.event)
    if (runId === undefined) continue
    startOf.set(runId, Math.min(startOf.get(runId) ?? Infinity, item.event.ts))
  }

  const headed = new Set<string>()
  const pausedFor = new Map<string, 'approval' | 'answer'>()
  // The model request and the tool calls each run has in flight.
  const working = new Map<string, Set<string>>()
  const untold = new Map<string, Wait>()
  // The run and the step the nearest headings name.
  let underRun: string | undefined
  let underStep: number | undefined
  let before: E | undefined

  return items.map((item): RowLayout => {
    if (item.kind === 'fork') {
      underRun = undefined
      underStep = undefined
      before = undefined
      return { shown: true }
    }
    const event = item.event
    const runId = runOf(event)
    const inFlight = runId === undefined ? undefined : working.get(runId)
    const wait = waitBefore(
      before,
      event,
      runId === undefined ? undefined : pausedFor.get(runId),
      inFlight !== undefined && inFlight.size > 0,
    )
    before = event
    if (runId !== undefined) {
      if (inFlight === undefined) working.set(runId, inFlightAfter(new Set(), event))
      else inFlightAfter(inFlight, event)
      if (event.type === 'run.paused') pausedFor.set(runId, pauseOf(event.payload))
      // The status written beside the pause is part of it. Anything after that is the run moving on.
      else if (event.type !== 'run.status.changed') pausedFor.delete(runId)
    }
    if (!passes(event)) {
      // The row that ends a pause may be filtered out. The next row of the run tells of the wait.
      if (runId !== undefined && (wait?.kind === 'approval' || wait?.kind === 'answer')) {
        untold.set(runId, wait)
      }
      return HIDDEN
    }
    const told = wait ?? (runId === undefined ? undefined : untold.get(runId))
    if (runId !== undefined) untold.delete(runId)

    const closed = isShut(runId, shut, runs)
    // A shut run keeps its first heading, which is what opens it again. A run inside it shows nothing.
    if (closed && (runId === undefined || headed.has(runId) || !onlyItself(runId, shut, runs))) {
      return HIDDEN
    }

    let run: RowLayout['run']
    if (runId !== underRun) {
      if (runId !== undefined) run = { runId, again: headed.has(runId) }
      underRun = runId
      underStep = undefined
    }
    if (runId !== undefined) headed.add(runId)
    if (closed) return { shown: false, ...(run === undefined ? {} : { run }) }

    let step: number | undefined
    if (
      runId !== undefined &&
      event.stepIndex !== undefined &&
      stepApplies(event.type) &&
      event.stepIndex !== underStep
    ) {
      step = event.stepIndex
      underStep = step
    }
    const start = runId === undefined ? undefined : startOf.get(runId)
    return {
      shown: true,
      ...(run === undefined ? {} : { run }),
      ...(step === undefined ? {} : { step }),
      ...(start === undefined ? {} : { sinceRun: event.ts - start }),
      ...(told === undefined ? {} : { wait: told }),
    }
  })
}

/** Whether a shut run is shut by itself, with nothing around it shut. */
function onlyItself(
  runId: string,
  shut: ReadonlySet<string>,
  runs: ReadonlyMap<string, LayoutRun>,
): boolean {
  return shut.has(runId) && !isShut(runs.get(runId)?.parentRunId, shut, runs)
}

function pauseOf(payload: unknown): 'approval' | 'answer' {
  return typeof payload === 'object' &&
    payload !== null &&
    'waitingFor' in payload &&
    payload.waitingFor === 'approval'
    ? 'approval'
    : 'answer'
}

const ENDS_WORK = new Set(['completed', 'failed', 'denied', 'expired', 'abandoned'])

/** Adds the work an event starts to what a run has in flight, or takes away the work it ends. */
function inFlightAfter(inFlight: Set<string>, event: LayoutEvent): Set<string> {
  // A crash took whatever was in flight with it.
  if (event.type === 'run.recovered') inFlight.clear()
  const isModel = event.type.startsWith('model.')
  if (!isModel && !event.type.startsWith('tool.call.')) return inFlight
  const key = isModel ? 'model' : (event.toolCallId ?? 'tool')
  if (event.type.endsWith('.started')) inFlight.add(key)
  else if (ENDS_WORK.has(event.type.slice(event.type.lastIndexOf('.') + 1))) inFlight.delete(key)
  return inFlight
}

/**
 * The silence before a row, where it is worth a line. The time a model or a
 * tool took is left out, because the row that ends the work already states it.
 */
function waitBefore(
  before: LayoutEvent | undefined,
  event: LayoutEvent,
  paused: 'approval' | 'answer' | undefined,
  working: boolean,
): Wait | undefined {
  if (before === undefined) return undefined
  const ms = event.ts - before.ts
  if (ms < QUIET_MS) return undefined
  const runId = runOf(event)
  if (runId === undefined || runOf(before) !== runId) return { ms, kind: 'between' }
  if (paused !== undefined) return { ms, kind: paused }
  // A run event with work in flight is news: the work was cut short.
  if (event.durationMs !== undefined || (working && !event.type.startsWith('run.')))
    return undefined
  return { ms, kind: 'run' }
}
