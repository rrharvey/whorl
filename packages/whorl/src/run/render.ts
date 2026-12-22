/**
 * The renderer: blocks in, provider bytes out.
 *
 * The renderer and the model adapter are two types on purpose. A reconstructor
 * has to rebuild the exact bytes a historical run sent, using no API key and no
 * network, and then hash them and compare. If `render` were a method on the
 * adapter, rebuilding those bytes would mean constructing a client for a
 * provider nobody is about to call.
 *
 * The recipe already says so. `context.assembled` records `rendererVersion` and
 * records no adapter version, because the adapter's behaviour never enters the
 * payload.
 */

import type { NodeId, ToolCallId } from '../events/index.js'
import type { ProviderReasoning } from '../conversation/index.js'
import type { SlotTrust } from '../slots/index.js'

/**
 * How much thinking to spend, named the same way at every provider.
 *
 * Six levels, because each is one that some provider's models take, and a
 * shorter list would put the rest out of reach. No model takes all six. One
 * that is asked for a level it lacks refuses the request, and its error names
 * the levels it takes. `low` to `high` work almost everywhere, `xhigh` and
 * `max` on newer large models, and `minimal` on some small, fast ones.
 *
 * @stable
 */
export type Effort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * Model settings, recorded on `context.assembled` as explainability inputs and
 * carried into the request body. Every one of them changes the bytes, so every
 * one of them is part of the recipe.
 *
 * @stable
 */
export interface ModelSettings {
  readonly maxOutputTokens: number
  readonly temperature?: number
  readonly topP?: number
  readonly stopSequences?: readonly string[]
  readonly effort?: Effort
  /**
   * `off` asks the model not to think before it answers. Left out, each
   * renderer applies its own default, and says what it is.
   *
   * A short step is where this matters. A step with a small output ceiling can
   * spend that ceiling thinking and stop before it writes any text, and a
   * larger ceiling only makes that rarer and dearer. `effort` still applies
   * with thinking off, because it also shapes how long the answer runs.
   */
  readonly thinking?: 'off'
  /**
   * Settings only one provider has, keyed by provider id, such as
   * `{ openai: { text: { verbosity: 'low' } } }`. Inside, the names and values
   * are the provider's own, and the renderer adds them to the request body.
   *
   * A renderer reads only its own provider's options, so one block of settings
   * can serve steps on different providers. An option that names something
   * Whorl controls, such as the messages or a setting above, fails the step
   * before any call. The provider judges everything else.
   *
   * They are recorded in the log as they are written here, so never put a
   * credential in one.
   */
  readonly providerOptions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/**
 * One part of a block, after the decide pass has resolved it.
 *
 * This variant holds text. A `ref` part that no resolver turned into content
 * fails the step. Rendering it as a placeholder would send the model something
 * that only looks like the content.
 *
 * @stable
 */
export interface RenderedText {
  readonly kind: 'text'
  readonly text: string
}

/**
 * A call the assistant asked for, on its way back out to the provider.
 *
 * @stable
 */
export interface RenderedToolCall {
  readonly kind: 'tool-call'
  readonly toolCallId: ToolCallId
  readonly name: string
  /**
   * The arguments as JSON text, exactly as the model produced them.
   *
   * Text, not a parsed object. Re-serializing a parse would reorder keys, and
   * `renderedHash` covers the bytes — so the round trip has to be the identity
   * function or reconstruction stops matching.
   */
  readonly arguments: string
}

/**
 * A tool's answer, paired back to the call it answers.
 *
 * @stable
 */
export interface RenderedToolResult {
  readonly kind: 'tool-result'
  readonly toolCallId: ToolCallId
  readonly content: string
  readonly isError: boolean
  /**
   * Images and files the tool returned, in order, sent with the result. Absent
   * when it returned none, so a result of text alone renders as it always has.
   */
  readonly media?: readonly RenderedMedia[]
}

/**
 * Slot content, already wrapped in the tag that marks it as data.
 *
 * Slot content can be written by a user or pulled from a file, so rendering it
 * as plain text would let whatever it says pass for instructions. The policy
 * wraps each member in a tag that names its source and says how far it is
 * trusted, and escapes anything in the content that would forge a tag.
 * `text` is the result, and a renderer sends it as it stands. So the text a
 * developer reads in the record and the dev tools is the text the model reads.
 *
 * `source` and `trust` repeat what the tag already says, for a renderer that
 * wants to send data through a different channel of its provider's API.
 * `source` is the member's key, or the slot's name for a member with none.
 * `trust` is `external` for content the host cannot vouch for and `host` for
 * content it wrote itself.
 *
 * @stable
 */
export interface RenderedData {
  readonly kind: 'data'
  readonly source: string
  readonly trust: SlotTrust
  readonly text: string
}

/**
 * An image or a file the model should see, with its bytes.
 *
 * The policy reads the bytes from the conversation's blob store before it
 * decides, so a renderer writes them into the request as they stand. Each
 * renderer writes its provider's own shape, and refuses a media type its
 * provider cannot take with an `AssemblyError` whose code is
 * `unsupported-media`, before any call goes out.
 *
 * Text files never arrive as this part. The policy sends them as text, which
 * every provider takes.
 *
 * @stable
 */
export interface RenderedMedia {
  readonly kind: 'media'
  /** Such as `image/png` or `application/pdf`. */
  readonly mediaType: string
  /** The file name, when the content arrived as a file. */
  readonly name?: string
  /** The bytes, base64-encoded. */
  readonly data: string
  /** The size of the bytes before encoding. */
  readonly bytes: number
}

/**
 * One piece of a rendered block: text, a tool call, a tool result, structured
 * data, or media.
 *
 * @stable
 */
export type RenderedPart =
  | RenderedText
  | RenderedToolCall
  | RenderedToolResult
  | RenderedData
  | RenderedMedia

/**
 * The stand-in byte count a media part adds to the budget, in place of its
 * base64 text.
 *
 * Providers charge for media by what it shows, never by its encoded length,
 * so counting the base64 would make one photo look larger than a long
 * conversation. An image counts as 6,400 bytes, which is 1,600 tokens at four
 * bytes a token, about what the providers charge for a full-size image. Any
 * other file, such as a PDF, counts a tenth of its size, and never less than
 * an image. Both are rough. The provider counts the real tokens and refuses a
 * request that is too large.
 *
 * @advanced
 */
export function mediaWeight(part: Pick<RenderedMedia, 'mediaType' | 'bytes'>): number {
  if (part.mediaType.startsWith('image/')) return IMAGE_WEIGHT
  return Math.max(IMAGE_WEIGHT, Math.ceil(part.bytes / 10))
}

const IMAGE_WEIGHT = 6_400

/**
 * The `default` arm of a switch over {@link RenderedPart}.
 *
 * The `never` parameter is what makes adding a new variant a compile error
 * in every switch that forgot it, rather than a runtime surprise found by
 * whoever was unlucky. It also gives those switches the fallthrough return that
 * `consistent-return` asks for.
 *
 * @advanced
 */
export function unknownPart(part: never): never {
  throw new TypeError(`unknown rendered part: ${JSON.stringify(part)}`)
}

/**
 * Who a block speaks as in the request sent to the model.
 *
 * @stable
 */
export type BlockRole = 'system' | 'user' | 'assistant' | 'tool'

/**
 * What the decide pass hands the render pass.
 *
 * A block is not a message. The system prompt and the slot block are blocks
 * with no node behind them, and one node can only ever become one block.
 *
 * @stable
 */
export interface Block {
  readonly role: BlockRole
  readonly parts: readonly RenderedPart[]
  /** Absent on the system prompt and the slot block, which came from no node. */
  readonly nodeId?: NodeId
  /** Carried only when the block's provider matches the one being rendered for. */
  readonly reasoning?: ProviderReasoning
  /**
   * Set on a block where the renderer should tell the provider to cache
   * everything up to and including it. The default policy sets it on at most
   * two blocks: the end of the slot block when that block renders first, and
   * the last block the next step should render identically. A renderer for a
   * provider that takes one marker keeps the last one.
   *
   * A flag on the block rather than a position in the list, because a position
   * does not survive rendering: a provider may merge several blocks into one
   * message and lift the system region out into a parameter of its own.
   */
  readonly cacheBreakpoint?: true
}

/**
 * The slice of a tool declaration that enters the request.
 *
 * Everything here is bytes: the renderer writes every field into the payload,
 * so every field is covered by `renderedHash`, and every field is what
 * `context.assembled` states when it records the tools. The rest never reaches
 * the provider — the effect flags on the declaration, and the matching fields
 * and miss policies in the opt-in eval spec beside it — so it belongs to
 * `@rharvey/whorl/tools` and not here.
 *
 * @stable
 */
export interface OfferedTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  /**
   * When true, the provider must make every call's arguments match
   * `inputSchema`. A renderer writes it only when true, and the record states
   * it only when true, so a tool that never asked states and sends the same
   * bytes it always did.
   */
  readonly strict?: boolean
}

/**
 * Whether the model may, must, or must not call a tool on this step.
 *
 * - `auto`: the model decides. This is what a request that says nothing gets.
 * - `any`: the model must call one of the offered tools, its pick.
 * - `tool`: the model must call the tool named here.
 * - `none`: the model must not call a tool, even though tools are offered.
 *
 * `disableParallelToolUse` asks for at most one call in the response. It is
 * not on `none`, because a step that may call nothing has nothing to limit.
 *
 * Every field changes the request bytes, so the loop records the whole value
 * on `context.assembled` as `toolChoice`.
 *
 * @stable
 */
export type ToolChoice =
  | { readonly kind: 'auto'; readonly disableParallelToolUse?: boolean }
  | { readonly kind: 'any'; readonly disableParallelToolUse?: boolean }
  | { readonly kind: 'tool'; readonly name: string; readonly disableParallelToolUse?: boolean }
  | { readonly kind: 'none' }

/**
 * Everything a renderer needs, and nothing that would let it call anyone.
 *
 * @stable
 */
export interface RenderInput {
  readonly model: string
  readonly blocks: readonly Block[]
  readonly modelSettings: ModelSettings
  /**
   * What the step allows the model to do with the tools. Absent means the host
   * said nothing, and a renderer then writes no tool-choice field at all. A
   * request that says nothing and a request that says `auto` out loud are
   * different bytes, so the two stay apart here.
   */
  readonly toolChoice?: ToolChoice
  /**
   * The tools the request offers, in the order the host declared them.
   *
   * Order is part of the bytes, so it is the host's to fix and not the
   * renderer's to sort. Empty means the request offers none, and a renderer
   * writes no `tools` key at all rather than an empty array — an empty array is
   * still bytes. A full `ToolDeclaration` satisfies the shape, which is what a
   * live turn passes; a reconstructor passes the `OfferedTool[]` it read off
   * the record.
   */
  readonly tools: readonly OfferedTool[]
  /**
   * The JSON Schema the step's reply must match. Absent means the reply is
   * free text, and a renderer writes no format field at all, so a request
   * with no schema keeps the bytes it had before the field existed.
   */
  readonly replySchema?: Readonly<Record<string, unknown>>
}

/**
 * The finished request for one model call: the exact bytes sent, plus the model
 * and settings they were built for.
 *
 * @stable
 */
export interface ProviderRequest {
  readonly providerId: string
  readonly model: string
  readonly rendererVersion: string
  /** The exact bytes sent. `renderedHash` covers these and nothing else. */
  readonly body: Uint8Array
  readonly modelSettings: ModelSettings
}

/**
 * Pure, and it stays pure. No clock, no entropy, no network, no environment —
 * everything that varies arrives in {@link RenderInput}, which is what makes
 * re-rendering a historical request a function call.
 *
 * @stable
 */
export interface Renderer {
  readonly providerId: string
  /** Lands on `context.assembled` as `rendererVersion`. Bump it for any byte-visible change. */
  readonly version: string
  render(input: RenderInput): ProviderRequest
}
