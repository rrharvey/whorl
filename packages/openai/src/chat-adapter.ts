/**
 * The Chat Completions model adapter: bytes out, a response back, deltas along
 * the way, for any host that copies OpenAI's older API.
 *
 * **Timing is measured here and nowhere else.** `firstTokenAt` and
 * `lastTokenAt` are stamped as each delta arrives, before it reaches the sink,
 * so a slow consumer cannot skew them.
 *
 * The adapter re-parses the renderer's bytes and adds only the two transport
 * switches every streamed request carries: `stream: true`, and
 * `stream_options.include_usage`, without which no host reports usage on a
 * stream.
 */

import OpenAI from 'openai'
import type { ProviderReasoning, ToolCall } from '@rharvey/whorl/conversation'
import { toolCallId as toToolCallId } from '@rharvey/whorl/events'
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
import type { ReasoningField, StoredChatReasoning } from './chat-render.js'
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

/**
 * The whole of the SDK this adapter uses. A real `OpenAI` client satisfies it
 * structurally, and a test can supply it without a network.
 *
 * @stable
 */
export interface ChatCompletionsClient {
  readonly chat: {
    readonly completions: {
      create(
        params: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
        options?: { readonly signal?: AbortSignal; readonly maxRetries?: number },
      ): PromiseLike<AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>>
    }
  }
}

/**
 * Settings for {@link chatCompletionsAdapter}.
 *
 * @stable
 */
export interface ChatCompletionsAdapterOptions {
  /**
   * The name this host goes by in Whorl's records, such as `ollama` or
   * `groq`. It must match the renderer's.
   */
  readonly providerId: string
  /** Where the host serves the API, such as `http://localhost:11434/v1`. */
  readonly baseURL?: string
  /**
   * The host's key. Never read from the environment, so an OpenAI key is
   * never sent to another host. Left out, the request carries no
   * `Authorization` header, which suits a local server.
   */
  readonly apiKey?: string
  /** Bring your own client, for a proxy or a test double. `baseURL` and `apiKey` are then unused. */
  readonly client?: ChatCompletionsClient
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
 * Usage, normalized, with the host's own object carried verbatim beside it.
 *
 * `prompt_tokens` counts every input token, cached ones included. Whorl's
 * `inputTokens` is the input the cache did not cover, so cached tokens are
 * taken out. Hosts report them in one of two places:
 * `prompt_tokens_details.cached_tokens`, or DeepSeek's
 * `prompt_cache_hit_tokens`. OpenRouter also reports
 * `prompt_tokens_details.cache_write_tokens`, which is taken out too.
 *
 * @advanced
 */
export function chatUsageOf(raw: unknown): ModelUsage | undefined {
  if (!isRecord(raw)) return undefined
  const input = countOf(raw['prompt_tokens'])
  const output = countOf(raw['completion_tokens'])
  if (input === undefined || output === undefined) return undefined
  const inputDetails = isRecord(raw['prompt_tokens_details']) ? raw['prompt_tokens_details'] : {}
  const outputDetails = isRecord(raw['completion_tokens_details'])
    ? raw['completion_tokens_details']
    : {}
  const cacheRead =
    countOf(inputDetails['cached_tokens']) ?? countOf(raw['prompt_cache_hit_tokens'])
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
 * Why the response stopped, in Whorl's words. A message that came back with a
 * `refusal` declined to answer, whatever its finish reason says. A reason
 * Whorl has no word for becomes `other`, so a new one never makes an event
 * unreadable.
 *
 * @internal
 */
export function stopReason(
  finish: string | undefined,
  sawCalls: boolean,
  refused: boolean,
): StopReason {
  if (refused) return 'refusal'
  switch (finish) {
    case 'stop':
      // Some hosts end a tool-calling response with `stop`. The calls decide.
      return sawCalls ? 'tool-use' : 'end'
    case 'tool_calls':
    case 'function_call':
      return 'tool-use'
    case 'length':
      return 'max-tokens'
    default:
      return 'other'
  }
}

/**
 * The renderer's bytes, back as params, with the two transport switches
 * added. The renderer is in this package, so there is no untrusted input here
 * to validate against.
 */
function paramsOf(
  request: ProviderRequest,
): OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming {
  type Params = OpenAI.Chat.Completions.ChatCompletionCreateParams
  // The renderer in this package wrote these bytes, with `model` and `messages`
  // always set, so the decoded object has the shape the SDK asks for.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const decoded = decodeBody(request.body) as unknown as Params
  return { ...decoded, stream: true, stream_options: { include_usage: true } }
}

/**
 * The SDK's client behind the narrow interface.
 *
 * Nothing is read from the environment. The SDK would otherwise pick up
 * `OPENAI_API_KEY`, `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID` and send them to
 * whatever host `baseURL` names. With no key, the `Authorization` header is
 * left off entirely.
 */
function defaultClient(options: ChatCompletionsAdapterOptions): ChatCompletionsClient {
  const sdk = new OpenAI({
    apiKey: options.apiKey ?? 'unused',
    organization: null,
    project: null,
    ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
    ...(options.apiKey === undefined ? { defaultHeaders: { Authorization: null } } : {}),
  })
  return {
    chat: {
      completions: { create: (params, opts) => sdk.chat.completions.create(params, opts) },
    },
  }
}

/**
 * A model adapter that sends requests to a Chat Completions host, streams the
 * answer, and retries errors worth another try.
 *
 * @stable
 */
export function chatCompletionsAdapter(options: ChatCompletionsAdapterOptions): ModelAdapter {
  const { providerId } = options
  if (providerId === '') throw new TypeError('a Chat Completions host needs a providerId')
  const client = options.client ?? defaultClient(options)
  const now = options.now ?? Date.now
  const settings = {
    budget: options.maxRetries ?? 2,
    now,
    sleep: options.sleep ?? defaultSleep,
    random: options.random ?? Math.random,
  }

  return {
    providerId,

    async send(request: ProviderRequest, sendOptions: SendOptions): Promise<ModelResponse> {
      const params = paramsOf(request)
      return sendWithRetries(
        () => attemptOnce(client, params, sendOptions, now, providerId),
        sendOptions,
        settings,
      )
    },
  }
}

/** A tool call under construction, by its index in the stream. */
interface Building {
  id: string | undefined
  name: string
  readonly json: string[]
}

/**
 * The reasoning text a delta carries, and the field it came in. A host sends
 * one name or the other, never both with text.
 */
function reasoningDelta(
  delta: Record<string, unknown>,
): { readonly field: ReasoningField; readonly text: string } | undefined {
  const reasoning = stringOf(delta['reasoning'])
  if (reasoning !== undefined && reasoning !== '') return { field: 'reasoning', text: reasoning }
  const content = stringOf(delta['reasoning_content'])
  if (content !== undefined && content !== '') return { field: 'reasoning_content', text: content }
  return undefined
}

/** One request to the host, streamed to the end or to wherever it broke. */
async function attemptOnce(
  client: ChatCompletionsClient,
  params: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
  sendOptions: SendOptions,
  now: () => number,
  providerId: string,
): Promise<AttemptOutcome> {
  const text: string[] = []
  const thought: string[] = []
  let thoughtField: ReasoningField | undefined
  const building = new Map<number, Building>()
  let finish: string | undefined
  let refused = false
  let usage: unknown
  let deltaCount = 0
  let firstTokenAt: number | undefined
  let lastTokenAt: number | undefined
  let sawStream = false

  const calls = (): ToolCall[] =>
    [...building.entries()]
      .toSorted(([a], [b]) => a - b)
      .flatMap(([, call]) =>
        call.id === undefined
          ? []
          : [
              {
                toolCallId: toToolCallId(call.id),
                name: call.name,
                arguments: inlineText(call.json.join(''), ['tool-io'], 'application/json'),
              },
            ],
      )

  const stamp = (): void => {
    const at = now()
    firstTokenAt ??= at
    lastTokenAt = at
    deltaCount += 1
  }

  /** What we can honestly say arrived, at any moment. */
  const partial = (): PartialResponse => {
    const asked = calls()
    return {
      parts: text.length === 0 ? [] : [inlineText(text.join(''), ['model-output'])],
      deltaCount,
      ...(asked.length === 0 ? {} : { toolCalls: asked }),
      ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
      ...(lastTokenAt === undefined ? {} : { lastTokenAt }),
    }
  }

  try {
    // `maxRetries: 0` switches the SDK's own silent retries off.
    const stream = await client.chat.completions.create(params, {
      maxRetries: 0,
      ...(sendOptions.signal === undefined ? {} : { signal: sendOptions.signal }),
    })

    for await (const chunk of stream) {
      sawStream = true
      const raw: unknown = chunk
      if (!isRecord(raw)) continue
      if (isRecord(raw['error'])) {
        const failure = raw['error']
        throw new ResponseFailedError(
          stringOf(failure['code']) ?? 'stream-error',
          stringOf(failure['message']) ?? 'the host reported an error mid-stream',
        )
      }
      // Usage arrives on its own chunk at the end, with an empty `choices`.
      if (raw['usage'] !== undefined && raw['usage'] !== null) usage = raw['usage']
      const choice = Array.isArray(raw['choices']) ? raw['choices'][0] : undefined
      if (!isRecord(choice)) continue
      finish = stringOf(choice['finish_reason']) ?? finish
      const delta = isRecord(choice['delta']) ? choice['delta'] : {}

      const thinking = reasoningDelta(delta)
      if (thinking !== undefined) {
        stamp()
        thoughtField ??= thinking.field
        thought.push(thinking.text)
        sendOptions.onDelta?.({ kind: 'reasoning', text: thinking.text })
      }

      const content = stringOf(delta['content'])
      if (content !== undefined && content !== '') {
        stamp()
        text.push(content)
        sendOptions.onDelta?.({ kind: 'output', text: content })
      }

      // A refusal's words are the reply the user reads, so they stream and
      // land as text, and the stop reason says the model declined.
      const refusal = stringOf(delta['refusal'])
      if (refusal !== undefined && refusal !== '') {
        stamp()
        refused = true
        text.push(refusal)
        sendOptions.onDelta?.({ kind: 'output', text: refusal })
      }

      const toolDeltas = Array.isArray(delta['tool_calls']) ? delta['tool_calls'] : []
      for (const [position, toolDelta] of toolDeltas.entries()) {
        if (!isRecord(toolDelta)) continue
        // A call's id and name come on its first piece. Later pieces name
        // only its index. A host that sends no index sends each call whole.
        const index = countOf(toolDelta['index']) ?? building.size + position
        const fn = isRecord(toolDelta['function']) ? toolDelta['function'] : {}
        let call = building.get(index)
        if (call === undefined) {
          call = { id: undefined, name: '', json: [] }
          building.set(index, call)
        }
        call.id ??= stringOf(toolDelta['id'])
        call.name ||= stringOf(fn['name']) ?? ''
        const piece = stringOf(fn['arguments'])
        if (piece === undefined || piece === '') continue
        call.json.push(piece)
        stamp()
        if (call.id !== undefined) {
          sendOptions.onDelta?.({
            kind: 'tool-arguments',
            text: piece,
            toolCallId: toToolCallId(call.id),
          })
        }
      }
    }

    if (finish === undefined) {
      throw new ResponseFailedError('stream-broken', 'the stream ended before the response did')
    }
    const spent = chatUsageOf(usage)
    if (spent === undefined) {
      throw new ResponseFailedError(
        'no-usage',
        'the response finished without reporting usage, though the request asked for it',
      )
    }
    const asked = calls()
    const reasoning = reasoningOf(thoughtField, thought, providerId)
    return {
      ok: true,
      response: {
        parts: text.length === 0 ? [] : [inlineText(text.join(''), ['model-output'])],
        ...(reasoning === undefined ? {} : { reasoning }),
        ...(asked.length === 0 ? {} : { toolCalls: asked }),
        stopReason: stopReason(finish, asked.length > 0, refused),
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

/** The reasoning text, stored with the field it came in so the renderer can send it back. */
function reasoningOf(
  field: ReasoningField | undefined,
  thought: readonly string[],
  providerId: string,
): ProviderReasoning | undefined {
  if (field === undefined || thought.length === 0) return undefined
  const stored: StoredChatReasoning = { field, text: thought.join('') }
  return { provider: providerId, block: inlineText(JSON.stringify(stored), ['internal']) }
}
