/**
 * The OpenAI model adapter: bytes out, a response back, deltas along the way.
 *
 * **Timing is measured here and nowhere else.** `firstTokenAt` and
 * `lastTokenAt` are stamped as each delta arrives from the provider, before it
 * reaches the sink, so a slow consumer cannot skew them. It is also why
 * `onDelta` is never awaited.
 *
 * The adapter re-parses the renderer's bytes and adds only `stream: true`, the
 * transport switch every streamed request carries. The renderer stays the one
 * author of the request body that `renderedHash` covers.
 */

import OpenAI from 'openai'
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
import { PROVIDER_ID } from './render.js'
import {
  countOf,
  decodeBody,
  defaultSleep,
  isRecord,
  ResponseFailedError,
  sendWithRetries,
  stringOf,
  type AttemptOutcome,
} from './shared.js'

/** One item of a response's `output` list, as the API sent it. */
type OutputItem = Record<string, unknown>

/**
 * The whole of the SDK this adapter uses.
 *
 * Stated as an interface rather than taking `OpenAI` itself, so the surface we
 * depend on is written down and a test can supply it without a network. A real
 * client satisfies it structurally.
 *
 * @stable
 */
export interface ResponsesClient {
  readonly responses: {
    create(
      params: OpenAI.Responses.ResponseCreateParamsStreaming,
      options?: { readonly signal?: AbortSignal; readonly maxRetries?: number },
    ): PromiseLike<AsyncIterable<OpenAI.Responses.ResponseStreamEvent>>
  }
}

/**
 * Settings for {@link openaiAdapter}.
 *
 * @stable
 */
export interface OpenAIAdapterOptions {
  /** Bring your own, for a base URL, another OpenAI-compatible host, or a test double. */
  readonly client?: ResponsesClient
  /** Falls back to `OPENAI_API_KEY`, the way the SDK does. */
  readonly apiKey?: string
  /** Injectable so tests get deterministic timing. Defaults to `Date.now`. */
  readonly now?: () => number
  /** Attempts after the first. Defaults to 2. */
  readonly maxRetries?: number
  /** Injectable so tests never actually wait. Defaults to an abortable `setTimeout`. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** Jitter source for the backoff, injectable like `now`. Defaults to `Math.random`. */
  readonly random?: () => number
}

/**
 * Usage, normalized, with the provider's own object carried verbatim beside it.
 *
 * OpenAI's `input_tokens` counts every input token, the ones read from the
 * cache and the ones written to it included. Whorl's `inputTokens` is the input
 * the cache did not cover, so both are taken out here. Models before GPT-5.6
 * send no `cache_write_tokens`, and then none are taken out.
 * `reasoning_tokens` is a part of `output_tokens`, as Whorl's
 * `reasoningTokens` is a part of `outputTokens`.
 *
 * @advanced
 */
export function usageOf(raw: unknown): ModelUsage | undefined {
  if (!isRecord(raw)) return undefined
  const input = countOf(raw['input_tokens'])
  const output = countOf(raw['output_tokens'])
  if (input === undefined || output === undefined) return undefined
  const inputDetails = isRecord(raw['input_tokens_details']) ? raw['input_tokens_details'] : {}
  const outputDetails = isRecord(raw['output_tokens_details']) ? raw['output_tokens_details'] : {}
  const cacheRead = countOf(inputDetails['cached_tokens'])
  const cacheWrite = countOf(inputDetails['cache_write_tokens'])
  const reasoning = countOf(outputDetails['reasoning_tokens'])
  return {
    normalized: {
      inputTokens: Math.max(0, input - (cacheRead ?? 0) - (cacheWrite ?? 0)),
      outputTokens: output,
      ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
      ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
    },
    provider: raw,
  }
}

/**
 * Why the response stopped, in Whorl's words.
 *
 * A finished response that asked for a call stopped to have it run, and one
 * whose message holds a `refusal` block declined to answer. An unfinished one
 * names its reason, and anything Whorl has no word for becomes `other`, so a
 * new reason never makes an event unreadable.
 *
 * @internal
 */
export function stopReason(
  response: Record<string, unknown>,
  output: readonly OutputItem[],
): StopReason {
  if (response['status'] === 'incomplete') {
    const details = response['incomplete_details']
    const reason = isRecord(details) ? details['reason'] : undefined
    return reason === 'max_output_tokens' ? 'max-tokens' : 'other'
  }
  if (response['status'] !== 'completed') return 'other'
  if (output.some((item) => item['type'] === 'function_call')) return 'tool-use'
  return output.some(refused) ? 'refusal' : 'end'
}

/** Whether a message item holds a `refusal` block. */
function refused(item: OutputItem): boolean {
  if (item['type'] !== 'message' || !Array.isArray(item['content'])) return false
  return item['content'].some((block: unknown) => isRecord(block) && block['type'] === 'refusal')
}

/** The text of one message item: its `output_text` blocks, and a refusal's words. */
function messageText(item: OutputItem): string {
  const blocks = Array.isArray(item['content']) ? item['content'] : []
  return blocks
    .map((block: unknown) => {
      if (!isRecord(block)) return ''
      if (block['type'] === 'output_text') return stringOf(block['text']) ?? ''
      if (block['type'] === 'refusal') return stringOf(block['refusal']) ?? ''
      return ''
    })
    .join('')
}

/** One part per message, in the order the model wrote them. */
function textParts(output: readonly OutputItem[]): readonly ContentPart[] {
  return output
    .filter((item) => item['type'] === 'message')
    .map((item) => inlineText(messageText(item), ['model-output']))
}

/**
 * The calls the model asked for, off the finished response. `arguments` is the
 * model's JSON text, stored as it came.
 */
function toolCalls(output: readonly OutputItem[]): readonly ToolCall[] {
  return output.flatMap((item) => {
    if (item['type'] !== 'function_call') return []
    const callId = stringOf(item['call_id'])
    const name = stringOf(item['name'])
    if (callId === undefined || name === undefined) return []
    return [
      {
        toolCallId: toToolCallId(callId),
        name,
        arguments: inlineText(stringOf(item['arguments']) ?? '', ['tool-io'], 'application/json'),
      },
    ]
  })
}

/**
 * The response's item list, kept so the renderer can send it back in order.
 *
 * Reasoning items are kept whole, because their `encrypted_content` is the
 * reasoning and the API wants it back as it was sent. Messages and calls keep
 * their ids and fields but lose their text and arguments, which the node
 * already holds as its parts and calls, so the record holds one copy of them.
 *
 * Stored only when the list holds something a plain rebuild would lose: a
 * reasoning item, or a message `phase`.
 */
function reasoningOf(output: readonly OutputItem[]): ProviderReasoning | undefined {
  const items = output.flatMap((item): OutputItem[] => {
    switch (item['type']) {
      case 'reasoning':
        return [item]
      case 'message': {
        const { content: _text, ...rest } = item
        return [rest]
      }
      case 'function_call': {
        const { arguments: _arguments, ...rest } = item
        return [rest]
      }
      default:
        return []
    }
  })
  const worthKeeping = items.some(
    (item) => item['type'] === 'reasoning' || item['phase'] !== undefined,
  )
  if (!worthKeeping) return undefined
  return { provider: PROVIDER_ID, block: inlineText(JSON.stringify({ items }), ['internal']) }
}

/**
 * The renderer's bytes, back as params, with `stream: true` added. The round
 * trip is lossless, so what leaves is what `renderedHash` covers plus the
 * transport switch.
 */
function paramsOf(request: ProviderRequest): OpenAI.Responses.ResponseCreateParamsStreaming {
  // The renderer built these bytes and the renderer is in this package. There
  // is no untrusted input here to validate against.
  return { ...decodeBody(request.body), stream: true }
}

/**
 * The SDK's client behind the narrow interface. A real `OpenAI` does not match
 * {@link ResponsesClient} on its own, because `create` is overloaded and only
 * its streaming form is the one this adapter calls.
 */
function defaultClient(apiKey: string | undefined): ResponsesClient {
  const sdk = new OpenAI(apiKey === undefined ? {} : { apiKey })
  return { responses: { create: (params, options) => sdk.responses.create(params, options) } }
}

/**
 * A model adapter that sends requests to OpenAI's Responses API, streams the
 * answer, and retries errors the API marks as retriable.
 *
 * @stable
 */
export function openaiAdapter(options: OpenAIAdapterOptions = {}): ModelAdapter {
  const client = options.client ?? defaultClient(options.apiKey)
  const now = options.now ?? Date.now
  const budget = options.maxRetries ?? 2
  const sleep = options.sleep ?? defaultSleep
  const random = options.random ?? Math.random

  return {
    providerId: PROVIDER_ID,

    async send(request: ProviderRequest, sendOptions: SendOptions): Promise<ModelResponse> {
      const params = paramsOf(request)
      return sendWithRetries(() => attemptOnce(client, params, sendOptions, now), sendOptions, {
        budget,
        now,
        sleep,
        random,
      })
    },
  }
}

/** One request to the provider, streamed to the end or to wherever it broke. */
async function attemptOnce(
  client: ResponsesClient,
  params: OpenAI.Responses.ResponseCreateParamsStreaming,
  sendOptions: SendOptions,
  now: () => number,
): Promise<AttemptOutcome> {
  const text: string[] = []
  /** Tool calls under construction, by the stream's own item id. */
  const building = new Map<string, { id: ToolCallId; name: string; json: string[] }>()
  let deltaCount = 0
  let firstTokenAt: number | undefined
  let lastTokenAt: number | undefined
  /** Whether the provider yielded anything at all. */
  let sawStream = false

  /**
   * What we can honestly say arrived, at any moment. OpenAI reports usage only
   * on the response's last event, so a stream that broke before it has none.
   */
  const partial = (): PartialResponse => {
    const calls = [...building.values()].map((call) => ({
      toolCallId: call.id,
      name: call.name,
      arguments: inlineText(call.json.join(''), ['tool-io'], 'application/json'),
    }))
    return {
      parts: text.length === 0 ? [] : [inlineText(text.join(''), ['model-output'])],
      deltaCount,
      ...(calls.length === 0 ? {} : { toolCalls: calls }),
      ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
      ...(lastTokenAt === undefined ? {} : { lastTokenAt }),
    }
  }

  try {
    // `maxRetries: 0` switches the SDK's own silent retries off. `send` owns
    // that decision, and reports each one.
    const stream = await client.responses.create(params, {
      maxRetries: 0,
      ...(sendOptions.signal === undefined ? {} : { signal: sendOptions.signal }),
    })

    let finished: Record<string, unknown> | undefined
    for await (const event of stream) {
      sawStream = true
      // A call's id and name arrive with its item. Each arguments delta after
      // it names only the item, so without this there is nothing to attribute
      // the arguments to.
      if (event.type === 'response.output_item.added') {
        const { item } = event
        if (item.type === 'function_call' && item.id !== undefined) {
          building.set(item.id, { id: toToolCallId(item.call_id), name: item.name, json: [] })
        }
        continue
      }
      if (
        event.type === 'response.completed' ||
        event.type === 'response.incomplete' ||
        event.type === 'response.failed'
      ) {
        const { response } = event
        if (isRecord(response)) finished = response
        continue
      }
      if (event.type === 'error') {
        throw new ResponseFailedError(event.code ?? 'stream-error', event.message)
      }

      const arrived = deltaOf(event, building)
      if (arrived === undefined) continue
      const call = arrived.kind === 'tool-arguments' ? building.get(arrived.itemId) : undefined

      // Stamped before the sink sees it, so a slow consumer cannot skew it.
      const at = now()
      firstTokenAt ??= at
      lastTokenAt = at
      deltaCount += 1
      if (arrived.kind === 'output') text.push(arrived.text)
      call?.json.push(arrived.text)
      sendOptions.onDelta?.(
        arrived.kind === 'tool-arguments'
          ? { kind: 'tool-arguments', text: arrived.text, toolCallId: arrived.toolCallId }
          : { kind: arrived.kind, text: arrived.text },
      )
    }

    if (finished === undefined) {
      throw new ResponseFailedError('stream-broken', 'the stream ended before the response did')
    }
    if (finished['status'] === 'failed') {
      const failure = isRecord(finished['error']) ? finished['error'] : {}
      throw new ResponseFailedError(
        stringOf(failure['code']) ?? 'response-failed',
        stringOf(failure['message']) ?? 'the response failed',
      )
    }
    const output = Array.isArray(finished['output']) ? finished['output'].filter(isRecord) : []
    const spent = usageOf(finished['usage'])
    if (spent === undefined) {
      throw new ResponseFailedError('no-usage', 'the response finished without reporting usage')
    }
    // The finished response, not what the stream accumulated. The two agree,
    // and the one the provider signed off on is the one to trust.
    const reasoning = reasoningOf(output)
    const calls = toolCalls(output)
    return {
      ok: true,
      response: {
        parts: textParts(output),
        ...(reasoning === undefined ? {} : { reasoning }),
        ...(calls.length === 0 ? {} : { toolCalls: calls }),
        stopReason: stopReason(finished, output),
        usage: spent,
        deltaCount,
        ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
        ...(lastTokenAt === undefined ? {} : { lastTokenAt }),
      },
    }
  } catch (error) {
    return { ok: false, error, partial: partial(), sawStream }
  }
}

/** A delta as it arrived, with the stream item a call's arguments belong to. */
type Arrived =
  | { readonly kind: 'output' | 'reasoning'; readonly text: string }
  | {
      readonly kind: 'tool-arguments'
      readonly text: string
      readonly toolCallId: ToolCallId
      readonly itemId: string
    }

/**
 * The piece of output an event carries, or `undefined` for one that carries
 * none. Reasoning text arrives only as a summary, and only when the request
 * asked for one.
 */
function deltaOf(
  event: OpenAI.Responses.ResponseStreamEvent,
  building: ReadonlyMap<string, { readonly id: ToolCallId }>,
): Arrived | undefined {
  switch (event.type) {
    case 'response.output_text.delta':
      return { kind: 'output', text: event.delta }
    case 'response.reasoning_summary_text.delta':
    case 'response.reasoning_text.delta':
      return { kind: 'reasoning', text: event.delta }
    case 'response.function_call_arguments.delta': {
      const call = building.get(event.item_id)
      return call === undefined
        ? undefined
        : { kind: 'tool-arguments', text: event.delta, toolCallId: call.id, itemId: event.item_id }
    }
    default:
      return undefined
  }
}
