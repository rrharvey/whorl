/**
 * Readers for the bodies of a Responses or Chat Completions call a host made
 * itself.
 *
 * A host whose tool calls a model keeps the request and response bodies as the
 * provider wrote them. These functions turn each into the shape a host record
 * holds for a model call, which is the same for every provider, so a reader
 * such as the dev tools needs no knowledge of either API.
 *
 * Each takes the parsed body or its JSON text. A body it cannot read answers
 * `undefined` and never throws, because a host calls these while it answers a
 * reader. They copy text, tool calls and tool results. Anything else, such as
 * an image or a reasoning item, becomes an `other` part naming its type, so
 * nothing the body held goes missing without a trace.
 */

import type {
  HostModelMessage,
  HostModelPart,
  HostModelRequest,
  HostModelResponse,
} from '@rharvey/whorl/metrics'
import type { BlockRole, ModelSettings } from '@rharvey/whorl/run'
import { stopReason as responsesStopReason } from './adapter.js'
import { stopReason as chatStopReason } from './chat-adapter.js'
import { isRecord, stringOf } from './shared.js'

type Json = Record<string, unknown>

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

function records(value: unknown): readonly Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

/** The role in Whorl's words. Both APIs call instructions inside the list `system` or `developer`. */
function roleOf(role: unknown, fallback: BlockRole): BlockRole {
  if (role === 'user' || role === 'assistant' || role === 'tool') return role
  if (role === 'system' || role === 'developer') return 'system'
  if (role === 'function') return 'tool'
  return fallback
}

/**
 * One part per block of a message's content. Both APIs keep a block's words
 * under `text`, and a refusal's under `refusal`.
 */
function contentParts(content: unknown): readonly HostModelPart[] {
  if (typeof content === 'string') return content === '' ? [] : [{ kind: 'text', text: content }]
  if (!Array.isArray(content)) return []
  return content.map((block: unknown): HostModelPart => {
    if (!isRecord(block)) return { kind: 'other', type: typeof block }
    const text = stringOf(block['text']) ?? stringOf(block['refusal'])
    if (text !== undefined) return { kind: 'text', text }
    return { kind: 'other', type: stringOf(block['type']) ?? 'unknown' }
  })
}

/** The text of a tool's answer, which is a string or a list of blocks. */
function resultText(output: unknown): string {
  if (typeof output === 'string') return output
  return contentParts(output)
    .flatMap((part) => (part.kind === 'text' ? [part.text] : []))
    .join('\n\n')
}

function settingsOf(body: Json, maxKeys: readonly string[]): Partial<ModelSettings> {
  const max = maxKeys.map((key) => body[key]).find((value) => typeof value === 'number')
  const stop = body['stop']
  const stops = typeof stop === 'string' ? [stop] : Array.isArray(stop) ? stop : undefined
  return {
    ...(typeof max === 'number' ? { maxOutputTokens: max } : {}),
    ...(typeof body['temperature'] === 'number' ? { temperature: body['temperature'] } : {}),
    ...(typeof body['top_p'] === 'number' ? { topP: body['top_p'] } : {}),
    ...(stops === undefined
      ? {}
      : { stopSequences: stops.filter((each) => typeof each === 'string') }),
  }
}

function requestOf(
  system: string | undefined,
  messages: readonly HostModelMessage[],
  tools: readonly string[],
  modelSettings: Partial<ModelSettings>,
): HostModelRequest {
  return {
    ...(system === undefined || system === '' ? {} : { system }),
    messages,
    ...(tools.length === 0 ? {} : { tools }),
    ...(Object.keys(modelSettings).length === 0 ? {} : { modelSettings }),
  }
}

// ── Responses ────────────────────────────────────────────────────────────────

/** One item of a Responses `input` or `output` list, as the message it stands for. */
function itemMessage(item: Json): HostModelMessage {
  const type = stringOf(item['type'])
  if (type === 'function_call') {
    return {
      role: 'assistant',
      parts: [
        {
          kind: 'tool-call',
          toolCallId: stringOf(item['call_id']) ?? '',
          name: stringOf(item['name']) ?? '',
          arguments: stringOf(item['arguments']) ?? '',
        },
      ],
    }
  }
  if (type === 'function_call_output') {
    return {
      role: 'tool',
      parts: [
        {
          kind: 'tool-result',
          toolCallId: stringOf(item['call_id']) ?? '',
          content: resultText(item['output']),
        },
      ],
    }
  }
  if (type === undefined || type === 'message') {
    return { role: roleOf(item['role'], 'user'), parts: contentParts(item['content']) }
  }
  // A reasoning item, a built-in tool's call, or an item this reader has no word for.
  return { role: roleOf(item['role'], 'assistant'), parts: [{ kind: 'other', type }] }
}

/**
 * Reads the request body of a Responses API call into the shape a host record
 * holds for a model call. Answers `undefined` for a body with no `input`.
 *
 * @stable
 */
export function readResponsesRequest(body: unknown): HostModelRequest | undefined {
  const fields = bodyOf(body)
  if (fields === undefined) return undefined
  const input = fields['input']
  if (typeof input !== 'string' && !Array.isArray(input)) return undefined
  const messages: readonly HostModelMessage[] =
    typeof input === 'string'
      ? [{ role: 'user', parts: [{ kind: 'text', text: input }] }]
      : records(input).map(itemMessage)
  // A function tool has a name. A built-in one, such as a web search, has only its type.
  const tools = records(fields['tools']).flatMap((tool) => {
    const name = stringOf(tool['name']) ?? stringOf(tool['type'])
    return name === undefined ? [] : [name]
  })
  return requestOf(
    stringOf(fields['instructions']),
    messages,
    tools,
    settingsOf(fields, ['max_output_tokens']),
  )
}

/**
 * Reads the response body of a Responses API call into the shape a host record
 * holds for a model call. Answers `undefined` for a body with no `output` list.
 *
 * @stable
 */
export function readResponsesResponse(body: unknown): HostModelResponse | undefined {
  const fields = bodyOf(body)
  if (fields === undefined || !Array.isArray(fields['output'])) return undefined
  const output = records(fields['output'])
  return {
    parts: output.flatMap((item) => itemMessage(item).parts),
    ...(stringOf(fields['status']) === undefined
      ? {}
      : { stopReason: responsesStopReason(fields, output) }),
  }
}

// ── Chat Completions ─────────────────────────────────────────────────────────

/** The calls an assistant message asked for. */
function chatToolCalls(message: Json): readonly HostModelPart[] {
  return records(message['tool_calls']).map((call): HostModelPart => {
    const fn = isRecord(call['function']) ? call['function'] : {}
    return {
      kind: 'tool-call',
      toolCallId: stringOf(call['id']) ?? '',
      name: stringOf(fn['name']) ?? '',
      arguments: stringOf(fn['arguments']) ?? '',
    }
  })
}

function chatMessage(message: Json): HostModelMessage {
  const role = roleOf(message['role'], 'user')
  if (role === 'tool') {
    return {
      role,
      parts: [
        {
          kind: 'tool-result',
          toolCallId: stringOf(message['tool_call_id']) ?? '',
          content: resultText(message['content']),
        },
      ],
    }
  }
  const refusal = stringOf(message['refusal'])
  return {
    role,
    parts: [
      ...contentParts(message['content']),
      ...(refusal === undefined ? [] : [{ kind: 'text' as const, text: refusal }]),
      ...chatToolCalls(message),
    ],
  }
}

/**
 * Reads the request body of a Chat Completions call into the shape a host
 * record holds for a model call. Answers `undefined` for a body with no list
 * of messages. A system message stays in the list where the request had it.
 *
 * @stable
 */
export function readChatCompletionsRequest(body: unknown): HostModelRequest | undefined {
  const fields = bodyOf(body)
  if (fields === undefined || !Array.isArray(fields['messages'])) return undefined
  const tools = records(fields['tools']).flatMap((tool) => {
    const fn = isRecord(tool['function']) ? tool['function'] : {}
    const name = stringOf(fn['name']) ?? stringOf(tool['type'])
    return name === undefined ? [] : [name]
  })
  return requestOf(
    undefined,
    records(fields['messages']).map(chatMessage),
    tools,
    settingsOf(fields, ['max_completion_tokens', 'max_tokens']),
  )
}

/**
 * Reads the response body of a Chat Completions call into the shape a host
 * record holds for a model call. It reads the first choice, and answers
 * `undefined` for a body with none.
 *
 * @stable
 */
export function readChatCompletionsResponse(body: unknown): HostModelResponse | undefined {
  const fields = bodyOf(body)
  const [choice] = records(fields?.['choices'])
  if (choice === undefined || !isRecord(choice['message'])) return undefined
  const message = choice['message']
  const parts = chatMessage({ ...message, role: 'assistant' }).parts
  const finish = stringOf(choice['finish_reason'])
  return {
    parts,
    ...(finish === undefined
      ? {}
      : {
          stopReason: chatStopReason(
            finish,
            parts.some((part) => part.kind === 'tool-call'),
            stringOf(message['refusal']) !== undefined,
          ),
        }),
  }
}
