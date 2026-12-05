/**
 * A model that answers from a script, so the example runs with no API key.
 *
 * The renderer writes each request as plain JSON. The model reads it back. When
 * the newest block is the user's question, it asks the weather tool about the
 * place named in it. When the newest block is the tool's answer, it repeats
 * that answer as its reply. Every turn therefore takes two steps and makes one
 * tool call, which is all the example needs to show.
 */

import { toolCallId } from '@rrharvey/whorl-events'
import {
  inlineText,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
} from '@rrharvey/whorl-run'

export const PROVIDER_ID = 'scripted'
export const MODEL = 'scripted-1'

interface RenderedBlock {
  readonly role: string
  readonly text: string
}

export const renderer: Renderer = {
  providerId: PROVIDER_ID,
  version: 'scripted/json@1',
  render(input: RenderInput): ProviderRequest {
    const blocks: RenderedBlock[] = input.blocks.map((block) => ({
      role: block.role,
      text: block.parts
        .map((part) => (part.kind === 'text' || part.kind === 'data' ? part.text : ''))
        .join(''),
    }))
    return {
      providerId: PROVIDER_ID,
      model: input.model,
      rendererVersion: this.version,
      body: new TextEncoder().encode(JSON.stringify({ model: input.model, blocks })),
      sampling: input.sampling,
    }
  },
}

function readBlocks(request: ProviderRequest): readonly RenderedBlock[] {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(request.body))
  if (typeof parsed !== 'object' || parsed === null || !('blocks' in parsed)) return []
  const { blocks } = parsed
  return Array.isArray(blocks) ? blocks.filter(isBlock) : []
}

function isBlock(value: unknown): value is RenderedBlock {
  return (
    typeof value === 'object' &&
    value !== null &&
    'role' in value &&
    typeof value.role === 'string' &&
    'text' in value &&
    typeof value.text === 'string'
  )
}

export const adapter: ModelAdapter = {
  providerId: PROVIDER_ID,
  // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
  async send(request: ProviderRequest): Promise<ModelResponse> {
    const blocks = readBlocks(request)
    const last = blocks.at(-1)
    // A rough count, so the price sheet has something to price.
    const usage = {
      normalized: { inputTokens: Math.ceil(request.body.length / 4), outputTokens: 20 },
      provider: {},
    }
    if (last?.role === 'tool') {
      return {
        parts: [inlineText(last.text, ['model-output'])],
        deltaCount: 1,
        stopReason: 'end',
        usage,
      }
    }
    const place = (last?.text ?? '').trim() || 'Lisbon'
    return {
      parts: [inlineText(`Checking the weather in ${place}.`, ['model-output'])],
      deltaCount: 1,
      toolCalls: [
        {
          toolCallId: toolCallId(`call_${globalThis.crypto.randomUUID()}`),
          name: 'weather',
          arguments: inlineText(JSON.stringify({ place }), ['tool-io'], 'application/json'),
        },
      ],
      stopReason: 'tool-use',
      usage,
    }
  },
}
