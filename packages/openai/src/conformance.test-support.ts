/**
 * The two OpenAI providers, built over the provider kit's harness, for the
 * conformance tests and for recording their fixtures.
 */

import OpenAI from 'openai'
import type { ProviderHarness } from '@rharvey/whorl-testing/providers'
import type { ModelProvider } from '@rharvey/whorl/run'
import { openaiAdapter } from './adapter.js'
import { chatCompletionsAdapter } from './chat-adapter.js'
import { chatCompletionsRenderer } from './chat-render.js'
import { openaiRenderer } from './render.js'

/** Where the recorded exchanges live, one folder per renderer. */
export const RESPONSES_FIXTURES = new URL('../fixtures/responses/', import.meta.url)
export const CHAT_FIXTURES = new URL('../fixtures/chat-completions/', import.meta.url)

/** The model the Chat Completions fixtures were recorded with. */
export const CHAT_MODEL = 'gpt-4.1-mini'

/** Real connection settings, for recording. The conformance run needs none. */
export interface Connection {
  readonly apiKey?: string
  readonly baseURL?: string
}

function sdk(harness: ProviderHarness, connection: Connection): OpenAI {
  return new OpenAI({
    apiKey: connection.apiKey ?? 'sk-conformance',
    organization: null,
    project: null,
    fetch: harness.fetch,
    ...(connection.baseURL === undefined ? {} : { baseURL: connection.baseURL }),
  })
}

export function responsesProvider(
  harness: ProviderHarness,
  connection: Connection = {},
): ModelProvider {
  const client = sdk(harness, connection)
  return {
    renderer: openaiRenderer,
    adapter: openaiAdapter({
      client: {
        responses: { create: (params, options) => client.responses.create(params, options) },
      },
      now: harness.now,
      sleep: harness.sleep,
      random: harness.random,
    }),
  }
}

export function chatProvider(harness: ProviderHarness, connection: Connection = {}): ModelProvider {
  const client = sdk(harness, connection)
  return {
    renderer: chatCompletionsRenderer({ providerId: 'chat-host' }),
    adapter: chatCompletionsAdapter({
      providerId: 'chat-host',
      client: {
        chat: {
          completions: {
            create: (params, options) => client.chat.completions.create(params, options),
          },
        },
      },
      now: harness.now,
      sleep: harness.sleep,
      random: harness.random,
    }),
  }
}
