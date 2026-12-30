/**
 * OpenAI and the hosts that copy its API. Each provider is a renderer that
 * builds a request and an adapter that sends one.
 *
 * - `openaiProvider()` speaks the Responses API. Use it for OpenAI's own models.
 * - `chatCompletionsProvider()` speaks Chat Completions. Use it for every other
 *   host: Ollama, LM Studio, vLLM, Groq, OpenRouter, DeepSeek and the like.
 *
 * The renderers are exports of their own on purpose. Rebuilding a historical
 * request to check its `renderedHash` needs the renderer and nothing else: no
 * API key, no network, no client.
 *
 * @packageDocumentation
 */

export { DEFAULT_MODEL, openaiRenderer, takesCacheMarks } from './render.js'

// `ResponsesClient` rides along because `OpenAIAdapterOptions.client` asks for
// one, and a caller bringing a proxied client or a test double has to be able
// to name the shape it must satisfy. `ChatCompletionsClient` is there for the
// same reason.
export { openaiAdapter, type OpenAIAdapterOptions, type ResponsesClient } from './adapter.js'
export {
  chatCompletionsRenderer,
  type ChatCompletionsRendererOptions,
  type ReplyFormat,
} from './chat-render.js'
export {
  chatCompletionsAdapter,
  type ChatCompletionsAdapterOptions,
  type ChatCompletionsClient,
} from './chat-adapter.js'
export {
  chatCompletionsProvider,
  openaiProvider,
  type ChatCompletionsProviderOptions,
} from './provider.js'
export {
  readChatCompletionsRequest,
  readChatCompletionsResponse,
  readResponsesRequest,
  readResponsesResponse,
} from './read.js'
