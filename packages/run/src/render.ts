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

import type { NodeId, ToolCallId } from '@rharvey/whorl-events'
import type { ProviderReasoning } from '@rharvey/whorl-conversation'

/**
 * How much thinking to spend, named the same way at every provider.
 *
 * Five levels rather than three, because that is what Anthropic's
 * `output_config.effort` takes and a framework vocabulary narrower than the
 * provider's would make two of them unreachable.
 */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * Sampling knobs, recorded on `context.assembled` as explainability inputs and
 * carried into the request body. Every one of them changes the bytes, so every
 * one of them is part of the recipe.
 */
export interface SamplingParams {
  readonly maxOutputTokens: number
  readonly temperature?: number
  readonly topP?: number
  readonly stopSequences?: readonly string[]
  readonly effort?: Effort
}

/**
 * One part of a block, after the decide pass has resolved it.
 *
 * Text only for now. `default-assembly-policy.md` says binary `ref` content is
 * handed to the renderer rather than inlined, which is a second variant — and
 * resolving a `ref` at all needs the resolver machinery that arrives with
 * slots. Until then, a `ref` part fails the step instead of being rendered as
 * something that only looks like the content.
 */
export interface RenderedText {
  readonly kind: 'text'
  readonly text: string
}

/** A call the assistant asked for, on its way back out to the provider. */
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

/** A tool's answer, paired back to the call it answers. */
export interface RenderedToolResult {
  readonly kind: 'tool-result'
  readonly toolCallId: ToolCallId
  readonly content: string
  readonly isError: boolean
}

/**
 * State shown to the model as data it should read but not obey.
 *
 * Slot content can be written by a user or pulled from a file, so rendering
 * it as plain text would let whatever it says pass for instructions. Each
 * provider's renderer wraps a `data` part in that provider's marking for
 * untrusted content — for Anthropic, an XML element. `source` names where
 * the data came from (the slot name), so the marking can say it.
 */
export interface RenderedData {
  readonly kind: 'data'
  readonly source: string
  readonly text: string
}

export type RenderedPart = RenderedText | RenderedToolCall | RenderedToolResult | RenderedData

/**
 * The `default` arm of a switch over {@link RenderedPart}.
 *
 * The `never` parameter is what makes adding a new variant a compile error
 * in every switch that forgot it, rather than a runtime surprise found by
 * whoever was unlucky. It also gives those switches the fallthrough return that
 * `consistent-return` asks for.
 */
export function unknownPart(part: never): never {
  throw new TypeError(`unknown rendered part: ${JSON.stringify(part)}`)
}

export type BlockRole = 'system' | 'user' | 'assistant' | 'tool'

/**
 * What the decide pass hands the render pass.
 *
 * A block is not a message. The system prompt and the slot block are blocks
 * with no node behind them, and one node can only ever become one block.
 */
export interface Block {
  readonly role: BlockRole
  readonly parts: readonly RenderedPart[]
  /** Absent on the system prompt and the slot block, which came from no node. */
  readonly nodeId?: NodeId
  /** Carried only when the block's provider matches the one being rendered for. */
  readonly reasoning?: ProviderReasoning
  /**
   * Set on the last block the next step will render identically, so the
   * renderer can tell the provider to cache everything up to and including it.
   * At most one block in the list carries it.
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
 * Everything here is bytes: the renderer writes all three fields into the
 * payload, so all three are covered by `renderedHash` — and all three are what
 * `context.assembled` states when it records the tools. The rest never reaches
 * the provider — the effect flags on the declaration, and the matching fields
 * and miss policies in the opt-in eval spec beside it — so it belongs to
 * `@rharvey/whorl-tools` and not here.
 */
export interface OfferedTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/** Everything a renderer needs, and nothing that would let it call anyone. */
export interface RenderInput {
  readonly model: string
  readonly blocks: readonly Block[]
  readonly sampling: SamplingParams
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
}

export interface ProviderRequest {
  readonly providerId: string
  readonly model: string
  readonly rendererVersion: string
  /** The exact bytes sent. `renderedHash` covers these and nothing else. */
  readonly body: Uint8Array
  readonly sampling: SamplingParams
}

/**
 * Pure, and it stays pure. No clock, no entropy, no network, no environment —
 * everything that varies arrives in {@link RenderInput}, which is what makes
 * re-rendering a historical request a function call.
 */
export interface Renderer {
  readonly providerId: string
  /** Lands on `context.assembled` as `rendererVersion`. Bump it for any byte-visible change. */
  readonly version: string
  render(input: RenderInput): ProviderRequest
}
