import type { ModelProvider } from '@rharvey/whorl/run'
import { openaiAdapter, type OpenAIAdapterOptions } from './adapter.js'
import { chatCompletionsAdapter, type ChatCompletionsAdapterOptions } from './chat-adapter.js'
import { chatCompletionsRenderer, type ReplyFormat } from './chat-render.js'
import { openaiRenderer } from './render.js'

/**
 * OpenAI as one value: the Responses API renderer and an adapter built from
 * `options`. The adapter reads `OPENAI_API_KEY` when `options.apiKey` is left
 * out. Use it for OpenAI's own models.
 *
 * @stable
 */
export function openaiProvider(options: OpenAIAdapterOptions = {}): ModelProvider {
  return { renderer: openaiRenderer, adapter: openaiAdapter(options) }
}

/**
 * Settings for {@link chatCompletionsProvider}: the adapter's, plus how a
 * step's reply schema goes out.
 *
 * @stable
 */
export interface ChatCompletionsProviderOptions extends ChatCompletionsAdapterOptions {
  /**
   * `json-schema`, the default, holds the model to a step's reply schema.
   * `json-object` holds it only to JSON, for hosts such as DeepSeek that offer
   * nothing else. The host's prompt then has to describe the shape.
   */
  readonly replyFormat?: ReplyFormat
}

/**
 * Any host that speaks the Chat Completions format, such as Ollama, LM Studio,
 * vLLM, Groq, OpenRouter or DeepSeek, as one value: the renderer and an
 * adapter for the host at `options.baseURL`, both under `options.providerId`.
 *
 * @stable
 */
export function chatCompletionsProvider(options: ChatCompletionsProviderOptions): ModelProvider {
  const { replyFormat, ...adapterOptions } = options
  return {
    renderer: chatCompletionsRenderer({
      providerId: options.providerId,
      ...(replyFormat === undefined ? {} : { replyFormat }),
    }),
    adapter: chatCompletionsAdapter(adapterOptions),
  }
}
