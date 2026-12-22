/**
 * Blocks in, Responses API bytes out.
 *
 * Pure, like every renderer. A reconstructor rebuilds these exact bytes from
 * `context.assembled` and compares the hash, with no API key, no network and no
 * clock. Everything that varies arrives in `RenderInput`.
 *
 * Nine shapes here are OpenAI's rather than Whorl's:
 *
 * - **The request is a list of items, not a list of messages.** A tool call and
 *   a tool result are items of their own beside the messages, so blocks are
 *   never merged by role.
 * - **The system prompt is a `developer` message.** The API also takes a
 *   top-level `instructions` field, but refuses a cache mark there, and the
 *   policy may mark the end of the system region.
 * - **Reasoning goes back as items, in the place each one came from.** The
 *   adapter stores the response's item list, with text and arguments taken
 *   out, as the node's opaque reasoning block. The API refuses a reasoning
 *   item sent without the item that followed it.
 * - **Cache marks are `prompt_cache_breakpoint` on a content block, and only
 *   some models take them.** GPT-5.5 and earlier refuse the field with a 400,
 *   so the marks go out on every model except those.
 * - **`strict` is written on every tool.** A function tool that says nothing
 *   gets its schema made strict by the API when it can be, which would change
 *   what a non-strict tool accepts without the host asking.
 * - **There is no stop-sequence field.** The Responses API has none on any
 *   model, so a step that sets `stopSequences` fails here, before any call.
 * - **An image is an `input_image` and a file an `input_file`,** each with its
 *   bytes as a data URL, in the message that carried it.
 * - **A reply schema is a strict `text.format`** named `reply`, and the API
 *   holds the model's text to it.
 * - **Provider options under `openai` merge into the finished body.**
 *
 * Every request goes out with `store: false`. Whorl's log holds the history,
 * so OpenAI keeps no copy, and each request carries everything it needs.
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

/**
 * The provider id this package writes on every request and response it handles.
 *
 * @advanced
 */
export const PROVIDER_ID = 'openai'

/**
 * Lands on `context.assembled` as `rendererVersion`.
 *
 * Bump it for **any** change that moves a byte: a reordered key, a field that
 * starts or stops being written, a different default. The golden-hash test
 * exists so that cannot happen quietly.
 *
 * @advanced
 */
export const RENDERER_VERSION = 'openai/responses@2'

/**
 * What the model is called when the caller does not say.
 *
 * @stable
 */
export const DEFAULT_MODEL = 'gpt-6.2-sol'

const UTF8 = new TextEncoder()

/**
 * The fields a provider option may not set. Whorl writes the first group from
 * the conversation and the settings. The second group makes the API add or
 * drop content by itself, so the log would no longer hold what the model read.
 */
const RESERVED: ReservedFields = {
  model: 'use model',
  max_output_tokens: 'use maxOutputTokens',
  input: 'the conversation supplies it',
  instructions: 'use systemPrompt',
  tools: "use the agent's tools",
  tool_choice: 'use toolChoice',
  parallel_tool_calls: 'use disableParallelToolUse on toolChoice',
  temperature: 'use temperature',
  top_p: 'use topP',
  stream: 'every request streams',
  store: 'the log holds the history, so nothing is stored at OpenAI',
  background: 'every request streams its answer back',
  'reasoning.effort': 'use effort',
  'text.format': 'use replySchema',
  'prompt_cache_options.mode': 'the assembly policy places the cache marks',

  previous_response_id: 'it adds content the log does not hold',
  conversation: 'it adds content the log does not hold',
  prompt: 'it adds content the log does not hold',
  truncation: 'it can drop content the log says was sent',
  context_management: 'it can drop content the log says was sent',
}

/** One item of the request's `input` list. Its shape is OpenAI's. */
type Item = Record<string, unknown>

/** The field that marks the end of a stretch the provider may cache. */
const BREAKPOINT = { mode: 'explicit' } as const

/**
 * Models that refuse explicit cache marks: GPT-5.5 and everything before it.
 *
 * A list of old models, because an old model's API never gains a field, so the
 * list never needs a new entry. Every model not on it gets the marks, which is
 * right for every model OpenAI has released since. A platform prefix such as
 * `openai/` is allowed in front of the id.
 */
const NO_CACHE_MARKS: readonly RegExp[] = [
  /(^|\/)gpt-3/,
  /(^|\/)gpt-4/,
  /(^|\/)chatgpt-/,
  /(^|\/)codex-/,
  /(^|\/)o\d/,
  /(^|\/)gpt-5(-|$)/,
  /(^|\/)gpt-5\.[1-5](-|$)/,
]

/**
 * Whether this model takes `prompt_cache_breakpoint`.
 *
 * @stable
 */
export function takesCacheMarks(model: string): boolean {
  return !NO_CACHE_MARKS.some((pattern) => pattern.test(model))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The item list the adapter stored for an assistant node, or `undefined` when
 * the block carries none.
 *
 * It is stored as an inline part whose `data` is JSON, so the framework never
 * has to know its shape. Anything else is a bug in whoever wrote the node, so
 * it throws.
 */
function storedItems(block: Block): readonly Item[] | undefined {
  const part = block.reasoning?.block
  if (part === undefined) return undefined
  if (part.kind !== 'inline') {
    throw new TypeError(`a reasoning block must be inline to be sent back, got ${part.kind}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(part.data)
  } catch (error) {
    throw new TypeError('a reasoning block must hold the response items as JSON', { cause: error })
  }
  const items = isRecord(parsed) ? parsed['items'] : undefined
  if (!Array.isArray(items) || !items.every(isRecord)) {
    throw new TypeError('a reasoning block must decode to an object with an `items` list')
  }
  return items
}

/** The text a part sends, for the parts that are text. */
function textOf(part: RenderedPart): string | undefined {
  return part.kind === 'text' || part.kind === 'data' ? part.text : undefined
}

/** A content block, marked when it ends a stretch the provider may cache. */
function content(type: 'input_text' | 'output_text', text: string, marked: boolean): Item {
  return marked ? { type, text, prompt_cache_breakpoint: BREAKPOINT } : { type, text }
}

/**
 * A tool call, as the item the API returned it as.
 *
 * `arguments` is the model's JSON text exactly as it was stored. The API takes
 * a string here, so no parse and no re-serialization ever touch it.
 */
function callItem(part: Extract<RenderedPart, { kind: 'tool-call' }>): Item {
  return {
    type: 'function_call',
    call_id: part.toolCallId,
    name: part.name,
    arguments: part.arguments,
  }
}

/**
 * A tool result.
 *
 * The output is always a list, never a bare string: one text block, then a
 * block for each file the tool returned. A
 * cache mark can only go on a content block, and a result that changed shape
 * when the mark moved onto it would no longer match the cached prefix.
 *
 * The API has no error flag, so `isError` sends nothing. The result's text
 * already says what failed, and words added here would make the bytes differ
 * from what the record shows.
 */
function resultItem(part: Extract<RenderedPart, { kind: 'tool-result' }>, marked: boolean): Item {
  if (part.media === undefined) {
    return {
      type: 'function_call_output',
      call_id: part.toolCallId,
      output: [content('input_text', part.content, marked)],
    }
  }
  // The text first, then each file. A result of files alone has no text block.
  const blocks = [
    ...(part.content === '' ? [] : [content('input_text', part.content, false)]),
    ...part.media.map(mediaContent),
  ]
  const last = blocks.at(-1)
  if (marked && last !== undefined)
    blocks[blocks.length - 1] = { ...last, prompt_cache_breakpoint: BREAKPOINT }
  return { type: 'function_call_output', call_id: part.toolCallId, output: blocks }
}

/** A message holding the given texts. The last one carries the mark when asked. */
function message(role: string, texts: readonly string[], marked: boolean): Item {
  const type = role === 'assistant' ? 'output_text' : 'input_text'
  return {
    type: 'message',
    role,
    content: texts.map((text, index) => content(type, text, marked && index === texts.length - 1)),
  }
}

/**
 * An assistant block with no stored item list: each text part is one message,
 * then each call. That is the order Whorl stores them in.
 */
function plainAssistant(block: Block, marked: boolean): Item[] {
  const items: Item[] = []
  for (const part of block.parts) {
    if (part.kind === 'tool-call') {
      items.push(callItem(part))
      continue
    }
    const text = textOf(part)
    if (text !== undefined) items.push(message('assistant', [text], false))
  }
  markLast(items, marked)
  return items
}

/**
 * An assistant block rebuilt along the item list its response came back with.
 *
 * Each stored message takes the next text part, and each stored call takes the
 * part with its call id. A reasoning item goes back exactly as stored. A
 * reasoning item whose next item is gone, because the policy dropped that
 * call, is left out too: the API refuses one sent alone, and losing it costs
 * the model that reasoning, never the request. Parts the list does not name
 * follow in the plain order.
 */
function storedAssistant(block: Block, stored: readonly Item[], marked: boolean): Item[] {
  const texts = block.parts.flatMap((part) => {
    const text = textOf(part)
    return text === undefined ? [] : [text]
  })
  const calls = new Map<string, Extract<RenderedPart, { kind: 'tool-call' }>>()
  for (const part of block.parts) {
    if (part.kind === 'tool-call') calls.set(part.toolCallId, part)
  }
  let nextText = 0
  const placed: (Item | undefined)[] = stored.map((item) => {
    switch (item['type']) {
      case 'reasoning':
        return item
      case 'message': {
        const text = texts[nextText]
        if (text === undefined) return undefined
        nextText += 1
        return { ...item, content: [{ type: 'output_text', text }] }
      }
      case 'function_call': {
        const callId = item['call_id']
        if (typeof callId !== 'string') return undefined
        const part = calls.get(callId)
        if (part === undefined) return undefined
        calls.delete(callId)
        return { ...item, arguments: part.arguments }
      }
      default:
        return undefined
    }
  })
  const items: Item[] = []
  placed.forEach((item, index) => {
    if (item === undefined) return
    if (item['type'] === 'reasoning' && !followed(placed, index)) return
    items.push(item)
  })
  for (const text of texts.slice(nextText)) items.push(message('assistant', [text], false))
  for (const part of calls.values()) items.push(callItem(part))
  markLast(items, marked)
  return items
}

/** Whether the item after this one is still being sent. */
function followed(placed: readonly (Item | undefined)[], index: number): boolean {
  const next = placed[index + 1]
  return next !== undefined
}

/**
 * Puts the cache mark on the last content block of the last message these
 * items hold. An assistant block that ends in a tool call has no content block
 * after it, so the mark lands on its last message, if any.
 */
function markLast(items: Item[], marked: boolean): void {
  if (!marked) return
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    const blocks = item?.['content']
    if (item === undefined || !Array.isArray(blocks) || blocks.length === 0) continue
    const last = blocks.at(-1)
    if (!isRecord(last)) return
    items[index] = {
      ...item,
      content: [...blocks.slice(0, -1), { ...last, prompt_cache_breakpoint: BREAKPOINT }],
    }
    return
  }
}

/**
 * A user or tool block: its text in one message, and each tool result as an
 * item of its own. A mark goes on whatever this block produced last.
 */
function inputItems(block: Block, role: 'user' | 'developer', marked: boolean): Item[] {
  const items: Item[] = []
  let contents: Item[] = []
  const flush = (): void => {
    if (contents.length === 0) return
    items.push({ type: 'message', role, content: contents })
    contents = []
  }
  for (const part of block.parts) {
    switch (part.kind) {
      case 'text':
      case 'data':
        contents.push(content('input_text', part.text, false))
        break
      case 'media':
        contents.push(mediaContent(part))
        break
      case 'tool-result':
        flush()
        items.push(resultItem(part, false))
        break
      case 'tool-call':
        // A call belongs to the assistant. The policy never puts one here.
        throw new TypeError(`tool call ${part.toolCallId} in a ${block.role} block`)
      default:
        return unknownPart(part)
    }
  }
  flush()
  if (marked) markInput(items)
  return items
}

/** The image types `input_image` takes. */
const IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
])

/**
 * An image becomes an `input_image` and any other file an `input_file`, each
 * holding its bytes as a data URL. The API takes many file types, such as PDF,
 * Word, spreadsheets and slides, and the list grows, so a file goes out
 * whatever its type and the API says when it cannot read one. An image in a
 * type `input_image` does not take is refused here, before the call.
 *
 * `detail` is `auto`, the API's own default, written out because the field is
 * part of the image's shape. A file needs a name, and one with none is called
 * `file`, with `.pdf` on a PDF.
 */
function mediaContent(part: RenderedMedia): Item {
  const url = `data:${part.mediaType};base64,${part.data}`
  if (part.mediaType.startsWith('image/')) {
    if (!IMAGE_TYPES.has(part.mediaType)) {
      throw new AssemblyError(
        'unsupported-media',
        `OpenAI takes JPEG, PNG, GIF and WebP images, not ${part.mediaType}`,
      )
    }
    return { type: 'input_image', image_url: url, detail: 'auto' }
  }
  return { type: 'input_file', filename: fileName(part), file_data: url }
}

/** The name a file goes by, made up when it arrived with none. */
export function fileName(part: RenderedMedia): string {
  if (part.name !== undefined) return part.name
  return part.mediaType === 'application/pdf' ? 'file.pdf' : 'file'
}

/** The mark on the last content block of the last item, a message or a tool result. */
function markInput(items: Item[]): void {
  const last = items.at(-1)
  if (last === undefined) return
  const key = last['type'] === 'function_call_output' ? 'output' : 'content'
  const blocks = last[key]
  if (!Array.isArray(blocks)) return
  const end = blocks.at(-1)
  if (!isRecord(end)) return
  items[items.length - 1] = {
    ...last,
    [key]: [...blocks.slice(0, -1), { ...end, prompt_cache_breakpoint: BREAKPOINT }],
  }
}

/**
 * The system region, joined into one `developer` message holding one text
 * block, the same join the Anthropic renderer uses. Text parts only: the
 * policy never puts a call or a result there.
 */
function systemItem(blocks: readonly Block[], marks: boolean): Item | undefined {
  const system = blocks.filter((block) => block.role === 'system')
  const lines = system.flatMap((block) =>
    block.parts.filter((part) => part.kind === 'text').map((part) => part.text),
  )
  if (lines.length === 0) return undefined
  const marked = marks && system.some((block) => block.cacheBreakpoint === true)
  return message('developer', [lines.join('\n\n')], marked)
}

/** Every block after the system region, as items in order. */
function inputList(blocks: readonly Block[], marks: boolean): Item[] {
  const items: Item[] = []
  for (const block of blocks) {
    if (block.role === 'system') continue
    const marked = marks && block.cacheBreakpoint === true
    if (block.role === 'assistant') {
      const stored = storedItems(block)
      items.push(
        ...(stored === undefined
          ? plainAssistant(block, marked)
          : storedAssistant(block, stored, marked)),
      )
      continue
    }
    items.push(...inputItems(block, 'user', marked))
  }
  return items
}

/** The `tools` parameter, in the order the host declared them. */
function toolParams(tools: readonly OfferedTool[]): readonly Item[] {
  return tools.map((tool) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
    strict: tool.strict === true,
  }))
}

/** The `tool_choice` parameter. */
function toolChoiceParam(choice: ToolChoice): string | Item {
  switch (choice.kind) {
    case 'auto':
      return 'auto'
    case 'any':
      return 'required'
    case 'tool':
      return { type: 'function', name: choice.name }
    case 'none':
      return 'none'
    default:
      return unknownChoice(choice)
  }
}

/**
 * Whether the step asks for at most one call. The API takes that as a
 * top-level `parallel_tool_calls: false`, written only when asked for.
 */
function limitsToOne(choice: ToolChoice | undefined): boolean {
  return choice !== undefined && choice.kind !== 'none' && choice.disableParallelToolUse === true
}

function unknownChoice(choice: never): never {
  throw new TypeError(`unknown tool choice: ${JSON.stringify(choice)}`)
}

/**
 * The request body, in a fixed key order.
 *
 * `JSON.stringify` writes keys in insertion order, so the order below *is* the
 * byte order, and `renderedHash` covers it. Optional fields are added only when
 * set, so a key nobody asked for never moves the hash.
 */
function body(input: RenderInput): Record<string, unknown> {
  const { modelSettings } = input
  if (modelSettings.stopSequences !== undefined && modelSettings.stopSequences.length > 0) {
    throw new TypeError(
      'the OpenAI Responses API has no stop sequences, so a step that sets stopSequences cannot be sent',
    )
  }
  const marks = takesCacheMarks(input.model)
  const built: Record<string, unknown> = {
    model: input.model,
    store: false,
    max_output_tokens: modelSettings.maxOutputTokens,
  }

  const system = systemItem(input.blocks, marks)
  built['input'] = [...(system === undefined ? [] : [system]), ...inputList(input.blocks, marks)]

  // No key at all when the run offers none. An empty array is still bytes.
  if (input.tools.length > 0) built['tools'] = toolParams(input.tools)
  if (input.toolChoice !== undefined) built['tool_choice'] = toolChoiceParam(input.toolChoice)
  if (limitsToOne(input.toolChoice)) built['parallel_tool_calls'] = false

  // `thinking: 'off'` is effort `none`. Some models refuse `none`, and their 400
  // names the levels they take, so it goes out as asked. With neither set, the
  // model's own default applies.
  const effort = modelSettings.thinking === 'off' ? 'none' : modelSettings.effort
  if (effort !== undefined) built['reasoning'] = { effort }

  // A reply schema is a strict `json_schema` text format. The API wants a
  // name, and the model reads it, so every schema goes out as `reply`.
  if (input.replySchema !== undefined) {
    built['text'] = {
      format: { type: 'json_schema', name: 'reply', schema: input.replySchema, strict: true },
    }
  }

  // Explicit marks need the request to say so. The models that refuse marks
  // refuse this field too.
  if (marks) built['prompt_cache_options'] = { mode: 'explicit' }

  // Model settings go out only when the caller set one. Reasoning models
  // refuse them, and their 400 says so.
  if (modelSettings.temperature !== undefined) built['temperature'] = modelSettings.temperature
  if (modelSettings.topP !== undefined) built['top_p'] = modelSettings.topP

  addProviderOptions(built, PROVIDER_ID, modelSettings, RESERVED)

  return built
}

/**
 * Turns the blocks an assembly policy chose into a request body for OpenAI's Responses API.
 *
 * @stable
 */
export const openaiRenderer: Renderer = {
  providerId: PROVIDER_ID,
  version: RENDERER_VERSION,

  render(input: RenderInput): ProviderRequest {
    const model = input.model === '' ? DEFAULT_MODEL : input.model
    return {
      providerId: PROVIDER_ID,
      model,
      rendererVersion: RENDERER_VERSION,
      body: UTF8.encode(JSON.stringify(body({ ...input, model }))),
      modelSettings: input.modelSettings,
    }
  },
}
