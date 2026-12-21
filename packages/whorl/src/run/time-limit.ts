/**
 * Time limits on a turn, a model call and a tool call.
 *
 * Each limit is an `AbortSignal` whose reason is a {@link TimeLimitExceeded}.
 * The run loop hands the signal to whatever it waits on, the same way it hands
 * on the host's own signal, and reads the reason to tell a limit that fired
 * from a host that cancelled. A host's cancel leaves the run loop waiting for
 * the work to stop. A limit does not wait, because work that ignores its
 * signal would otherwise hold the run past the limit it was given.
 */

import type { DurableEvent } from '../events/index.js'
import { RUN_PAUSED, RUN_RECOVERED } from './events.js'

/**
 * The failure code for a turn that ran past `turnTimeoutMs`.
 *
 * @internal
 */
export const TURN_TIMEOUT = 'turn-timeout'

/**
 * The failure code for a model request that ran past `modelCallTimeoutMs`.
 *
 * @internal
 */
export const MODEL_CALL_TIMEOUT = 'model-call-timeout'

/**
 * The failure code for a tool call that ran past its limit.
 *
 * @internal
 */
export const TOOL_TIMEOUT = 'tool-timeout'

/**
 * How long a model request that ignores its signal may keep going after its
 * limit fired, before the run stops waiting for it. An adapter that honors the
 * signal rejects well inside this, with the partial answer it holds, and that
 * partial answer is worth the wait: the user may already have read it.
 */
const MODEL_GRACE_MS = 500

/**
 * The reason a time limit aborts its signal with.
 *
 * @internal
 */
export class TimeLimitExceeded extends Error {
  override readonly name = 'TimeLimitExceeded'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/**
 * The limit behind an aborted signal, or `undefined` when the signal has not
 * aborted or the host aborted it.
 *
 * @internal
 */
export function exceededLimit(signal: AbortSignal | undefined): TimeLimitExceeded | undefined {
  return signal?.aborted === true && signal.reason instanceof TimeLimitExceeded
    ? signal.reason
    : undefined
}

/**
 * A signal that aborts when `parent` does, or when `ms` pass. `stop` clears
 * the timer, and every caller calls it once the work is done so no timer
 * outlives its run.
 *
 * @internal
 */
export interface Limited {
  readonly signal: AbortSignal | undefined
  stop(): void
}

/**
 * Adds a time limit to `parent`. With no `ms` it adds nothing and hands
 * `parent` back as it is.
 *
 * @internal
 */
export function limitSignal(
  parent: AbortSignal | undefined,
  ms: number | undefined,
  exceeded: () => TimeLimitExceeded,
): Limited {
  if (ms === undefined) return { signal: parent, stop: () => undefined }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(exceeded()), Math.max(0, ms))
  return {
    signal: parent === undefined ? controller.signal : AbortSignal.any([parent, controller.signal]),
    stop: () => clearTimeout(timer),
  }
}

/**
 * Waits for `work`, or for `signal` to abort with a time limit, whichever
 * comes first. A limit resolves to its {@link TimeLimitExceeded} after
 * `graceMs`, so work that honors the signal can settle with its own answer
 * first. A host's abort is not a limit, so this goes on waiting for `work`.
 *
 * @internal
 */
export async function raceLimit<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  graceMs = 0,
): Promise<{ readonly value: T } | { readonly exceeded: TimeLimitExceeded }> {
  if (signal === undefined) return { value: await work }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const limit = new Promise<{ readonly exceeded: TimeLimitExceeded }>((resolve) => {
    const check = (): void => {
      const exceeded = exceededLimit(signal)
      if (exceeded === undefined) return
      timer = setTimeout(() => resolve({ exceeded }), graceMs)
    }
    if (signal.aborted) check()
    else {
      onAbort = check
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
  try {
    return await Promise.race([work.then((value) => ({ value })), limit])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
  }
}

/**
 * {@link raceLimit} with the grace a model request gets.
 *
 * @internal
 */
export function raceModelLimit<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<{ readonly value: T } | { readonly exceeded: TimeLimitExceeded }> {
  return raceLimit(work, signal, MODEL_GRACE_MS)
}

/**
 * The turn's limit, with `usedMs` of it already spent by an earlier part of
 * the run.
 *
 * @internal
 */
export function limitTurn(
  parent: AbortSignal | undefined,
  turnTimeoutMs: number | undefined,
  usedMs: number,
): Limited {
  return limitSignal(
    parent,
    turnTimeoutMs === undefined ? undefined : turnTimeoutMs - usedMs,
    () =>
      new TimeLimitExceeded(
        TURN_TIMEOUT,
        `the turn ran past its limit of ${turnTimeoutMs} ms of working time`,
      ),
  )
}

/**
 * How long a run has spent working, in milliseconds, read from its own events.
 *
 * The run works from its first event until it pauses, and again from the
 * first event after a pause until the next pause or its last event. Time
 * spent paused, waiting for a person or a client, does not count. Nor does
 * the time a crashed process lay dead: a stretch ends at the last event before
 * `run.recovered`, and the next one starts there. The times
 * are the events' own `ts`, so two events written by processes with different
 * clocks can make a stretch read a little long or short.
 *
 * @internal
 */
export function workingTimeMs(events: readonly Pick<DurableEvent, 'type' | 'ts'>[]): number {
  let total = 0
  let start: number | undefined
  let last: number | undefined
  for (const event of events) {
    if (event.type === RUN_RECOVERED && start !== undefined && last !== undefined) {
      total += last - start
      start = undefined
    }
    start ??= event.ts
    last = event.ts
    if (event.type === RUN_PAUSED) {
      total += event.ts - start
      start = undefined
    }
  }
  if (start !== undefined && last !== undefined) total += last - start
  return Math.max(0, total)
}
