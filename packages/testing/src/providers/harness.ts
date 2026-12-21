/**
 * The stand-in network the provider kit plays recorded responses through.
 */

import type { ProviderHarness, RecordedResponse } from './fixture.js'

/**
 * One response the stand-in `fetch` will give, in order.
 *
 * `breakAfter` cuts the body after that many bytes and then fails the stream,
 * the way a dropped connection does.
 */
export interface PlannedResponse extends RecordedResponse {
  readonly breakAfter?: number
}

/** A request the adapter made, as it arrived. */
export interface SentRequest {
  readonly url: string
  readonly method: string
  readonly body: Uint8Array
}

/** The harness, plus what happened through it. */
export interface ScriptedHarness {
  readonly harness: ProviderHarness
  readonly sent: readonly SentRequest[]
  readonly waits: readonly number[]
  /** Called as each request starts, before the response is handed back. */
  onRequest?: () => void
  /** Called as each wait starts. */
  onSleep?: () => void
}

/**
 * The body goes out in small pieces, so an adapter that assumes one event per
 * read, or splits a character across two reads wrongly, fails here and not in
 * production.
 */
const CHUNK_BYTES = 37

/**
 * A harness that gives the planned responses in order and repeats the last one
 * once they run out.
 */
export function scriptedHarness(plan: readonly PlannedResponse[]): ScriptedHarness {
  if (plan.length === 0) throw new Error('a scripted harness needs at least one response')
  const sent: SentRequest[] = []
  const waits: number[] = []
  let clock = 1_000

  const state: ScriptedHarness = {
    sent,
    waits,
    harness: {
      fetch: async (url, init) => {
        const request = new Request(url, init)
        const body = new Uint8Array(await request.arrayBuffer())
        sent.push({ url: request.url, method: request.method, body })
        state.onRequest?.()
        const signal = init?.signal ?? undefined
        if (signal?.aborted === true) throw abortError()
        const planned = plan[Math.min(sent.length - 1, plan.length - 1)]
        if (planned === undefined) throw new Error('unreachable: the plan is not empty')
        return new Response(bodyStream(planned, signal), {
          status: planned.status,
          headers: planned.headers ?? {},
        })
      },
      sleep: async (ms) => {
        waits.push(ms)
        state.onSleep?.()
        await Promise.resolve()
      },
      now: () => {
        clock += 1
        return clock
      },
      random: () => 0,
    },
  }
  return state
}

/** The body, piece by piece, failing where the plan says and when the caller aborts. */
function bodyStream(planned: PlannedResponse, signal: AbortSignal | undefined) {
  const bytes = new TextEncoder().encode(planned.body)
  const end = Math.min(planned.breakAfter ?? bytes.length, bytes.length)
  let at = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      // A macrotask between pieces, so a consumer sees them arrive over time.
      await new Promise((resolve) => setImmediate(resolve))
      if (signal?.aborted === true) {
        controller.error(abortError())
        return
      }
      if (at >= end) {
        if (planned.breakAfter === undefined) controller.close()
        else controller.error(new TypeError('terminated'))
        return
      }
      const next = Math.min(at + CHUNK_BYTES, end)
      controller.enqueue(bytes.slice(at, next))
      at = next
    },
  })
}

function abortError(): DOMException {
  return new DOMException('This operation was aborted', 'AbortError')
}
