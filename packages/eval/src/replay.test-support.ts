/**
 * The pieces a replay test needs that are not worth building twice: a model
 * that says what it is told to, a renderer that turns blocks into JSON, and a
 * recorded run to replay.
 *
 * The model is written out here rather than borrowed from `@rharvey/whorl-run`,
 * whose own scripted adapter is deliberately not part of its public surface.
 * The interface is two members wide, so a local one costs less than reaching
 * across a package boundary that was closed on purpose.
 */

import { openConversation, type ToolCall } from '@rharvey/whorl-conversation'
import {
  conversationId as toConversationId,
  principalId,
  tenantId as toTenantId,
  toolCallId as toToolCallId,
  traceId,
} from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'
import {
  inlineText,
  proposalHookRegistry,
  runTurn,
  type ModelAdapter,
  type ModelResponse,
  type ProposalHook,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
  type SamplingParams,
  type TurnResult,
} from '@rharvey/whorl-run'
import {
  ToolError,
  toolRegistry,
  type EffectfulTool,
  type ReadOnlyEvalSpec,
  type ReadOnlyTool,
  type ToolRegistry,
  type ToolResult,
} from '@rharvey/whorl-tools'
import type { CommandContext } from '@rharvey/whorl-conversation'

export const TENANT = toTenantId('acme')
export const SOURCE_SCOPE: ConversationScope = {
  tenantId: TENANT,
  conversationId: toConversationId('conv_source'),
}
export const REPLAY_SCOPE: ConversationScope = {
  tenantId: TENANT,
  conversationId: toConversationId('conv_replay'),
}

/** Any 32 bytes will do; nothing in these tests reads a dropped secret's hash back. */
export const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

export const CONTEXT: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'system',
  principal: principalId('usr_1'),
}

export const SAMPLING: SamplingParams = { maxOutputTokens: 64 }

export const NOW = (): number => 1_770_000_000_000

/** One turn of what the model says: some text, and the calls it asks for. */
export interface ScriptedStep {
  readonly text: string
  readonly toolCalls?: readonly ScriptedCall[]
}

export interface ScriptedCall {
  readonly id: string
  readonly name: string
  readonly args: Record<string, unknown>
}

const USAGE = {
  normalized: { inputTokens: 10, outputTokens: 5 },
  provider: { input_tokens: 10, output_tokens: 5 },
}

/**
 * A model that answers from a script.
 *
 * Past the end of the script it answers with plain text and no calls, which
 * ends the run. A script that repeated its last entry would ask for the same
 * tool forever and stop only at the step limit.
 */
export function scriptedModel(script: readonly ScriptedStep[]): ModelAdapter {
  let step = 0
  return {
    providerId: 'fake',
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    async send(): Promise<ModelResponse> {
      const current = script[step]
      step += 1
      const text = current?.text ?? 'done'
      const calls = (current?.toolCalls ?? []).map(toCall)
      return {
        parts: [inlineText(text, ['model-output'])],
        deltaCount: 1,
        ...(calls.length === 0 ? {} : { toolCalls: calls }),
        stopReason: calls.length === 0 ? 'end' : 'tool-use',
        usage: USAGE,
      }
    },
  }
}

function toCall(call: ScriptedCall): ToolCall {
  return {
    toolCallId: toToolCallId(call.id),
    name: call.name,
    arguments: inlineText(JSON.stringify(call.args), ['tool-io'], 'application/json'),
  }
}

/** A renderer with nothing in it but JSON. The loop only asks that bytes come out. */
export const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const body = new TextEncoder().encode(
      JSON.stringify({
        model: input.model,
        blocks: input.blocks.map((block) => ({
          role: block.role,
          text: block.parts
            .map((part) => (part.kind === 'text' || part.kind === 'data' ? part.text : part.kind))
            .join(''),
        })),
        tools: input.tools.map((tool) => tool.name),
      }),
    )
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body,
      sampling: input.sampling,
    }
  },
}

/** The two tools every test here offers: one that reads, one that changes the world. */
export const SEARCH: ReadOnlyTool = {
  name: 'search',
  description: 'finds things',
  schemaVersion: '1',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  effectful: false,
}

export const PAY: EffectfulTool = {
  name: 'pay',
  description: 'moves money',
  schemaVersion: '1',
  inputSchema: { type: 'object', properties: { amount: { type: 'number' } } },
  effectful: true,
  honorsIdempotencyKey: true,
}

/**
 * Handlers that answer, and count how often they were asked.
 *
 * A replay is handed this registry for its declarations only, so `calls` staying
 * at zero through a replay is the assertion that no tool ran.
 */
export function countingTools(): {
  readonly registry: ToolRegistry
  readonly calls: string[]
} {
  const calls: string[] = []
  const answering = (name: string, answer: string) => ({
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    run: async (): Promise<ToolResult> => {
      calls.push(name)
      return { content: answer }
    },
  })
  return {
    registry: toolRegistry([
      { declaration: SEARCH, ...answering('search', 'two hits') },
      { declaration: PAY, ...answering('pay', 'paid') },
    ]),
    calls,
  }
}

/** What `search`'s author would write down: the query is the call, the request id is noise. */
export const SEARCH_SPEC: ReadOnlyEvalSpec = {
  identityFields: ['query'],
  incidentalFields: ['requestId'],
  allowPositionalMatch: false,
  safeToReplayLive: false,
  defaultMissPolicy: 'fail',
}

/**
 * The same tools, with `search`'s eval spec registered beside its handler —
 * which is where a host is told to put one.
 */
export function specifiedTools(): ToolRegistry {
  return toolRegistry([
    {
      declaration: SEARCH,
      evalSpec: SEARCH_SPEC,
      // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
      run: async (): Promise<ToolResult> => ({ content: 'two hits' }),
    },
  ])
}

/**
 * Handlers that record being entered and then throw.
 *
 * `entered` staying empty through a replay says no handler was reached at all —
 * not merely that no handler's answer was used. The throw is the second half of
 * the same claim: a handler that somehow ran would turn its call into a
 * failure, which is visible on the log even if nothing read `entered`.
 */
export function explodingTools(): {
  readonly registry: ToolRegistry
  readonly entered: string[]
} {
  const entered: string[] = []
  const explode = (name: string) => (): never => {
    entered.push(name)
    throw new Error(`a replay reached the real ${name} handler`)
  }
  return {
    registry: toolRegistry([
      { declaration: SEARCH, run: explode('search') },
      { declaration: PAY, run: explode('pay') },
    ]),
    entered,
  }
}

/** A registry whose `search` throws, so a recording made with it holds a failed call. */
export function failingTools(): ToolRegistry {
  return toolRegistry([
    {
      declaration: SEARCH,
      // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
      run: async (): Promise<ToolResult> => {
        throw new ToolError('timeout', 'the index did not answer in time', { retriable: true })
      },
    },
  ])
}

/** What the hook below pins into the slot, and what the recorded prompt then held. */
export const TICKET_TEXT = 'ticket whorl-42: fix the flaky test'

/**
 * Records a run whose prompt held a slot, put there the way a real one is: a
 * pre-assembly hook pins it before the first step decides.
 *
 * The slot's member lives on the source conversation's own stream, which is the
 * whole point — a replay copies the message path and nothing else, so this is a
 * run whose prompt a replay could not rebuild.
 */
export async function recordSlotRun(
  driver: StorageDriver,
  script: readonly ScriptedStep[],
  options: { readonly pin?: boolean } = {},
): Promise<TurnResult> {
  const pinTicket: ProposalHook = {
    id: 'ticket-retrieval',
    version: 'test@1',
    async run(ctx) {
      if (ctx.stepIndex !== 0) return
      await ctx.propose({
        op: 'state.set',
        slot: 'ticket',
        scope: 'conversation',
        initiator: 'system',
        member: { kind: 'value', value: inlineText(TICKET_TEXT) },
      })
    },
  }

  const conversation = await openConversation(driver, SOURCE_SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: NOW,
  })
  const sent = await conversation.appendMessage({
    ...CONTEXT,
    initiator: 'user',
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('what is the ticket about')],
  })
  if (!sent.ok) throw new Error('the test could not seed its conversation')
  try {
    return await runTurn({
      driver,
      conversation,
      context: { ...CONTEXT, causedBy: sent.eventId },
      renderer: jsonRenderer,
      adapter: scriptedModel(script),
      model: 'fake-1',
      sampling: SAMPLING,
      assembly: { budgetLimit: 100_000 },
      slots: {
        declarations: [
          {
            name: 'ticket',
            shape: 'register',
            member: 'value',
            scope: 'conversation',
            addBy: ['system'],
            removeBy: ['system'],
            onRemoved: 'silent',
          },
        ],
      },
      // Left out to record the other case: a slot declared and never filled,
      // whose prompt has nothing a replay would have to rebuild.
      ...(options.pin === false ? {} : { hooks: proposalHookRegistry([pinTicket]) }),
      now: NOW,
    })
  } finally {
    await conversation.close()
  }
}

/**
 * Records a run the ordinary way — real handlers, real tools, no shim — so
 * there is something to replay.
 */
export async function recordRun(
  driver: StorageDriver,
  script: readonly ScriptedStep[],
  registry: ToolRegistry,
  options: { readonly scope?: ConversationScope; readonly text?: string } = {},
): Promise<TurnResult> {
  const conversation = await openConversation(driver, options.scope ?? SOURCE_SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: NOW,
  })
  const sent = await conversation.appendMessage({
    ...CONTEXT,
    initiator: 'user',
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText(options.text ?? 'find me something')],
  })
  if (!sent.ok) throw new Error('the test could not seed its conversation')
  try {
    return await runTurn({
      driver,
      conversation,
      context: { ...CONTEXT, causedBy: sent.eventId },
      renderer: jsonRenderer,
      adapter: scriptedModel(script),
      model: 'fake-1',
      sampling: SAMPLING,
      assembly: { budgetLimit: 100_000, tools: registry.declarations },
      tools: registry,
      now: NOW,
    })
  } finally {
    await conversation.close()
  }
}
