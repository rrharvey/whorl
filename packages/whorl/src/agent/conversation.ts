/**
 * A conversation with an agent in a few lines, for a script, a test or a
 * quick check.
 */

import {
  currentPath,
  openConversation,
  type ConversationWriter,
  type SecretHashKey,
} from '../conversation/index.js'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  ulid,
  type ConversationId,
  type RunId,
  type ToolCallId,
} from '../events/index.js'
import type { StorageDriver } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import {
  inlineText,
  resumeTurn,
  runTurn,
  UnknownSkillError,
  type FileInput,
  type ToolCallDecision,
  type TurnResult,
} from '../run/index.js'
import { storeFile } from '../run/media.js'
import type { ToolResult } from '../tools/index.js'
import type { ModelProvider } from '../run/index.js'
import { agentRunOptions, type AgentDefinition } from './definition.js'

/**
 * Where a conversation started with {@link startConversation} keeps its log, and who it speaks as.
 *
 * @stable
 */
export interface StartConversationOptions<HostContext = unknown> {
  /**
   * The value every tool, hook and guardrail reads as `host` on each turn of
   * this conversation. Required when the definition names a host context type.
   * Whorl never writes it to the log.
   */
  readonly hostContext?: HostContext
  /**
   * The storage driver. Defaults to an in-memory one that the conversation
   * closes with it, so nothing is written to disk.
   */
  readonly driver?: StorageDriver
  /**
   * The key for the keyed hashes Whorl keeps in place of content tagged
   * `secret`. Defaults to a random key that lives as long as the process. Pass
   * a real one with a driver whose log outlives the process.
   */
  readonly secretHashKey?: SecretHashKey
  /** The tenant the conversation belongs to. Defaults to `local`. */
  readonly tenant?: string
  /** Who sends the messages. Defaults to `user`. */
  readonly principal?: string
  /**
   * The conversation's id. Defaults to a new one. Pass the id of a
   * conversation already in the driver to continue it.
   */
  readonly conversationId?: string
}

/**
 * What one message to the agent came back with.
 *
 * @stable
 */
export interface AgentReply {
  /** The text of the answer. Empty when the run failed or paused for a client-side tool. */
  readonly text: string
  readonly runId: RunId
  /** The run's full result, which says why a run with no text ended. */
  readonly result: TurnResult
}

/**
 * What goes with a message beside its text.
 *
 * @stable
 */
export interface SendOptions {
  /**
   * Images and files for the model to see. A text file reaches the model as
   * text, in a `<file>` tag that names it. Any other type goes to the
   * provider as a file, and a provider that cannot take the type fails the
   * step with `unsupported-media` before any call goes out.
   */
  readonly files?: readonly FileInput[]
  /**
   * A skill to call with this message, by name. The model reads the skill's
   * instructions, then the text as its arguments. A name whose skill a person
   * may not call rejects with `UnknownSkillError`, and nothing is sent.
   */
  readonly skill?: string
}

/**
 * A conversation with one agent. Each `send` is one turn.
 *
 * @stable
 */
export interface AgentConversation {
  readonly conversationId: ConversationId
  /**
   * Sends the user's text, and any files with it, runs a turn, and answers
   * with its reply. Each file is stored in the conversation, and the model
   * sees it beside the text.
   */
  send(text: string, options?: SendOptions): Promise<AgentReply>
  /**
   * Answers a call to a client-side tool and carries the paused run on. Call
   * it when a reply's `result.status` is `'suspended'` and its `waitingFor`
   * is `'result'`, with the `runId` and `toolCallId` that result names.
   */
  answer(runId: RunId, toolCallId: ToolCallId, result: ToolResult): Promise<AgentReply>
  /**
   * Approves or declines a call that waits for approval and carries the
   * paused run on. Call it when a reply's `result.status` is `'suspended'`
   * and its `waitingFor` is `'approval'`. A yes runs the call.
   */
  decide(runId: RunId, toolCallId: ToolCallId, decision: ToolCallDecision): Promise<AgentReply>
  /** Closes the conversation, and the driver when the conversation opened it. */
  close(): Promise<void>
}

function randomKey(): SecretHashKey {
  const key = new Uint8Array(32)
  globalThis.crypto.getRandomValues(key)
  return { id: `scratch-${ulid()}`, key }
}

function textOf(writer: ConversationWriter, result: TurnResult): string {
  if (result.status !== 'completed') return ''
  const node = writer.tree.nodes.get(result.head)
  return (node?.parts ?? [])
    .map((part) => (part.kind === 'inline' && typeof part.data === 'string' ? part.data : ''))
    .join('')
}

/**
 * Starts a conversation with an agent and returns it, ready to send to.
 *
 * ```ts
 * const chat = await startConversation(weather, provider)
 * const reply = await chat.send('Is it raining in Lisbon?')
 * console.log(reply.text)
 * await chat.close()
 * ```
 *
 * It needs no files and no key: the log is in memory and the secret key is a
 * random one, unless the options give a driver and a key. Each `send` waits
 * for its turn to finish, so sends run one at a time, and a second `send`
 * continues the same conversation.
 *
 * @stable
 */
export async function startConversation<HostContext>(
  definition: AgentDefinition<HostContext>,
  provider: ModelProvider,
  ...rest: undefined extends HostContext
    ? [options?: StartConversationOptions<HostContext>]
    : [options: StartConversationOptions<HostContext> & { readonly hostContext: HostContext }]
): Promise<AgentConversation> {
  const options: StartConversationOptions<HostContext> = rest[0] ?? {}
  const ownsDriver = options.driver === undefined
  const driver = options.driver ?? new MemoryDriver()
  const tenant = tenantId(options.tenant ?? 'local')
  const principal = principalId(options.principal ?? 'user')
  const id = conversationId(options.conversationId ?? `conv_${ulid()}`)
  const writer = await openConversation(
    driver,
    { tenantId: tenant, conversationId: id },
    { principal, secretHashKey: options.secretHashKey ?? randomKey() },
  )
  const runOptions = {
    ...agentRunOptions(definition, provider),
    ...(options.hostContext === undefined ? {} : { hostContext: options.hostContext }),
  }

  return {
    conversationId: id,
    async send(text: string, sendOptions?: SendOptions): Promise<AgentReply> {
      const context = { traceId: traceId(`trace_${ulid()}`), initiator: 'user' as const, principal }
      const name = sendOptions?.skill
      if (name !== undefined && runOptions.callableSkills === undefined) {
        throw new UnknownSkillError(name)
      }
      const skill =
        name === undefined
          ? undefined
          : await runOptions.callableSkills?.call(name, currentPath(writer.tree))
      const files = await Promise.all(
        (sendOptions?.files ?? []).map((file) =>
          storeFile(driver, writer.scope, file, ['user-content']),
        ),
      )
      const asked = await writer.appendMessage({
        ...context,
        expectedHeadNodeId: writer.head,
        role: 'user',
        ...(skill === undefined ? {} : { skill }),
        parts: [
          ...(text === '' && (files.length > 0 || name !== undefined)
            ? []
            : [inlineText(text, ['user-content'])]),
          ...files,
        ],
      })
      if (!asked.ok) throw new Error(`the message was not appended: ${asked.reason}`)
      const result = await runTurn({
        ...runOptions,
        driver,
        conversation: writer,
        context: { ...context, initiator: 'system', causedBy: asked.eventId },
      })
      return { text: textOf(writer, result), runId: result.runId, result }
    },
    async answer(
      runId: RunId,
      toolCallId: ToolCallId,
      toolResult: ToolResult,
    ): Promise<AgentReply> {
      const result = await resumeTurn({
        ...runOptions,
        driver,
        conversation: writer,
        context: { traceId: traceId(`trace_${ulid()}`), initiator: 'user', principal },
        runId,
        toolCallId,
        result: toolResult,
      })
      return { text: textOf(writer, result), runId: result.runId, result }
    },
    async decide(
      runId: RunId,
      toolCallId: ToolCallId,
      decision: ToolCallDecision,
    ): Promise<AgentReply> {
      const result = await resumeTurn({
        ...runOptions,
        driver,
        conversation: writer,
        context: { traceId: traceId(`trace_${ulid()}`), initiator: 'user', principal },
        runId,
        toolCallId,
        decision,
      })
      return { text: textOf(writer, result), runId: result.runId, result }
    },
    async close(): Promise<void> {
      await writer.close()
      if (ownsDriver) await driver.close()
    },
  }
}
