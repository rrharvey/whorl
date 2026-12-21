import type { ModelProvider } from '@rharvey/whorl/run'
import { openaiAdapter, type OpenAIAdapterOptions } from './adapter.js'
import { chatCompletionsAdapter, type ChatCompletionsAdapterOptions } from './chat-adapter.js'
import { chatCompletionsRenderer } from './chat-render.js'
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
 * Any host that speaks the Chat Completions format, such as Ollama, LM Studio,
 * vLLM, Groq, OpenRouter or DeepSeek, as one value: the renderer and an
 * adapter for the host at `options.baseURL`, both under `options.providerId`.
 *
 * @stable
 */
export function chatCompletionsProvider(options: ChatCompletionsAdapterOptions): ModelProvider {
  return {
    renderer: chatCompletionsRenderer({ providerId: options.providerId }),
    adapter: chatCompletionsAdapter(options),
  }
}
