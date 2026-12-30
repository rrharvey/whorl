/**
 * The Anthropic model adapter: bytes out, a response back, deltas along the
 * way.
 *
 * **Timing is measured here and nowhere else.** `firstTokenAt` and
 * `lastTokenAt` are stamped as each delta arrives from the provider, before it
 * reaches the sink. That is one clock with no skew — measure it in the loop
 * instead and the number would say how busy our event loop was, not how fast
 * the model answered. It is also why `onDelta` is never awaited.
 *
 * The adapter re-parses the renderer's bytes rather than building params of its
 * own. What `renderedHash` promises is that the recorded hash covers what went
 * out, and the only way to keep that true is for the renderer to be the single
 * author of the request body.
 */

import { setTimeout as delay } from 'node:timers/promises'
import Anthropic, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from '@anthropic-ai/sdk'
import type { ProviderReasoning, ToolCall } from '@rharvey/whorl/conversation'
import {
  toolCallId as toToolCallId,
  type ContentPart,
  type ToolCallId,
} from '@rharvey/whorl/events'
import {
  inlineText,
  type ModelAdapter,
  type ModelResponse,
  type ModelUsage,
  type PartialResponse,
  type ProviderRequest,
  type SendOptions,
  type StopReason,
} from '@rharvey/whorl/run'
import { ModelStreamError } from '@rharvey/whorl/run/advanced'
import { PROVIDER_ID } from './render.js'

/**
 * The provider's stop reasons, mapped onto ours.
 *
 * Everything we have no word for becomes `other` rather than being invented a
 * name here — a new provider reason must never make an event unreadable, and
 * the raw value survives in `usage.provider` for anyone who needs it.
 *
 * @internal
 */
export function stopReason(reason: string | null): StopReason {
  switch (reason) {
    case 'end_turn':
      return 'end'
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'max-tokens'
    case 'stop_sequence':
      return 'stop-sequence'
    case 'tool_use':
      return 'tool-use'
    case 'refusal':
      return 'refusal'
    default:
      return 'other'
  }
}

/**
 * Usage, normalized, with the provider's own object carried verbatim beside it.
 *
 * The framework never reads the verbatim copy. It is there so a host's metrics
 * projection can find a field the normalized shape does not have, without that
 * shape quietly stopping being the contract.
 */
function usage(raw: Anthropic.Usage): ModelUsage {
  const normalized = {
    inputTokens: raw.input_tokens,
    outputTokens: raw.output_tokens,
    ...(raw.cache_read_input_tokens === null
      ? {}
      : { cacheReadTokens: raw.cache_read_input_tokens }),
    ...(raw.cache_creation_input_tokens === null
      ? {}
      : { cacheWriteTokens: raw.cache_creation_input_tokens }),
  }
  return { normalized, provider: raw }
}

/**
 * Usage for a stream that broke part-way.
 *
 * The provider reports it in two places: `message_start` carries the input
 * side, and every `message_delta` carries a running total of the output side.
 * Merging them is how an interrupted turn still says what it spent, which
 * matters because an abort takes this same path — spend that was real but
 * unreported is spend nobody can bill or explain.
 *
 * It cannot reuse {@link usage}: that takes the finished `Anthropic.Usage`,
 * whose `input_tokens` is a number, and a delta's is nullable. The merged
 * object keeps the provider's own field names, so a metrics projection reading
 * `usage.provider` sees the same shape it would on a response that finished.
 */
function mergedUsage(
  start: Anthropic.Usage | undefined,
  delta: Anthropic.MessageDeltaUsage | undefined,
): ModelUsage | undefined {
  if (start === undefined && delta === undefined) return undefined
  const raw: Record<string, unknown> = { ...start }
  // A later field wins, but only where the provider actually reported one.
  for (const [key, value] of Object.entries(delta ?? {})) {
    if (value !== null && value !== undefined) raw[key] = value
  }
  const cacheRead = countOf(raw['cache_read_input_tokens'])
  const cacheWrite = countOf(raw['cache_creation_input_tokens'])
  return {
    normalized: {
      inputTokens: countOf(raw['input_tokens']) ?? 0,
      outputTokens: countOf(raw['output_tokens']) ?? 0,
      ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
    },
    provider: raw,
  }
}

function countOf(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

/**
 * A signed reasoning block, stored so the renderer can hand it back verbatim.
 *
 * The whole block is serialized, not just its text. The provider signs it and
 * refuses a turn that edits it, so the framework keeps it opaque rather than
 * modelling fields it has no business understanding.
 */
function reasoning(block: Anthropic.ContentBlock): ProviderReasoning | undefined {
  if (block.type !== 'thinking' && block.type !== 'redacted_thinking') return undefined
  return { provider: PROVIDER_ID, block: inlineText(JSON.stringify(block), ['internal']) }
}

function textParts(content: readonly Anthropic.ContentBlock[]): readonly ContentPart[] {
  return content
    .filter((block) => block.type === 'text')
    .map((block) => inlineText(block.text, ['model-output']))
}

/**
 * The calls the model asked for, off the finished message.
 *
 * `input` comes back as a parsed object, so it is re-serialized here. The
 * arguments are stored as text because that is what the tree holds and what the
 * renderer sends back; a parsed object stored on the node would have to be
 * re-serialized on every later step instead of once here.
 */
function toolCalls(
  content: readonly Anthropic.ContentBlock[],
  streamed: ReadonlyMap<string, string>,
): readonly ToolCall[] {
  return content
    .filter((block) => block.type === 'tool_use')
    .map((block) => ({
      toolCallId: toToolCallId(block.id),
      name: block.name,
      // The text the model streamed, so the arguments read exactly as the
      // deltas that carried them. The parsed `input` stands in only when no
      // text streamed, as for a call that takes no arguments.
      arguments: inlineText(
        nonEmpty(streamed.get(block.id)) ?? JSON.stringify(block.input),
        ['tool-io'],
        'application/json',
      ),
    }))
}

function nonEmpty(text: string | undefined): string | undefined {
  return text === undefined || text === '' ? undefined : text
}

/**
 * The renderer's bytes, back as params.
 *
 * The round trip is lossless — `JSON.parse` keeps key order, and the SDK
 * serializes what it is given — so the request that leaves is the request
 * `renderedHash` covers.
 */
function paramsOf(request: ProviderRequest): Anthropic.MessageStreamParams {
  const decoded: unknown = JSON.parse(new TextDecoder().decode(request.body))
  if (typeof decoded !== 'object' || decoded === null) {
    throw new TypeError('a rendered request body must be a JSON object')
  }
  // The renderer built these bytes and the renderer is in this package. There
  // is no untrusted input here to validate against.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return decoded as Anthropic.MessageStreamParams
}

/** What `client.messages.stream` hands back. */
export interface MessageStreamLike extends AsyncIterable<Anthropic.MessageStreamEvent> {
  finalMessage(): Promise<Anthropic.Message>
}

/**
 * The whole of the SDK this adapter uses.
 *
 * Stated as an interface rather than taking `Anthropic` itself, so the surface
 * we depend on is written down and a test can supply it without a network. A
 * real client satisfies it structurally.
 *
 * @stable
 */
export interface MessagesClient {
  readonly messages: {
    stream(
      params: Anthropic.MessageStreamParams,
      options?: { readonly signal?: AbortSignal; readonly maxRetries?: number },
    ): MessageStreamLike
  }
}

/**
 * Settings for {@link anthropicAdapter}.
 *
 * @stable
 */
export interface AnthropicAdapterOptions {
  /** Bring your own, for a base URL or a test double. */
  readonly client?: MessagesClient
  /** Falls back to `ANTHROPIC_API_KEY`, the way the SDK does. */
  readonly apiKey?: string
  /** Injectable so tests get deterministic timing. Defaults to `Date.now`. */
  readonly now?: () => number
  /** Attempts after the first. Defaults to 2, the same budget the SDK gave itself. */
  readonly maxRetries?: number
  /** Injectable so tests never actually wait. Defaults to an abortable `setTimeout`. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** Jitter source for the backoff, injectable like `now`. Defaults to `Math.random`. */
  readonly random?: () => number
}

/** What one attempt produced. The failure side carries what had arrived. */
type AttemptOutcome =
  | { readonly ok: true; readonly response: ModelResponse }
  | {
      readonly ok: false
      readonly error: unknown
      readonly partial: PartialResponse
      /** Whether the provider yielded anything. An established stream is never retried. */
      readonly sawStream: boolean
    }

/**
 * A model adapter that sends requests to Anthropic's Messages API, streams the
 * answer, and retries errors the API marks as retriable.
 *
 * @stable
 */
export function anthropicAdapter(options: AnthropicAdapterOptions = {}): ModelAdapter {
  const client =
    options.client ?? new Anthropic(options.apiKey === undefined ? {} : { apiKey: options.apiKey })
  const now = options.now ?? Date.now
  const budget = options.maxRetries ?? 2
  const sleep = options.sleep ?? defaultSleep
  const random = options.random ?? Math.random

  return {
    providerId: PROVIDER_ID,

    /**
     * Retries live here, not in the SDK. A retry inside the SDK is silent:
     * its wait lands inside the response time with nothing in the log to
     * explain it. So each attempt passes `maxRetries: 0` down, and every retry
     * this loop chooses goes out through `onRetry` first.
     */
    async send(request: ProviderRequest, sendOptions: SendOptions): Promise<ModelResponse> {
      const params = paramsOf(request)

      for (let attempt = 1; ; attempt += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- attempts are sequential by nature
        const outcome = await attemptOnce(client, params, sendOptions, now)
        if (outcome.ok) return outcome.response

        const { error, partial, sawStream } = outcome
        const retriable = isRetriable(error)
        // An established stream is never retried. Whatever streamed may have
        // reached the user, and a second answer behind it would not be a retry
        // of the same request any more.
        if (sawStream || !retriable || attempt > budget || isAborted(sendOptions.signal)) {
          throw new ModelStreamError(codeOf(error), messageOf(error), partial, {
            retriable,
            cause: error,
          })
        }

        const asked = retryAfterMs(error, now)
        const delayMs = asked ?? backoffMs(attempt - 1, random)
        const status = statusOf(error)
        sendOptions.onRetry?.({
          attempt,
          code: codeOf(error),
          message: messageOf(error),
          ...(status === undefined ? {} : { status }),
          ...(asked === undefined ? {} : { retryAfterMs: asked }),
          delayMs,
        })
        // oxlint-disable-next-line eslint/no-await-in-loop -- the wait is the point
        await sleep(delayMs, sendOptions.signal)
        if (isAborted(sendOptions.signal)) {
          throw new ModelStreamError('cancelled', 'aborted while waiting to retry', partial, {
            retriable: false,
          })
        }
      }
    },
  }
}

/** One request to the provider, streamed to the end or to wherever it broke. */
async function attemptOnce(
  client: MessagesClient,
  params: Anthropic.MessageStreamParams,
  sendOptions: SendOptions,
  now: () => number,
): Promise<AttemptOutcome> {
  const text: string[] = []
  /** Tool calls under construction, by the stream's own block index. */
  const building = new Map<number, { id: ToolCallId; name: string; json: string[] }>()
  let deltaCount = 0
  let firstTokenAt: number | undefined
  let lastTokenAt: number | undefined
  /** What the provider has said about spend so far. See `mergedUsage`. */
  let usageStart: Anthropic.Usage | undefined
  let usageDelta: Anthropic.MessageDeltaUsage | undefined
  /** Whether the provider yielded anything at all, `message_start` included. */
  let sawStream = false

  /**
   * What we can honestly say arrived, at any moment.
   *
   * A half-streamed call is included, arguments and all. The tree has to be
   * able to say the model asked something it never finished asking — that
   * is the case `unpaired-tool-call:dropped` exists for, and discarding it
   * here would make the deviation unreachable.
   */
  const partial = (): PartialResponse => {
    const calls = [...building.values()].map((call) => ({
      toolCallId: call.id,
      name: call.name,
      arguments: inlineText(call.json.join(''), ['tool-io'], 'application/json'),
    }))
    const spent = mergedUsage(usageStart, usageDelta)
    return {
      parts: text.length === 0 ? [] : [inlineText(text.join(''), ['model-output'])],
      deltaCount,
      ...(calls.length === 0 ? {} : { toolCalls: calls }),
      ...(spent === undefined ? {} : { usage: spent }),
      ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
      ...(lastTokenAt === undefined ? {} : { lastTokenAt }),
    }
  }

  // `maxRetries: 0` switches the SDK's own silent retries off. `send` owns
  // that decision, and reports each one.
  const stream = client.messages.stream(params, {
    maxRetries: 0,
    ...(sendOptions.signal === undefined ? {} : { signal: sendOptions.signal }),
  })

  try {
    for await (const event of stream) {
      sawStream = true
      // Spend, as it is reported. Neither of these is a delta in the
      // framework's sense — nothing is emitted for them — but a stream that
      // breaks after them is the only place the numbers survive.
      if (event.type === 'message_start') {
        usageStart = event.message.usage
        continue
      }
      if (event.type === 'message_delta') {
        usageDelta = event.usage
        continue
      }
      // The block header is where the call's id and name arrive. Every
      // `input_json_delta` after it carries only an index, so without this
      // there is nothing to attribute the arguments to.
      if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
        const { id, name } = event.content_block
        building.set(event.index, { id: toToolCallId(id), name, json: [] })
        continue
      }
      if (event.type !== 'content_block_delta') continue
      const { delta } = event
      const call = building.get(event.index)
      const arrived =
        delta.type === 'text_delta'
          ? { kind: 'output' as const, text: delta.text }
          : delta.type === 'thinking_delta'
            ? { kind: 'reasoning' as const, text: delta.thinking }
            : delta.type === 'input_json_delta' && call !== undefined
              ? {
                  kind: 'tool-arguments' as const,
                  text: delta.partial_json,
                  toolCallId: call.id,
                }
              : undefined
      if (arrived === undefined) continue

      // Stamped before the sink sees it, so a slow consumer cannot skew it.
      const at = now()
      firstTokenAt ??= at
      lastTokenAt = at
      deltaCount += 1
      if (arrived.kind === 'output') text.push(arrived.text)
      if (arrived.kind === 'tool-arguments') call?.json.push(arrived.text)
      sendOptions.onDelta?.(arrived)
    }

    const message = await stream.finalMessage()
    const found = message.content.map(reasoning).find((block) => block !== undefined)
    // The finished message, not what the stream accumulated. The two agree,
    // and the one the provider signed off on is the one to trust.
    const streamed = new Map<string, string>(
      [...building.values()].map((call) => [call.id, call.json.join('')]),
    )
    const calls = toolCalls(message.content, streamed)
    return {
      ok: true,
      response: {
        parts: textParts(message.content),
        ...(found === undefined ? {} : { reasoning: found }),
        ...(calls.length === 0 ? {} : { toolCalls: calls }),
        stopReason: stopReason(message.stop_reason),
        usage: usage(message.usage),
        deltaCount,
        ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
        ...(lastTokenAt === undefined ? {} : { lastTokenAt }),
      },
    }
  } catch (error) {
    return { ok: false, error, partial: partial(), sawStream }
  }
}

/** Stable and machine-readable. The provider's own type where it gave us one. */
function codeOf(error: unknown): string {
  // Most specific first. The abort and connection classes descend from
  // `APIError` with no status, and the generic arm would call them
  // `http-undefined`.
  if (error instanceof APIUserAbortError) return 'cancelled'
  if (error instanceof APIConnectionTimeoutError) return 'timeout'
  if (error instanceof APIConnectionError) return 'connection-error'
  if (error instanceof APIError) return error.type ?? `http-${String(error.status)}`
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
 * out before an answer are the retriable ones. A bad request is not, and
 * neither is a cancellation, which succeeded at what it was asked to do.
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

/** The schedule the SDK used: half a second doubling to eight, minus up to 25% jitter. */
function backoffMs(retriesDone: number, random: () => number): number {
  return Math.min(500 * 2 ** retriesDone, 8_000) * (1 - random() * 0.25)
}

/** Waits, and stops early when the caller aborts. The caller checks the signal after. */
async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, signal === undefined ? undefined : { signal })
  } catch {
    // An abort ends the wait early, and the caller reads the signal to see why.
  }
}
