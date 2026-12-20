import type { ModelProvider } from '@rrharvey/whorl/run'
import { anthropicAdapter, type AnthropicAdapterOptions } from './adapter.js'
import { anthropicRenderer } from './render.js'

/**
 * Anthropic as one value: the Messages API renderer and an adapter built from
 * `options`. The adapter reads `ANTHROPIC_API_KEY` when `options.apiKey` is
 * left out.
 *
 * @stable
 */
export function anthropicProvider(options: AnthropicAdapterOptions = {}): ModelProvider {
  return { renderer: anthropicRenderer, adapter: anthropicAdapter(options) }
}
