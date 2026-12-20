/**
 * `MessageNode`, redacted for the client.
 *
 * `message.appended` carries the whole node (`packages/whorl/src/conversation/node.ts`),
 * and `ContentPart` shows up on it in three places: the message's own `parts`,
 * each tool call's `arguments`, and a provider-bound `reasoning.block`. All
 * three go through the same `projectContent`, so there is exactly one place
 * that decides what content a client may see.
 */

import type { NodeId, ToolCallId } from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import type {
  MessageNode,
  MessageRole,
  ProviderReasoning,
  ToolCall,
} from '../conversation/index.js'
import { DEFAULT_REVEAL_TAGS, projectContent, type ClientContent } from './content.js'

/**
 * A tool call on an assistant message, as a client receives it.
 *
 * @stable
 */
export interface ClientToolCall {
  readonly toolCallId: ToolCallId
  readonly name: string
  readonly arguments: ClientContent
}

/**
 * The model's reasoning block, as a client receives it.
 *
 * @stable
 */
export interface ClientProviderReasoning {
  readonly provider: string
  readonly block: ClientContent
}

/**
 * A message node as a client receives it, with content the client may not see already removed.
 *
 * @stable
 */
export interface ClientMessageNode {
  readonly nodeId: NodeId
  readonly parentNodeId?: NodeId
  readonly role: MessageRole
  readonly parts: readonly ClientContent[]
  readonly interrupted?: boolean
  readonly reasoning?: ClientProviderReasoning
  readonly toolCalls?: readonly ClientToolCall[]
  readonly toolCallId?: ToolCallId
  readonly isError?: boolean
  /** The call whose result wrote this answer, when no model did. Assistant nodes only. */
  readonly fromToolCall?: ToolCallId
}

function projectToolCall(call: ToolCall, revealTags: ReadonlySet<ContentTag>): ClientToolCall {
  return {
    toolCallId: call.toolCallId,
    name: call.name,
    arguments: projectContent(call.arguments, revealTags),
  }
}

function projectReasoning(
  reasoning: ProviderReasoning,
  revealTags: ReadonlySet<ContentTag>,
): ClientProviderReasoning {
  return { provider: reasoning.provider, block: projectContent(reasoning.block, revealTags) }
}

/**
 * Turns a stored message node into what a client may see. Content whose tags
 * are not in `revealTags` arrives redacted.
 *
 * @internal
 */
export function projectMessageNode(
  node: MessageNode,
  revealTags: ReadonlySet<ContentTag> = DEFAULT_REVEAL_TAGS,
): ClientMessageNode {
  return {
    nodeId: node.nodeId,
    ...(node.parentNodeId === undefined ? {} : { parentNodeId: node.parentNodeId }),
    role: node.role,
    parts: node.parts.map((part) => projectContent(part, revealTags)),
    ...(node.interrupted === undefined ? {} : { interrupted: node.interrupted }),
    ...(node.reasoning === undefined
      ? {}
      : { reasoning: projectReasoning(node.reasoning, revealTags) }),
    ...(node.toolCalls === undefined
      ? {}
      : { toolCalls: node.toolCalls.map((call) => projectToolCall(call, revealTags)) }),
    ...(node.toolCallId === undefined ? {} : { toolCallId: node.toolCallId }),
    ...(node.isError === undefined ? {} : { isError: node.isError }),
    ...(node.fromToolCall === undefined ? {} : { fromToolCall: node.fromToolCall }),
  }
}
