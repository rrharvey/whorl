/**
 * The two content rules the framework applies as an event is written.
 *
 * This is the first emitter in the system, so it is where "the framework applies
 * tags at emit" (`packages/events/src/tags.ts`) stops being a promise. Both
 * rules are cheap, and neither can be applied later — an event is never edited,
 * so an untagged part stays untagged and a secret that reached disk stays on it.
 */

import type { ContentPart, ContentTag } from '@rharvey/whorl-events'
import type { MessageNode, MessageRole } from './node.js'

/** What a part is, when the caller did not say. */
const IMPLIED: Record<MessageRole, ContentTag> = {
  user: 'user-content',
  assistant: 'model-output',
  // System prompts and scaffolding, which is what `internal` covers.
  system: 'internal',
  tool: 'tool-io',
}

/**
 * Tags an untagged part, and drops a secret one.
 *
 * A tag the caller set is never removed. Hosts may be stricter than the
 * framework and never looser, so a part that arrives already tagged is left
 * exactly as it came.
 */
export function tagAtEmit(part: ContentPart, implied: ContentTag): ContentPart {
  const tags = part.tags.length === 0 ? [implied] : part.tags
  if (!tags.includes('secret')) {
    return part.tags.length === 0 ? { ...part, tags } : part
  }
  // The event still records honestly that something credential-shaped was here.
  // The size and the hash survive as proof; the value never enters the log.
  return {
    kind: 'dropped',
    mediaType: part.mediaType,
    bytes: part.bytes,
    hash: part.hash,
    tags,
  }
}

/** Runs {@link tagAtEmit} over every part of a node, reasoning block included. */
export function tagNodeAtEmit(node: MessageNode): MessageNode {
  const implied = IMPLIED[node.role]
  const tagged: MessageNode = { ...node, parts: node.parts.map((part) => tagAtEmit(part, implied)) }
  if (node.reasoning === undefined) return tagged
  // Reasoning is `internal` whatever the role, because it is never the answer
  // the user was shown.
  return {
    ...tagged,
    reasoning: { ...node.reasoning, block: tagAtEmit(node.reasoning.block, 'internal') },
  }
}
