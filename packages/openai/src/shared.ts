/**
 * What the two OpenAI adapters share: reading loose JSON, naming an error, and
 * the retry loop.
 *
 * Both APIs fail the same way, because both go through the same SDK. A rate
 * limit, an overload or a dropped connection is worth another try. A bad
 * request is not, so a setting the model refuses fails at once with the API's
 * own words.
 */

import { setTimeout as delay } from 'node:timers/promises'
import { APIConnectionError, APIConnectionTimeoutError, APIError, APIUserAbortError } from 'openai'
import type { ModelResponse, PartialResponse, SendOptions } from '@rharvey/whorl/run'
import { ModelStreamError } from '@rharvey/whorl/run/advanced'

/**
 * A stream that ended badly in a way the SDK does not raise as an error of its
 * own: a response the API ended as failed, an `error` event, a stream that
 * stopped before the response did, or one that never reported usage.
 *
 * @advanced
 */
export class ResponseFailedError extends Error {
  override readonly name = 'ResponseFailedError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Whether a value is a plain JSON object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The value when it is a number, else `undefined`. */
export function countOf(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

/** The value when it is a string, else `undefined`. */
export function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** The renderer's bytes, back as a JSON object. */
export function decodeBody(body: Uint8Array): Record<string, unknown> {
  const decoded: unknown = JSON.parse(new TextDecoder().decode(body))
  if (!isRecord(decoded)) {
    throw new TypeError('a rendered request body must be a JSON object')
  }
  return decoded
}

/** What one attempt produced. The failure side carries what had arrived. */
export type AttemptOutcome =
  | { readonly ok: true; readonly response: ModelResponse }
  | {
      readonly ok: false
      readonly error: unknown
      readonly partial: PartialResponse
      /** Whether the provider yielded anything. An established stream is never retried. */
      readonly sawStream: boolean
    }

/** How {@link sendWithRetries} waits between attempts. */
export interface RetrySettings {
  /** Attempts after the first. */
  readonly budget: number
  readonly now: () => number
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  readonly random: () => number
}

/**
 * Runs `attempt` until it succeeds, fails in a way another try cannot fix, or
 * the budget runs out.
 *
 * Retries live here, not in the SDK. A retry inside the SDK is silent: its
 * wait lands inside the response time with nothing in the log to explain it.
 * So each attempt passes `maxRetries: 0` down, and every retry this loop
 * chooses goes out through `onRetry` first.
 */
export async function sendWithRetries(
  attempt: () => Promise<AttemptOutcome>,
  sendOptions: SendOptions,
  settings: RetrySettings,
): Promise<ModelResponse> {
  for (let tries = 1; ; tries += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- attempts are sequential by nature
    const outcome = await attempt()
    if (outcome.ok) return outcome.response

    const { error, partial, sawStream } = outcome
    const retriable = isRetriable(error)
    // An established stream is never retried. Whatever streamed may have
    // reached the user, and a second answer behind it would not be a retry of
    // the same request any more.
    if (sawStream || !retriable || tries > settings.budget || isAborted(sendOptions.signal)) {
      throw new ModelStreamError(codeOf(error), messageOf(error), partial, {
        retriable,
        cause: error,
      })
    }

    const asked = retryAfterMs(error, settings.now)
    const delayMs = asked ?? backoffMs(tries - 1, settings.random)
    const status = statusOf(error)
    sendOptions.onRetry?.({
      attempt: tries,
      code: codeOf(error),
      message: messageOf(error),
      ...(status === undefined ? {} : { status }),
      ...(asked === undefined ? {} : { retryAfterMs: asked }),
      delayMs,
    })
    // oxlint-disable-next-line eslint/no-await-in-loop -- the wait is the point
    await settings.sleep(delayMs, sendOptions.signal)
    if (isAborted(sendOptions.signal)) {
      throw new ModelStreamError('cancelled', 'aborted while waiting to retry', partial, {
        retriable: false,
      })
    }
  }
}

/** Stable and machine-readable. The provider's own code where it gave us one. */
function codeOf(error: unknown): string {
  // Most specific first. The abort and connection classes descend from
  // `APIError` with no status, and the generic arm would call them
  // `http-undefined`.
  if (error instanceof APIUserAbortError) return 'cancelled'
  if (error instanceof APIConnectionTimeoutError) return 'timeout'
  if (error instanceof APIConnectionError) return 'connection-error'
  if (error instanceof ResponseFailedError) return error.code
  if (error instanceof APIError) {
    return stringOf(error.code) ?? stringOf(error.type) ?? `http-${String(error.status)}`
  }
  if (error instanceof Error && error.name === 'AbortError') return 'cancelled'
  return 'stream-broken'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Whether trying again could work.
 *
 * Rate limits, overloads, server errors, and connections that dropped or timed
 * out before an answer are the retriable ones. A bad request is not.
 */
function isRetriable(error: unknown): boolean {
  if (error instanceof APIUserAbortError) return false
  if (error instanceof APIConnectionError) return true
  if (!(error instanceof APIError)) return false
  const { status } = error
  return (
    status === 408 || status === 409 || status === 429 || (status !== undefined && status >= 500)
  )
}

function statusOf(error: unknown): number | undefined {
  return error instanceof APIError ? error.status : undefined
}

// A function on purpose. An inline `signal?.aborted === true` after the sleep
// gets narrowed to `false` by the check before it, and the await in between is
// exactly when the flag can flip.
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/**
 * How long the provider asked us to wait, read off the failed response's
 * headers. `retry-after-ms` is milliseconds. `retry-after` is seconds, or an
 * HTTP date. Anything unreadable or negative counts as no request at all, and
 * the backoff schedule decides instead.
 */
function retryAfterMs(error: unknown, now: () => number): number | undefined {
  if (!(error instanceof APIError) || error.headers === undefined) return undefined
  const exact = error.headers.get('retry-after-ms')
  if (exact !== null) {
    const ms = Number.parseFloat(exact)
    if (Number.isFinite(ms) && ms >= 0) return ms
  }
  const header = error.headers.get('retry-after')
  if (header === null) return undefined
  const seconds = Number.parseFloat(header)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const at = Date.parse(header)
  if (Number.isNaN(at)) return undefined
  const wait = at - now()
  return wait >= 0 ? wait : undefined
}

/** Half a second doubling to eight, minus up to 25% jitter. */
function backoffMs(retriesDone: number, random: () => number): number {
  return Math.min(500 * 2 ** retriesDone, 8_000) * (1 - random() * 0.25)
}

/** Waits, and stops early when the caller aborts. The caller checks the signal after. */
export async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, signal === undefined ? undefined : { signal })
  } catch {
    // An abort ends the wait early, and the caller reads the signal to see why.
  }
}
