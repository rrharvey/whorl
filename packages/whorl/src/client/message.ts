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
  /**
   * The skill the person called with this message, by name. The message's
   * text is the skill's arguments. The instructions stay on the server.
   */
  readonly skill?: { readonly name: string }
  readonly interrupted?: boolean
  readonly reasoning?: ClientProviderReasoning
  readonly toolCalls?: readonly ClientToolCall[]
  readonly toolCallId?: ToolCallId
  readonly isError?: boolean
  /** The call whose result wrote this answer, when no model did. Assistant nodes only. */
  readonly fromToolCall?: ToolCallId
}

const ARGUMENT_TAG: ContentTag = 'tool-io'
const ARGUMENT_TAGS: ReadonlySet<ContentTag> = new Set([ARGUMENT_TAG])

/**
 * A call's arguments as a client may see them. They reach a client twice, on
 * `tool.call.requested` and on the assistant message, and both go through
 * here, so the two never disagree.
 *
 * A tool that shows its arguments shows the ones tagged `tool-io` and nothing
 * more restricted. A host that also tagged a call `internal` or `secret` meant
 * to withhold it, so any other tag the client may not see keeps it hidden.
 *
 * @internal
 */
export function projectArguments(
  call: Pick<ToolCall, 'name' | 'arguments'>,
  revealTags: ReadonlySet<ContentTag>,
  showArguments: ((toolName: string) => boolean) | undefined,
): ClientContent {
  const { tags } = call.arguments
  const shown =
    tags.includes(ARGUMENT_TAG) &&
    tags.every((tag) => tag === ARGUMENT_TAG || revealTags.has(tag)) &&
    showArguments?.(call.name) === true
  return projectContent(call.arguments, shown ? ARGUMENT_TAGS : revealTags)
}

function projectToolCall(
  call: ToolCall,
  revealTags: ReadonlySet<ContentTag>,
  showArguments: ((toolName: string) => boolean) | undefined,
): ClientToolCall {
  return {
    toolCallId: call.toolCallId,
    name: call.name,
    arguments: projectArguments(call, revealTags, showArguments),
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
 * are not in `revealTags` arrives redacted, except the arguments of a tool
 * `showArguments` answers `true` for.
 *
 * @internal
 */
export function projectMessageNode(
  node: MessageNode,
  revealTags: ReadonlySet<ContentTag> = DEFAULT_REVEAL_TAGS,
  showArguments?: (toolName: string) => boolean,
): ClientMessageNode {
  return {
    nodeId: node.nodeId,
    ...(node.parentNodeId === undefined ? {} : { parentNodeId: node.parentNodeId }),
    role: node.role,
    parts: node.parts.map((part) => projectContent(part, revealTags)),
    ...(node.skill === undefined ? {} : { skill: { name: node.skill.name } }),
    ...(node.interrupted === undefined ? {} : { interrupted: node.interrupted }),
    ...(node.reasoning === undefined
      ? {}
      : { reasoning: projectReasoning(node.reasoning, revealTags) }),
    ...(node.toolCalls === undefined
      ? {}
      : {
          toolCalls: node.toolCalls.map((call) => projectToolCall(call, revealTags, showArguments)),
        }),
    ...(node.toolCallId === undefined ? {} : { toolCallId: node.toolCallId }),
    ...(node.isError === undefined ? {} : { isError: node.isError }),
    ...(node.fromToolCall === undefined ? {} : { fromToolCall: node.fromToolCall }),
  }
}
