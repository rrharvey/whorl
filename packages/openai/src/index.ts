/**
 * OpenAI: the renderer that builds a Responses API request, and the adapter
 * that sends one.
 *
 * They are two exports on purpose. Rebuilding a historical request to check
 * its `renderedHash` needs the renderer and nothing else: no API key, no
 * network, no client.
 *
 * @packageDocumentation
 */

export {
  DEFAULT_MODEL,
  openaiRenderer,
  PROVIDER_ID,
  RENDERER_VERSION,
  takesCacheMarks,
} from './render.js'

// `ResponsesClient` rides along because `OpenAIAdapterOptions.client` asks for
// one, and a caller bringing a proxied client or a test double has to be able
// to name the shape it must satisfy.
export {
  openaiAdapter,
  ResponseFailedError,
  usageOf,
  type OpenAIAdapterOptions,
  type ResponsesClient,
} from './adapter.js'
export { openaiProvider } from './provider.js'
