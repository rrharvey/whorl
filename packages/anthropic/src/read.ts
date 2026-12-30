/**
 * Readers for the bodies of a Messages API call a host made itself.
 *
 * A host whose tool calls a model keeps the request and response bodies as the
 * provider wrote them. These functions turn each into the shape a host record
 * holds for a model call, which is the same for every provider, so a reader
 * such as the dev tools needs no knowledge of this API.
 *
 * Each takes the parsed body or its JSON text. A body it cannot read answers
 * `undefined` and never throws, because a host calls these while it answers a
 * reader. They copy text, tool calls and tool results. Any other block, such
 * as an image, becomes an `other` part naming its type, so a message keeps as
 * many parts as it had blocks.
 */

import type {
  HostModelMessage,
  HostModelPart,
  HostModelRequest,
  HostModelResponse,
} from '@rharvey/whorl/metrics'
import type { ModelSettings } from '@rharvey/whorl/run'
import { stopReason } from './adapter.js'

type Json = Record<string, unknown>

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The value when it is a string, else an empty one. */
function stringOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** The body as an object, from the object itself or its JSON text. */
function bodyOf(body: unknown): Json | undefined {
  if (typeof body !== 'string') return isRecord(body) ? body : undefined
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** The text of a string, or of the text blocks in a list, joined by a blank line. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((block: unknown) =>
      isRecord(block) && typeof block['text'] === 'string' ? [block['text']] : [],
    )
    .join('\n\n')
}

function partOf(block: unknown): HostModelPart {
  if (!isRecord(block)) return { kind: 'other', type: typeof block }
  const type = typeof block['type'] === 'string' ? block['type'] : 'unknown'
  if (type === 'text' && typeof block['text'] === 'string') {
    return { kind: 'text', text: block['text'] }
  }
  if (type === 'tool_use') {
    return {
      kind: 'tool-call',
      toolCallId: stringOf(block['id']),
      name: stringOf(block['name']),
      arguments: JSON.stringify(block['input'] ?? {}),
    }
  }
  if (type === 'tool_result') {
    return {
      kind: 'tool-result',
      toolCallId: stringOf(block['tool_use_id']),
      content: textOf(block['content']),
      ...(block['is_error'] === true ? { isError: true } : {}),
    }
  }
  return { kind: 'other', type }
}

function partsOf(content: unknown): readonly HostModelPart[] {
  if (typeof content === 'string') return [{ kind: 'text', text: content }]
  return Array.isArray(content) ? content.map(partOf) : []
}

function messageOf(message: unknown): HostModelMessage {
  const fields = isRecord(message) ? message : {}
  return {
    role: fields['role'] === 'assistant' ? 'assistant' : 'user',
    parts: partsOf(fields['content']),
  }
}

function settingsOf(body: Json): Partial<ModelSettings> {
  const stops = body['stop_sequences']
  return {
    ...(typeof body['max_tokens'] === 'number' ? { maxOutputTokens: body['max_tokens'] } : {}),
    ...(typeof body['temperature'] === 'number' ? { temperature: body['temperature'] } : {}),
    ...(typeof body['top_p'] === 'number' ? { topP: body['top_p'] } : {}),
    ...(Array.isArray(stops)
      ? { stopSequences: stops.filter((stop) => typeof stop === 'string') }
      : {}),
  }
}

/**
 * Reads the request body of a Messages API call into the shape a host record
 * holds for a model call. Answers `undefined` for a body with no list of messages.
 *
 * @stable
 */
export function readMessagesRequest(body: unknown): HostModelRequest | undefined {
  const fields = bodyOf(body)
  if (fields === undefined || !Array.isArray(fields['messages'])) return undefined
  const system = textOf(fields['system'])
  const tools = Array.isArray(fields['tools'])
    ? fields['tools'].flatMap((tool: unknown) =>
        isRecord(tool) && typeof tool['name'] === 'string' ? [tool['name']] : [],
      )
    : []
  const modelSettings = settingsOf(fields)
  return {
    ...(system === '' ? {} : { system }),
    messages: fields['messages'].map(messageOf),
    ...(tools.length === 0 ? {} : { tools }),
    ...(Object.keys(modelSettings).length === 0 ? {} : { modelSettings }),
  }
}

/**
 * Reads the response body of a Messages API call into the shape a host record
 * holds for a model call. Answers `undefined` for a body with no list of content.
 *
 * @stable
 */
export function readMessagesResponse(body: unknown): HostModelResponse | undefined {
  const fields = bodyOf(body)
  if (fields === undefined || !Array.isArray(fields['content'])) return undefined
  const reason = fields['stop_reason']
  return {
    parts: fields['content'].map(partOf),
    ...(typeof reason === 'string' ? { stopReason: stopReason(reason) } : {}),
  }
}
