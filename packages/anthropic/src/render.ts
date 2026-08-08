/**
 * Blocks in, Messages API bytes out.
 *
 * Pure, and it has to stay that way. A reconstructor a year from now rebuilds
 * these exact bytes from `context.assembled` and compares the hash — with no
 * API key, no network, and no clock. Everything that varies arrives in
 * `RenderInput`.
 *
 * Two shapes here are Anthropic's rather than ours, and both are why the
 * renderer is a separate seam from the adapter:
 *
 * - **The system prompt is a top-level parameter, not a message.** That is the
 *   reason `default-assembly-policy.md` puts the slot block in the system
 *   region rather than after the transcript.
 * - **A reasoning block goes back verbatim, ahead of the text it belongs to.**
 *   The provider signed it and refuses a turn that edits it.
 */

import type { Block, ProviderRequest, RenderInput, Renderer } from '@rharvey/whorl-run'

export const PROVIDER_ID = 'anthropic'

/**
 * Lands on `context.assembled` as `rendererVersion`.
 *
 * Bump it for **any** change that moves a byte: a reordered key, a field that
 * starts or stops being written, a different default. The golden-hash test
 * exists so that cannot happen quietly.
 */
export const RENDERER_VERSION = 'anthropic/messages@1'

/** What the model is called when the caller does not say. */
export const DEFAULT_MODEL = 'claude-sonnet-5'

const UTF8 = new TextEncoder()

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
 * Messages API. Nothing produces one until stage 4.
 */
function messageRole(block: Block): MessageRole {
  return block.role === 'assistant' ? 'assistant' : 'user'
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
    for (const part of block.parts) message.content.push({ type: 'text', text: part.text })
  }
  return built
}

/** The system region, joined. Absent when the policy produced none. */
function systemPrompt(blocks: readonly Block[]): string | undefined {
  const lines = blocks
    .filter((block) => block.role === 'system')
    .flatMap((block) => block.parts.map((part) => part.text))
  return lines.length === 0 ? undefined : lines.join('\n\n')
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
  const { sampling } = input
  const built: Record<string, unknown> = {
    model: input.model,
    max_tokens: sampling.maxOutputTokens,
  }

  const system = systemPrompt(input.blocks)
  if (system !== undefined) built['system'] = system

  built['messages'] = messages(input.blocks)

  // Adaptive is the whole point: the model decides how much to think, and
  // `effort` is the dial. A token budget would be a number we invented.
  built['thinking'] = { type: 'adaptive' }
  if (sampling.effort !== undefined) built['output_config'] = { effort: sampling.effort }

  // Sampling knobs go out only when the caller set one. The current Anthropic
  // models reject them outright, so writing a default here would break every
  // request to say nothing.
  if (sampling.temperature !== undefined) built['temperature'] = sampling.temperature
  if (sampling.topP !== undefined) built['top_p'] = sampling.topP
  if (sampling.stopSequences !== undefined && sampling.stopSequences.length > 0) {
    built['stop_sequences'] = [...sampling.stopSequences]
  }

  return built
}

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
      sampling: input.sampling,
    }
  },
}
