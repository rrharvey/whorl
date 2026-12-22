/**
 * Blocks in, Chat Completions bytes out, for the many hosts that copy OpenAI's
 * older API.
 *
 * Pure, like every renderer. A reconstructor rebuilds these exact bytes from
 * `context.assembled` with no API key, no network and no clock.
 *
 * Every host copies the core of the format and adds fields of its own, so this
 * renderer writes only the fields they share. A field only one host has goes in
 * the step's `providerOptions` under that host's provider id. Those travel on
 * the record with the step, so the dev tools can rebuild an old request from
 * the record alone.
 *
 * Five shapes here are the format's rather than Whorl's:
 *
 * - **The request is a list of messages, one per role turn.** Each tool result
 *   is a `tool` message of its own, and the calls ride on the assistant
 *   message that asked for them.
 * - **Reasoning goes back under the field it came in.** The adapter stores the
 *   reasoning text with the field name the host used, `reasoning` or
 *   `reasoning_content`, and this renderer writes it on the assistant message
 *   under that name. DeepSeek refuses a conversation with tools when it is
 *   missing, and OpenRouter needs it to keep reasoning across tool calls.
 * - **There are no cache marks.** The format has no field for them. Hosts that
 *   cache a repeated prefix on their own still do.
 * - **There is no default model.** Each host serves its own models.
 * - **An image is an `image_url` part and a PDF a `file` part,** each with its
 *   bytes as a data URL, in the user message that carried it.
 *
 * A step with a reply schema gets `response_format`. Most hosts take a strict
 * `json_schema`. A host that offers only `json_object`, DeepSeek among them,
 * gets a renderer built with `replyFormat: 'json-object'`, which carries its
 * own version, so a rebuild picks the renderer that wrote the step.
 */

import {
  type Block,
  type OfferedTool,
  type ProviderRequest,
  type RenderedMedia,
  type RenderedPart,
  type Renderer,
  type RenderInput,
  type ToolChoice,
} from '@rharvey/whorl/run'
import {
  addProviderOptions,
  AssemblyError,
  unknownPart,
  type ReservedFields,
} from '@rharvey/whorl/run/advanced'
import { fileName } from './render.js'
import { isRecord } from './shared.js'

/**
 * Lands on `context.assembled` as `rendererVersion`. Bump it for any change
 * that moves a byte.
 *
 * @advanced
 */
export const CHAT_RENDERER_VERSION = 'openai/chat-completions@1'

/**
 * The version a renderer built with `replyFormat: 'json-object'` writes. Its
 * bytes differ from {@link CHAT_RENDERER_VERSION}'s only on a step with a
 * reply schema.
 *
 * @advanced
 */
export const CHAT_JSON_OBJECT_RENDERER_VERSION = 'openai/chat-completions+json-object@1'

/**
 * The two names hosts give the reasoning field. vLLM, Groq and OpenRouter use
 * `reasoning`. DeepSeek and LM Studio use `reasoning_content`.
 *
 * @advanced
 */
export type ReasoningField = 'reasoning' | 'reasoning_content'

/**
 * What the adapter stores as a node's reasoning block: the text and the field
 * it arrived in.
 *
 * @internal
 */
export interface StoredChatReasoning {
  readonly field: ReasoningField
  readonly text: string
}

const UTF8 = new TextEncoder()

/**
 * The fields a provider option may not set. Whorl writes the first group from
 * the conversation and the settings. The second group makes some hosts add or
 * drop content by themselves, or answer with another model than the one the log
 * names.
 */
const RESERVED: ReservedFields = {
  model: 'use model',
  messages: 'the conversation supplies them',
  max_tokens: 'use maxOutputTokens',
  max_completion_tokens: 'use maxOutputTokens',
  stop: 'use stopSequences',
  tools: "use the agent's tools",
  tool_choice: 'use toolChoice',
  functions: "use the agent's tools",
  function_call: 'use toolChoice',
  parallel_tool_calls: 'use disableParallelToolUse on toolChoice',
  response_format: 'use replySchema',
  reasoning_effort: 'use effort',
  'reasoning.effort': 'use effort',
  temperature: 'use temperature',
  top_p: 'use topP',
  stream: 'every request streams',
  stream_options: 'every request asks for token counts',
  n: 'a step takes one answer',

  models: 'the log names one model for the step',
  plugins: 'one can add content the log does not hold',
  web_search_options: 'it adds content the log does not hold',
  transforms: 'one can drop content the log says was sent',
}

/** One message of the request's `messages` list. Its shape is the format's. */
type Message = Record<string, unknown>

/**
 * The reasoning the adapter stored for an assistant node, or `undefined` when
 * the block carries none.
 *
 * It is stored as an inline part whose `data` is JSON, so the framework never
 * has to know its shape. Anything else is a bug in whoever wrote the node, so
 * it throws.
 */
function storedReasoning(block: Block): StoredChatReasoning | undefined {
  const part = block.reasoning?.block
  if (part === undefined) return undefined
  if (part.kind !== 'inline') {
    throw new TypeError(`a reasoning block must be inline to be sent back, got ${part.kind}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(part.data)
  } catch (error) {
    throw new TypeError('a reasoning block must hold the reasoning as JSON', { cause: error })
  }
  if (
    !isRecord(parsed) ||
    (parsed['field'] !== 'reasoning' && parsed['field'] !== 'reasoning_content') ||
    typeof parsed['text'] !== 'string'
  ) {
    throw new TypeError('a reasoning block must decode to an object with `field` and `text`')
  }
  return { field: parsed['field'], text: parsed['text'] }
}

/** The text a part sends, for the parts that are text. */
function textOf(part: RenderedPart): string | undefined {
  return part.kind === 'text' || part.kind === 'data' ? part.text : undefined
}

/**
 * A user message. One text goes out as a plain string, the form every host
 * takes. Several, or any media, go out as a list of content parts, so none of
 * them is joined with words the record does not hold.
 */
function userMessage(contents: readonly (string | RenderedMedia)[]): Message {
  const [only] = contents
  return {
    role: 'user',
    content:
      contents.length === 1 && typeof only === 'string'
        ? only
        : contents.map((entry) =>
            typeof entry === 'string' ? { type: 'text', text: entry } : mediaContent(entry),
          ),
  }
}

/** The image types an `image_url` part takes. */
const IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
])

/**
 * An image becomes an `image_url` part and a PDF a `file` part, each holding
 * its bytes as a data URL. The format takes no other file type, so anything
 * else is refused here, before the call. A host that cannot read images or
 * files refuses them itself.
 */
function mediaContent(part: RenderedMedia): Record<string, unknown> {
  const url = `data:${part.mediaType};base64,${part.data}`
  if (IMAGE_TYPES.has(part.mediaType)) return { type: 'image_url', image_url: { url } }
  if (part.mediaType === 'application/pdf') {
    return { type: 'file', file: { filename: fileName(part), file_data: url } }
  }
  throw new AssemblyError(
    'unsupported-media',
    `Chat Completions takes JPEG, PNG, GIF and WebP images and PDF files, not ${part.mediaType}`,
  )
}

/**
 * An assistant message: its text, its calls, and its reasoning under the
 * field the host sent it in.
 *
 * Several text parts are joined with a blank line, because the format holds
 * one string per message. `content` is `null` when the model only called
 * tools, as the format asks.
 */
function assistantMessage(block: Block): Message {
  const texts = block.parts.flatMap((part) => {
    const text = textOf(part)
    return text === undefined ? [] : [text]
  })
  const calls = block.parts.flatMap((part) =>
    part.kind === 'tool-call'
      ? [
          {
            id: part.toolCallId,
            type: 'function',
            function: { name: part.name, arguments: part.arguments },
          },
        ]
      : [],
  )
  const message: Message = {
    role: 'assistant',
    content: texts.length === 0 && calls.length > 0 ? null : texts.join('\n\n'),
  }
  if (calls.length > 0) message['tool_calls'] = calls
  const reasoning = storedReasoning(block)
  if (reasoning !== undefined) message[reasoning.field] = reasoning.text
  return message
}

/**
 * The user message that carries a tool result's files. A `tool` message holds
 * text only, so the files follow the results in a message of their own. Its
 * fixed opening names the call, so the model knows where they came from, and
 * a rebuild writes the same words.
 */
function resultFiles(toolCallId: string, media: readonly RenderedMedia[]): Message {
  return userMessage([`Files returned by tool call ${toolCallId}:`, ...media])
}

/**
 * A user or tool block. Each tool result is a `tool` message, and the text
 * between results gathers into user messages, in the order the block holds
 * them. A result's files go into `held`, to be sent once the run of `tool`
 * messages ends, because the format allows nothing between them.
 *
 * The format has no error flag on a tool result, so `isError` sends nothing.
 * The result's text already says what failed.
 */
function inputMessages(block: Block, held: Message[]): Message[] {
  const messages: Message[] = []
  let texts: (string | RenderedMedia)[] = []
  const flush = (): void => {
    if (texts.length === 0) return
    messages.push(userMessage(texts))
    texts = []
  }
  for (const part of block.parts) {
    switch (part.kind) {
      case 'text':
      case 'data':
        texts.push(part.text)
        break
      case 'media':
        texts.push(part)
        break
      case 'tool-result':
        flush()
        messages.push({ role: 'tool', tool_call_id: part.toolCallId, content: part.content })
        if (part.media !== undefined) held.push(resultFiles(part.toolCallId, part.media))
        break
      case 'tool-call':
        // A call belongs to the assistant. The policy never puts one here.
        throw new TypeError(`tool call ${part.toolCallId} in a ${block.role} block`)
      default:
        return unknownPart(part)
    }
  }
  flush()
  return messages
}

/**
 * The system region, joined into one `system` message, the same join the
 * other renderers use. Text parts only: the policy never puts a call or a
 * result there.
 *
 * `system` and not `developer`, because many hosts know only `system`.
 */
function systemMessage(blocks: readonly Block[]): Message | undefined {
  const lines = blocks
    .filter((block) => block.role === 'system')
    .flatMap((block) => block.parts.filter((part) => part.kind === 'text').map((part) => part.text))
  if (lines.length === 0) return undefined
  return { role: 'system', content: lines.join('\n\n') }
}

/** Every message, in order. */
function messageList(blocks: readonly Block[]): Message[] {
  const system = systemMessage(blocks)
  const messages: Message[] = system === undefined ? [] : [system]
  // Files from tool results, waiting for the last `tool` message before them.
  const held: Message[] = []
  const add = (message: Message): void => {
    if (message['role'] !== 'tool') messages.push(...held.splice(0))
    messages.push(message)
  }
  for (const block of blocks) {
    if (block.role === 'system') continue
    if (block.role === 'assistant') {
      add(assistantMessage(block))
      continue
    }
    for (const message of inputMessages(block, held)) add(message)
  }
  messages.push(...held)
  return messages
}

/**
 * The `tools` parameter, in the order the host declared them. `strict` is
 * written only on a strict tool, because several hosts refuse a field they do
 * not know, and leaving it out means not strict everywhere.
 */
function toolParams(tools: readonly OfferedTool[]): readonly Message[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      ...(tool.strict === true ? { strict: true } : {}),
    },
  }))
}

/** The `tool_choice` parameter. */
function toolChoiceParam(choice: ToolChoice): string | Message {
  switch (choice.kind) {
    case 'auto':
      return 'auto'
    case 'any':
      return 'required'
    case 'tool':
      return { type: 'function', function: { name: choice.name } }
    case 'none':
      return 'none'
    default:
      return unknownChoice(choice)
  }
}

function unknownChoice(choice: never): never {
  throw new TypeError(`unknown tool choice: ${JSON.stringify(choice)}`)
}

/** Whether the step asks for at most one call per response. */
function limitsToOne(choice: ToolChoice | undefined): boolean {
  return choice !== undefined && choice.kind !== 'none' && choice.disableParallelToolUse === true
}

/**
 * The request body, in a fixed key order.
 *
 * `JSON.stringify` writes keys in insertion order, so the order below is the
 * byte order, and `renderedHash` covers it. Optional fields are added only when
 * set, so a key nobody asked for never moves the hash.
 *
 * The limit is `max_tokens`, the one name every host takes. OpenAI's own
 * reasoning models refuse it, and they belong on the Responses renderer.
 */
function body(
  input: RenderInput,
  replyFormat: ReplyFormat,
  providerId: string,
): Record<string, unknown> {
  const { modelSettings } = input
  const built: Record<string, unknown> = {
    model: input.model,
    messages: messageList(input.blocks),
    max_tokens: modelSettings.maxOutputTokens,
  }

  if (modelSettings.stopSequences !== undefined && modelSettings.stopSequences.length > 0) {
    built['stop'] = modelSettings.stopSequences
  }

  // No key at all when the run offers none. An empty array is still bytes.
  if (input.tools.length > 0) built['tools'] = toolParams(input.tools)
  if (input.toolChoice !== undefined) built['tool_choice'] = toolChoiceParam(input.toolChoice)
  if (limitsToOne(input.toolChoice)) built['parallel_tool_calls'] = false

  // Only a step with a schema gets the field, so a free-text request keeps its
  // bytes. `json_object` promises JSON of no particular shape, and the host's
  // prompt has to describe the shape. Whorl writes none into it.
  if (input.replySchema !== undefined) {
    built['response_format'] =
      replyFormat === 'json-object'
        ? { type: 'json_object' }
        : {
            type: 'json_schema',
            json_schema: { name: 'reply', schema: input.replySchema, strict: true },
          }
  }

  // `thinking: 'off'` is effort `none`. A host or model that refuses either
  // answers with a 400 that says so, so it goes out as asked. With neither
  // set, the model's own default applies.
  const effort = modelSettings.thinking === 'off' ? 'none' : modelSettings.effort
  if (effort !== undefined) built['reasoning_effort'] = effort

  if (modelSettings.temperature !== undefined) built['temperature'] = modelSettings.temperature
  if (modelSettings.topP !== undefined) built['top_p'] = modelSettings.topP

  addProviderOptions(built, providerId, modelSettings, RESERVED)

  return built
}

/**
 * Settings for {@link chatCompletionsRenderer}.
 *
 * @stable
 */
export interface ChatCompletionsRendererOptions {
  /**
   * The name this host goes by in Whorl's records, such as `ollama` or
   * `groq`. Price sheets look a price up by this name and the model's.
   */
  readonly providerId: string
  /**
   * How a step's reply schema goes out. `json-schema`, the default, holds the
   * model to the schema. `json-object`, for hosts that offer nothing else,
   * holds it only to JSON.
   */
  readonly replyFormat?: ReplyFormat
}

/**
 * How a Chat Completions request asks for a JSON reply.
 *
 * @stable
 */
export type ReplyFormat = 'json-schema' | 'json-object'

/**
 * Turns the blocks an assembly policy chose into a Chat Completions request
 * body, for any host that speaks that format.
 *
 * @stable
 */
export function chatCompletionsRenderer(options: ChatCompletionsRendererOptions): Renderer {
  const { providerId } = options
  const replyFormat = options.replyFormat ?? 'json-schema'
  if (providerId === '') throw new TypeError('a Chat Completions host needs a providerId')
  const version =
    replyFormat === 'json-object' ? CHAT_JSON_OBJECT_RENDERER_VERSION : CHAT_RENDERER_VERSION
  return {
    providerId,
    version,

    render(input: RenderInput): ProviderRequest {
      if (input.model === '') {
        throw new TypeError(`name a model: ${providerId} has no default model in Whorl`)
      }
      return {
        providerId,
        model: input.model,
        rendererVersion: version,
        body: UTF8.encode(JSON.stringify(body(input, replyFormat, providerId))),
        modelSettings: input.modelSettings,
      }
    },
  }
}
