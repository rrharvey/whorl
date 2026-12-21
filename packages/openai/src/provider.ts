import type { ModelProvider } from '@rharvey/whorl/run'
import { openaiAdapter, type OpenAIAdapterOptions } from './adapter.js'
import { openaiRenderer } from './render.js'

/**
 * OpenAI as one value: the Responses API renderer and an adapter built from
 * `options`. The adapter reads `OPENAI_API_KEY` when `options.apiKey` is left
 * out.
 *
 * @stable
 */
export function openaiProvider(options: OpenAIAdapterOptions = {}): ModelProvider {
  return { renderer: openaiRenderer, adapter: openaiAdapter(options) }
}
