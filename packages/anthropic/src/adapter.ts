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

import Anthropic, { APIError } from '@anthropic-ai/sdk'
import type { ProviderReasoning, ToolCall } from '@rharvey/whorl-conversation'
import {
  toolCallId as toToolCallId,
  type ContentPart,
  type ToolCallId,
} from '@rharvey/whorl-events'
import {
  inlineText,
  ModelStreamError,
  type ModelAdapter,
  type ModelResponse,
  type ModelUsage,
  type PartialResponse,
  type ProviderRequest,
  type SendOptions,
  type StopReason,
} from '@rharvey/whorl-run'
import { PROVIDER_ID } from './render.js'

/**
 * The provider's stop reasons, mapped onto ours.
 *
 * Everything we have no word for becomes `other` rather than being invented a
 * name here — a new provider reason must never make an event unreadable, and
 * the raw value survives in `usage.provider` for anyone who needs it.
 */
function stopReason(reason: string | null): StopReason {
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
function toolCalls(content: readonly Anthropic.ContentBlock[]): readonly ToolCall[] {
  return content
    .filter((block) => block.type === 'tool_use')
    .map((block) => ({
      toolCallId: toToolCallId(block.id),
      name: block.name,
      arguments: inlineText(JSON.stringify(block.input), ['tool-io'], 'application/json'),
    }))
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
 */
export interface MessagesClient {
  readonly messages: {
    stream(
      params: Anthropic.MessageStreamParams,
      options?: { readonly signal?: AbortSignal },
    ): MessageStreamLike
  }
}

export interface AnthropicAdapterOptions {
  /** Bring your own, for retries, a base URL, or a test double. */
  readonly client?: MessagesClient
  /** Falls back to `ANTHROPIC_API_KEY`, the way the SDK does. */
  readonly apiKey?: string
  /** Injectable so tests get deterministic timing. Defaults to `Date.now`. */
  readonly now?: () => number
}

export function anthropicAdapter(options: AnthropicAdapterOptions = {}): ModelAdapter {
  const client =
    options.client ?? new Anthropic(options.apiKey === undefined ? {} : { apiKey: options.apiKey })
  const now = options.now ?? Date.now

  return {
    providerId: PROVIDER_ID,

    async send(request: ProviderRequest, sendOptions: SendOptions): Promise<ModelResponse> {
      const text: string[] = []
      /** Tool calls under construction, by the stream's own block index. */
      const building = new Map<number, { id: ToolCallId; name: string; json: string[] }>()
      let deltaCount = 0
      let firstTokenAt: number | undefined
      let lastTokenAt: number | undefined
      /** What the provider has said about spend so far. See `mergedUsage`. */
      let usageStart: Anthropic.Usage | undefined
      let usageDelta: Anthropic.MessageDeltaUsage | undefined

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

      const stream = client.messages.stream(
        paramsOf(request),
        sendOptions.signal === undefined ? undefined : { signal: sendOptions.signal },
      )

      try {
        for await (const event of stream) {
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
        const calls = toolCalls(message.content)
        return {
          parts: textParts(message.content),
          ...(found === undefined ? {} : { reasoning: found }),
          ...(calls.length === 0 ? {} : { toolCalls: calls }),
          stopReason: stopReason(message.stop_reason),
          usage: usage(message.usage),
          deltaCount,
          ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
          ...(lastTokenAt === undefined ? {} : { lastTokenAt }),
        }
      } catch (error) {
        throw new ModelStreamError(codeOf(error), messageOf(error), partial(), {
          retriable: isRetriable(error),
          cause: error,
        })
      }
    },
  }
}

/** Stable and machine-readable. The provider's own type where it gave us one. */
function codeOf(error: unknown): string {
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
 * Rate limits, overloads, and server errors are the retriable ones; a bad
 * request is not, and neither is a cancellation, which succeeded at what it
 * was asked to do.
 */
function isRetriable(error: unknown): boolean {
  if (!(error instanceof APIError)) return false
  const { status } = error
  return (
    status === 408 || status === 409 || status === 429 || (status !== undefined && status >= 500)
  )
}
