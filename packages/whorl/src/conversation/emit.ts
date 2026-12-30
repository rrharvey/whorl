/**
 * The two content rules the framework applies as an event is written.
 *
 * This is the first emitter in the system, so it is where "the framework applies
 * tags at emit" (`packages/whorl/src/events/tags.ts`) stops being a promise. Both
 * rules are cheap, and neither can be applied later — an event is never edited,
 * so an untagged part stays untagged and a secret that reached disk stays on it.
 */

import type { ContentPart } from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import type { SecretHasher } from './content.js'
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
 * Replaces a secret with a tombstone, under the tags it will be recorded with.
 *
 * The event still records honestly that something credential-shaped was here.
 * The size and the hash survive as proof; the value never enters the log.
 *
 * The hash is keyed, because a plain hash of something short and predictable
 * is a way to recover it by guessing once the value itself is gone. Parts that
 * already carry a keyed hash are left alone: keying twice would produce
 * something nobody can check.
 */
function drop(
  part: ContentPart,
  tags: readonly ContentTag[],
  hashSecret: SecretHasher,
): ContentPart {
  return {
    kind: 'dropped',
    mediaType: part.mediaType,
    bytes: part.bytes,
    hash: part.hash.startsWith('hmac-') ? part.hash : hashSecret(part.hash),
    tags,
  }
}

/**
 * Tags an untagged part, and drops a secret one.
 *
 * A tag the caller set is never removed. Hosts may be stricter than the
 * framework and never looser, so a part that arrives already tagged is left
 * exactly as it came.
 *
 * @internal
 */
export function tagAtEmit(
  part: ContentPart,
  implied: ContentTag,
  hashSecret: SecretHasher,
): ContentPart {
  const tags = part.tags.length === 0 ? [implied] : part.tags
  if (!tags.includes('secret')) {
    return part.tags.length === 0 ? { ...part, tags } : part
  }
  return drop(part, tags, hashSecret)
}

/**
 * Drops a secret without tagging anything, for content going into an event
 * whose shape this package cannot see into.
 *
 * The tagging half of {@link tagAtEmit} needs to know what the content is, and
 * only the caller putting it in a payload knows that. Guessing here would put a
 * label on content that no tag currently claims, and no tags at all is what
 * every projection reads as "treat this as sensitive". So this half is offered
 * on its own: the part that must happen, without the part that would be a
 * guess.
 *
 * @internal
 */
export function dropSecretAtEmit(part: ContentPart, hashSecret: SecretHasher): ContentPart {
  return part.tags.includes('secret') ? drop(part, part.tags, hashSecret) : part
}

/**
 * Runs {@link tagAtEmit} over every part of a node: the body, the reasoning
 * block, the skills called with it, and the arguments of every tool call.
 *
 * Tool arguments go through the same door as everything else. Normally the
 * model should never be able to put a credential there — tools are meant to
 * pull secrets from host configuration when they run, not receive them from
 * the model — but "meant to" is not a guarantee. This tagging step is the
 * actual mechanism that catches one if it slips through and drops it before
 * it reaches the log.
 *
 * @internal
 */
export function tagNodeAtEmit(node: MessageNode, hashSecret: SecretHasher): MessageNode {
  const implied = IMPLIED[node.role]
  let tagged: MessageNode = {
    ...node,
    parts: node.parts.map((part) => tagAtEmit(part, implied, hashSecret)),
  }
  if (node.reasoning !== undefined) {
    // Reasoning is `internal` whatever the role, because it is never the answer
    // the user was shown.
    tagged = {
      ...tagged,
      reasoning: {
        ...node.reasoning,
        block: tagAtEmit(node.reasoning.block, 'internal', hashSecret),
      },
    }
  }
  if (node.skills !== undefined) {
    // The host's own instructions, which the person who called the skill has
    // not been shown.
    tagged = {
      ...tagged,
      skills: node.skills.map((skill) =>
        skill.content === undefined
          ? skill
          : { ...skill, content: tagAtEmit(skill.content, 'internal', hashSecret) },
      ),
    }
  }
  if (node.toolCalls === undefined) return tagged
  return {
    ...tagged,
    toolCalls: node.toolCalls.map((call) => ({
      ...call,
      arguments: tagAtEmit(call.arguments, 'tool-io', hashSecret),
    })),
  }
}
