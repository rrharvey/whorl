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

import type { NodeId } from '@rharvey/whorl-events'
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

export type RenderedPart = RenderedText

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
}

/** Everything a renderer needs, and nothing that would let it call anyone. */
export interface RenderInput {
  readonly model: string
  readonly blocks: readonly Block[]
  readonly sampling: SamplingParams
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
