/**
 * Three requests that between them cover what a provider must handle: an
 * answer in text, a forced tool call, and an answer that reads a tool's result.
 * A provider author records each one against their API to make fixtures.
 */

import { nodeId, toolCallId } from '@rharvey/whorl/events'
import type { OfferedTool, RenderInput } from '@rharvey/whorl/run'

/**
 * A request to record, with the name its fixture goes by.
 *
 * @stable
 */
export interface FixtureInput {
  readonly name: string
  readonly input: RenderInput
}

const WEATHER: OfferedTool = {
  name: 'get_weather',
  description: 'The weather forecast for a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string', description: 'The city name.' } },
    required: ['city'],
    additionalProperties: false,
  },
}

const SYSTEM = {
  role: 'system',
  parts: [{ kind: 'text', text: 'You help people plan a day outdoors. Keep answers short.' }],
} as const

const QUESTION = {
  role: 'user',
  nodeId: nodeId('n1'),
  parts: [{ kind: 'text', text: 'Is tomorrow good for a picnic in Oslo?' }],
} as const

/**
 * The standard requests for a model: `text`, `tool-call` and `tool-result`.
 *
 * @stable
 */
export function providerFixtureInputs(model: string): readonly FixtureInput[] {
  const call = toolCallId('call_weather_1')
  return [
    {
      name: 'text',
      input: {
        model,
        blocks: [
          SYSTEM,
          {
            role: 'user',
            nodeId: nodeId('n1'),
            parts: [
              { kind: 'text', text: 'Give me three ideas for a picnic lunch, in one paragraph.' },
            ],
          },
        ],
        modelSettings: { maxOutputTokens: 2000 },
        tools: [],
      },
    },
    {
      name: 'tool-call',
      input: {
        model,
        blocks: [SYSTEM, QUESTION],
        modelSettings: { maxOutputTokens: 2000 },
        tools: [WEATHER],
        toolChoice: { kind: 'tool', name: 'get_weather' },
      },
    },
    {
      name: 'tool-result',
      input: {
        model,
        blocks: [
          SYSTEM,
          QUESTION,
          {
            role: 'assistant',
            nodeId: nodeId('n2'),
            parts: [
              {
                kind: 'tool-call',
                toolCallId: call,
                name: 'get_weather',
                arguments: '{"city":"Oslo"}',
              },
            ],
          },
          {
            role: 'tool',
            nodeId: nodeId('n3'),
            parts: [
              {
                kind: 'tool-result',
                toolCallId: call,
                content: '{"city":"Oslo","forecast":"sunny","high_c":21,"rain_chance":0.1}',
                isError: false,
              },
            ],
          },
        ],
        modelSettings: { maxOutputTokens: 2000 },
        tools: [WEATHER],
      },
    },
  ]
}
