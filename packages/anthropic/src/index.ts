/**
 * Anthropic: the renderer that builds a Messages API request, and the adapter
 * that sends one.
 *
 * They are two exports rather than one object on purpose. Rebuilding a
 * historical request to check its `renderedHash` needs the renderer and
 * nothing else — no API key, no network, no client.
 *
 * @packageDocumentation
 */

export { anthropicRenderer, DEFAULT_MODEL } from './render.js'

// `MessagesClient` rides along because `AnthropicAdapterOptions.client` asks
// for one, and a caller bringing a proxied client or a test double has to be
// able to name the shape it must satisfy. Retries are the adapter's own job,
// so it can report each one.
export { anthropicAdapter, type AnthropicAdapterOptions, type MessagesClient } from './adapter.js'
export { anthropicProvider } from './provider.js'
export { readMessagesRequest, readMessagesResponse } from './read.js'
