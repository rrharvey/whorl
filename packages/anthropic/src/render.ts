/**
 * Blocks in, Messages API bytes out.
 *
 * Pure, and it has to stay that way. A reconstructor a year from now rebuilds
 * these exact bytes from `context.assembled` and compares the hash — with no
 * API key, no network, and no clock. Everything that varies arrives in
 * `RenderInput`.
 *
 * Four shapes here are Anthropic's rather than ours, and all of them are why
 * the renderer is a separate seam from the adapter:
 *
 * - **The system prompt is a top-level parameter, not a message.** System
 *   blocks become that parameter; every other block becomes a message.
 * - **A reasoning block goes back verbatim, ahead of the text it belongs to.**
 *   The provider signed it and refuses a turn that edits it.
 * - **`cache_control` goes on a content block, not on a message.** The policy
 *   marks the last block whose bytes the next step will repeat; this attaches
 *   the flag to the last content block that marked block produced.
 * - **A step that forces a tool call goes out with thinking off.** The API
 *   refuses `tool_choice` `any` or `tool` while thinking is on. A step whose
 *   settings say `thinking: 'off'` goes out the same way. Models name "off"
 *   differently: most take `disabled`, and Claude Sonnet 5.5 takes only
 *   `between_tools`.
 * - **A strict tool carries `strict: true` beside its schema.** The API then
 *   guarantees the call's arguments match the schema. Some models refuse a
 *   forced `tool_choice`. On those, a strict tool with `auto` and a step that
 *   requires a tool call gives the same guarantee.
 * - **An image goes in an `image` block and a PDF in a `document` block,** each
 *   with its bytes as a base64 source, in the message that carried it.
 * - **A reply schema goes in `output_config.format`,** beside the effort, as
 *   `{ type: "json_schema", schema }`. The API then holds the model's text to
 *   the schema. Thinking and tool calls are unaffected.
 * - **Provider options under `anthropic` merge into the finished body.** On a
 *   step that goes out with thinking off, `thinking` options are left out,
 *   because they describe thinking the step does not do.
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
export const PROVIDER_ID = 'anthropic'

/**
 * Lands on `context.assembled` as `rendererVersion`.
 *
 * Bump it for **any** change that moves a byte: a reordered key, a field that
 * starts or stops being written, a different default. The golden-hash test
 * exists so that cannot happen quietly.
 *
 * @advanced
 */
export const RENDERER_VERSION = 'anthropic/messages@8'

/**
 * What the model is called when the caller does not say.
 *
 * @stable
 */
export const DEFAULT_MODEL = 'claude-sonnet-5'

const UTF8 = new TextEncoder()

/**
 * The fields a provider option may not set. Whorl writes the first group from
 * the conversation and the settings. The second group makes the API add or
 * remove content by itself, so the log would no longer hold what the model read.
 */
const RESERVED: ReservedFields = {
  model: 'use model',
  max_tokens: 'use maxOutputTokens',
  system: 'use systemPrompt',
  messages: 'the conversation supplies them',
  tools: "use the agent's tools",
  tool_choice: 'use toolChoice',
  temperature: 'use temperature',
  top_p: 'use topP',
  stop_sequences: 'use stopSequences',
  stream: 'every request streams',
  'output_config.effort': 'use effort',
  'output_config.format': 'use replySchema',

  container: 'it can add content the log does not hold',
  mcp_servers: 'it can add content the log does not hold',
  context_management: 'it can remove content the log says was sent',
}

/** The Messages API's own roles. `tool` is not one of them. */
type MessageRole = 'user' | 'assistant'

interface TextContent {
  readonly type: 'text'
  readonly text: string
}

/** A provider block handed back verbatim. Opaque to us, meaningful to them. */
type OpaqueContent = Record<string, unknown>

interface Message {
  readonly role: MessageRole
  readonly content: readonly (TextContent | OpaqueContent)[]
}

/**
 * What goes on the content block the cached prefix ends at. `ephemeral` is the
 * only lifetime this renderer asks for, so the value is fixed here.
 */
const CACHE_CONTROL = { type: 'ephemeral' } as const

/** The same content block with the cache flag written after everything else on it. */
function cached(content: TextContent | OpaqueContent): OpaqueContent {
  return { ...content, cache_control: CACHE_CONTROL }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The signed reasoning block, as the provider gave it to us.
 *
 * It is stored as an inline part whose `data` is the block's own JSON, so the
 * framework never has to know its shape. Anything else here is a bug in
 * whoever wrote the node, not a race — hence the throw.
 */
function reasoningContent(block: Block): OpaqueContent | undefined {
  const part = block.reasoning?.block
  if (part === undefined) return undefined
  if (part.kind !== 'inline') {
    throw new TypeError(
      `a reasoning block must be inline to be sent back verbatim, got ${part.kind}`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(part.data)
  } catch (error) {
    throw new TypeError('a reasoning block must hold the provider block as JSON', { cause: error })
  }
  if (!isRecord(parsed)) {
    throw new TypeError('a reasoning block must decode to an object')
  }
  return parsed
}

/**
 * Maps a block's role onto one of the two the API accepts.
 *
 * `tool` blocks become `user` turns, which is where tool results live in the
 * Messages API.
 */
function messageRole(block: Block): MessageRole {
  return block.role === 'assistant' ? 'assistant' : 'user'
}

/**
 * One rendered part, as a content block.
 *
 * `tool_use.input` is an object here and JSON text everywhere else, because the
 * API takes an object. The round trip is `JSON.parse` then `JSON.stringify`,
 * which preserves key order — so the bytes that go out are the bytes the model
 * produced, reordered only where the model itself used integer-like keys.
 *
 * A call whose arguments do not parse never reaches this point: the assembly
 * policy drops it and records an `unpaired-tool-call:dropped` deviation. One
 * arriving anyway is a bug in whoever assembled the path, so it throws.
 */
function contentBlock(part: RenderedPart): TextContent | OpaqueContent {
  switch (part.kind) {
    case 'text':
      return { type: 'text', text: part.text }
    case 'tool-call': {
      let input: unknown
      try {
        input = JSON.parse(part.arguments === '' ? '{}' : part.arguments)
      } catch (error) {
        throw new TypeError(`tool call ${part.toolCallId} has arguments that are not JSON`, {
          cause: error,
        })
      }
      return { type: 'tool_use', id: part.toolCallId, name: part.name, input }
    }
    case 'tool-result':
      return {
        type: 'tool_result',
        tool_use_id: part.toolCallId,
        // A string while the tool returned only text, so those bytes stay as
        // they were. With files, a list: the text first, then each file.
        content:
          part.media === undefined
            ? part.content
            : [
                // The API refuses an empty text block, so a result of files
                // alone has none.
                ...(part.content === '' ? [] : [{ type: 'text', text: part.content }]),
                ...part.media.map(mediaBlock),
              ],
        // Written only when true. A key set to `false` is still bytes, and
        // `renderedHash` stays stable for hosts whose tools never fail.
        ...(part.isError ? { is_error: true } : {}),
      }
    // The policy already wrapped the member in its tag and escaped anything
    // that would forge one. Sending the text as it stands keeps what the
    // record shows and what the model reads the same.
    case 'data':
      return { type: 'text', text: part.text }
    case 'media':
      return mediaBlock(part)
    default:
      return unknownPart(part)
  }
}

/** The image types the Messages API takes. */
const IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
])

/**
 * An image becomes an `image` block and a PDF a `document` block, each with
 * its bytes as a base64 source. A document carries the file name as its
 * `title`, so the model can tell two files apart. Any other type is refused
 * here, before the call, because the API would refuse it anyway with a less
 * useful message.
 */
function mediaBlock(part: RenderedMedia): OpaqueContent {
  const source = { type: 'base64', media_type: part.mediaType, data: part.data }
  if (IMAGE_TYPES.has(part.mediaType)) return { type: 'image', source }
  if (part.mediaType === 'application/pdf') {
    return {
      type: 'document',
      source,
      ...(part.name === undefined ? {} : { title: part.name }),
    }
  }
  throw new AssemblyError(
    'unsupported-media',
    `Anthropic takes JPEG, PNG, GIF and WebP images and PDF files, not ${part.mediaType}`,
  )
}

/** The `tools` parameter, in the order the host declared them. */
function toolParams(tools: readonly OfferedTool[]): readonly OpaqueContent[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
    // Written only when true, for the same reason `is_error` is: a key set to
    // `false` is still bytes.
    ...(tool.strict === true ? { strict: true } : {}),
  }))
}

/**
 * The `tool_choice` parameter.
 *
 * `disable_parallel_tool_use` is written only when true, for the same reason
 * `is_error` is: a key set to `false` is still bytes.
 */
function toolChoiceParam(choice: ToolChoice): OpaqueContent {
  switch (choice.kind) {
    case 'auto':
    case 'any':
      return {
        type: choice.kind,
        ...(choice.disableParallelToolUse === true ? { disable_parallel_tool_use: true } : {}),
      }
    case 'tool':
      return {
        type: 'tool',
        name: choice.name,
        ...(choice.disableParallelToolUse === true ? { disable_parallel_tool_use: true } : {}),
      }
    case 'none':
      return { type: 'none' }
    default:
      return unknownChoice(choice)
  }
}

function unknownChoice(choice: never): never {
  throw new TypeError(`unknown tool choice: ${JSON.stringify(choice)}`)
}

/**
 * Whether the step makes the model call a tool.
 *
 * The Messages API refuses a forced tool call while thinking is on. With
 * thinking on it accepts only `auto` and `none`. So a step that forces a call
 * goes out with thinking turned off, and every other step keeps adaptive
 * thinking.
 */
function forcesCall(choice: ToolChoice | undefined): boolean {
  return choice?.kind === 'any' || choice?.kind === 'tool'
}

/**
 * The `thinking` value that turns thinking off on this model.
 *
 * Claude Sonnet 5.5 refuses `disabled` with a 400 and turns thinking off with
 * `between_tools` instead. The model then does no thinking before it answers,
 * and the short notes it writes between tool calls come back as thinking
 * blocks. Every other model refuses `between_tools`, so it goes out for that
 * model alone.
 *
 * Both forms keep their limits, and the API names them in its 400 rather than
 * this function guessing a substitute. `between_tools` is refused at effort
 * `xhigh` or `max`. Claude Opus 5.5 and 5.6, Claude Sonnet 5.6
 * and the Fable and Mythos models cannot turn thinking off at all, so a step that asks for it there is refused.
 *
 * The id is matched anywhere in the string, so a platform prefix such as
 * `anthropic.` still finds it. `claude-sonnet-5-5` is never a prefix of an
 * earlier Sonnet's id, so `claude-sonnet-5` keeps `disabled`.
 */
function thinkingOff(model: string): OpaqueContent {
  return model.includes('claude-sonnet-5-5') ? { type: 'between_tools' } : { type: 'disabled' }
}

/**
 * Consecutive blocks with the same role merge into one message.
 *
 * The API takes alternating turns, and the transcript can hold two assistant
 * nodes in a row once tools exist. Merging is the shape the provider wants;
 * splitting would be a different conversation.
 */
function messages(blocks: readonly Block[]): readonly Message[] {
  const built: { role: MessageRole; content: (TextContent | OpaqueContent)[] }[] = []
  for (const block of blocks) {
    if (block.role === 'system') continue
    const role = messageRole(block)
    const last = built.at(-1)
    const message = last?.role === role ? last : { role, content: [] }
    if (message !== last) built.push(message)

    // Reasoning first. The provider expects the block ahead of the text it
    // produced, and a turn that reorders them is refused.
    const reasoning = reasoningContent(block)
    if (reasoning !== undefined) message.content.push(reasoning)
    for (const part of block.parts) message.content.push(contentBlock(part))

    // The flag arrives on a block; the provider wants it on a content block.
    // The last one this block produced is the end of what may be cached, which
    // is why merging blocks into one message costs nothing here — a later
    // block's content simply sits after the flagged one.
    const end = message.content.length - 1
    const tail = message.content[end]
    if (block.cacheBreakpoint === true && tail !== undefined) {
      message.content[end] = cached(tail)
    }
  }
  return built
}

/**
 * The system region, joined into one content block.
 *
 * A one-element array rather than a plain string, and always, even with no
 * cache flag on it. `cache_control` only goes on a content block, and the flag
 * moves between the system region and the end of the transcript from one step
 * to the next — a shape that changed along with it would rewrite the system
 * bytes for a reason that has nothing to do with the prompt.
 *
 * Text parts only. The policy never puts a call or a result in the system
 * region, and one appearing there would be a bug worth losing rather than
 * rendering into a prompt.
 */
function systemPrompt(
  blocks: readonly Block[],
): readonly (TextContent | OpaqueContent)[] | undefined {
  const system = blocks.filter((block) => block.role === 'system')
  const lines = system.flatMap((block) =>
    block.parts.filter((part) => part.kind === 'text').map((part) => part.text),
  )
  if (lines.length === 0) return undefined
  const joined: TextContent = { type: 'text', text: lines.join('\n\n') }
  return [system.some((block) => block.cacheBreakpoint === true) ? cached(joined) : joined]
}

/**
 * The request body, in a fixed key order.
 *
 * `JSON.stringify` writes keys in insertion order, so the order below *is* the
 * byte order, and `renderedHash` covers it. Optional fields are added only
 * when set — a key written as `null` is still a byte, and one written
 * conditionally keeps the hash stable for callers who never touch it.
 */
function body(input: RenderInput): Record<string, unknown> {
  const { modelSettings } = input
  const built: Record<string, unknown> = {
    model: input.model,
    max_tokens: modelSettings.maxOutputTokens,
  }

  const system = systemPrompt(input.blocks)
  if (system !== undefined) built['system'] = system

  built['messages'] = messages(input.blocks)

  // No key at all when the run offers none. An empty array is still bytes, and
  // it would change `renderedHash` for every host that has no tools.
  if (input.tools.length > 0) built['tools'] = toolParams(input.tools)
  // No key when the step said nothing, so a host that never sets a tool
  // choice keeps the bytes it had before the field existed.
  if (input.toolChoice !== undefined) built['tool_choice'] = toolChoiceParam(input.toolChoice)

  // Adaptive is the whole point: the model decides how much to think, and
  // `effort` is the dial. A token budget would be a number we invented. Two
  // things turn it off. A step that forces a tool call has to, because the API
  // refuses one while thinking is on. A step whose settings say `off` asked
  // to. How "off" is spelled depends on the model.
  const noThinking = forcesCall(input.toolChoice) || modelSettings.thinking === 'off'
  built['thinking'] = noThinking ? thinkingOff(input.model) : { type: 'adaptive' }
  // One object holds both the effort and the reply's format. Each key goes
  // in only when set, so a request with neither has no `output_config`.
  const outputConfig: Record<string, unknown> = {}
  if (modelSettings.effort !== undefined) outputConfig['effort'] = modelSettings.effort
  if (input.replySchema !== undefined) {
    outputConfig['format'] = { type: 'json_schema', schema: input.replySchema }
  }
  if (Object.keys(outputConfig).length > 0) built['output_config'] = outputConfig

  // Model settings go out only when the caller set one. The current Anthropic
  // models reject them outright, so writing a default here would break every
  // request to say nothing.
  if (modelSettings.temperature !== undefined) built['temperature'] = modelSettings.temperature
  if (modelSettings.topP !== undefined) built['top_p'] = modelSettings.topP
  if (modelSettings.stopSequences !== undefined && modelSettings.stopSequences.length > 0) {
    built['stop_sequences'] = [...modelSettings.stopSequences]
  }

  addProviderOptions(built, PROVIDER_ID, modelSettings, RESERVED, noThinking ? ['thinking'] : [])

  return built
}

/**
 * Turns the blocks an assembly policy chose into a request body for Anthropic's Messages API.
 *
 * @stable
 */
export const anthropicRenderer: Renderer = {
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
