/**
 * Anthropic: the renderer that builds a Messages API request, and the adapter
 * that sends one.
 *
 * They are two exports rather than one object on purpose. Rebuilding a
 * historical request to check its `renderedHash` needs the renderer and
 * nothing else — no API key, no network, no client.
 */

export { anthropicRenderer, DEFAULT_MODEL, PROVIDER_ID, RENDERER_VERSION } from './render.js'

export { anthropicAdapter, type AnthropicAdapterOptions } from './adapter.js'
