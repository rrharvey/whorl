/**
 * A model that says what it is told to, and a renderer that turns blocks into
 * JSON — the same shape `@rharvey/whorl/eval`'s own `replay.test-support.ts`
 * builds, kept local rather than imported across a package boundary that is
 * closed on purpose (it is a `*.test-support.ts` file, so it never leaves
 * `packages/eval`'s own build).
 */

import { openConversation, type CommandContext } from '@rharvey/whorl/conversation'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId as toToolCallId,
  traceId,
  ulid,
  type RunId,
} from '@rharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import {
  inlineText,
  runTurn,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
  type AgentRunConfig,
  type Guardrail,
  type ModelSettings,
  type StepSettingsFunction,
  type FileInput,
} from '@rharvey/whorl/run'
import { storeFile } from '@rharvey/whorl/run/advanced'
import {
  toolRegistry,
  type EffectfulTool,
  type ReadOnlyTool,
  type ToolDeclaration,
  type ToolResult,
} from '@rharvey/whorl/tools'

export const TENANT = tenantId('acme')
export const SCOPE: ConversationScope = {
  tenantId: TENANT,
  conversationId: conversationId('conv_1'),
}
export const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
export const PRINCIPAL = principalId('usr_1')
export const MODEL_SETTINGS: ModelSettings = { maxOutputTokens: 64 }

export function context(): Omit<CommandContext, 'causedBy'> {
  return { traceId: traceId(`trace_${ulid()}`), initiator: 'user', principal: PRINCIPAL }
}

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
        // Left out of the JSON when unset, so every other test's bytes stay put.
        toolChoice: input.toolChoice,
      }),
    )
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body,
      modelSettings: input.modelSettings,
    }
  },
}

export interface ScriptedStep {
  readonly text: string
  readonly toolCalls?: readonly {
    readonly id: string
    readonly name: string
    readonly args: Record<string, unknown>
  }[]
}

const USAGE = {
  normalized: { inputTokens: 10, outputTokens: 5 },
  provider: { input_tokens: 10, output_tokens: 5 },
}

/** A model that answers from a script, then plain text with no calls forever after. */
export function scriptedModel(script: readonly ScriptedStep[]): ModelAdapter {
  let step = 0
  return {
    providerId: 'fake',
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    async send(): Promise<ModelResponse> {
      const current = script[step]
      step += 1
      const text = current?.text ?? 'done'
      const calls = (current?.toolCalls ?? []).map((call) => ({
        toolCallId: toToolCallId(call.id),
        name: call.name,
        arguments: inlineText(JSON.stringify(call.args), ['tool-io'], 'application/json'),
      }))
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

/** One read-only tool, so a scripted turn can take a second step. */
export const CLOCK: ReadOnlyTool = {
  name: 'clock',
  description: 'reads the time',
  schemaVersion: '1',
  inputSchema: { type: 'object', properties: {} },
  effectful: false,
}

export function clockTools(answer = '"noon"'): {
  readonly registry: ReturnType<typeof toolRegistry>
  readonly calls: { calls: number }
} {
  const calls = { calls: 0 }
  const registry = toolRegistry([
    {
      declaration: CLOCK,
      // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
      run: async (): Promise<ToolResult> => {
        calls.calls += 1
        return { content: answer }
      },
    },
  ])
  return { registry, calls }
}

/**
 * A tool with no host handler, declared `clientSide` — the run suspends
 * rather than failing, waiting for a client to submit the result.
 */
export const APPROVE: ToolDeclaration = {
  name: 'approve',
  description: 'Waits for a human to click a button',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: true,
  honorsIdempotencyKey: false,
  clientSide: true,
}

/** An effectful tool — for proving a replay never runs one live. */
export const PAY: EffectfulTool = {
  name: 'pay',
  description: 'moves money',
  schemaVersion: '1',
  inputSchema: { type: 'object', properties: { amount: { type: 'number' } } },
  effectful: true,
  honorsIdempotencyKey: true,
}

export function payTools(): {
  readonly registry: ReturnType<typeof toolRegistry>
  readonly calls: { calls: number }
} {
  const calls = { calls: 0 }
  const registry = toolRegistry([
    {
      declaration: PAY,
      // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
      run: async (): Promise<ToolResult> => {
        calls.calls += 1
        return { content: 'paid' }
      },
    },
  ])
  return { registry, calls }
}

/** Opens the fixture conversation, sends one user message, and runs one turn. */
export async function recordTurn(
  driver: StorageDriver,
  adapter: ModelAdapter,
  text: string,
  options: {
    readonly tools?: ReturnType<typeof toolRegistry>
    readonly stepSettings?: StepSettingsFunction
    readonly slots?: AgentRunConfig['slots']
    readonly hooks?: AgentRunConfig['hooks']
    readonly slotBlockPosition?: 'before' | 'after'
    readonly skills?: AgentRunConfig['assembly']['skills']
    /** The clock every event of the turn is stamped with. */
    readonly now?: () => number
    readonly guardrail?: Guardrail
    /** The checks the turn runs, in order. */
    readonly guardrails?: readonly Guardrail[]
    /** The renderer the turn sends with. Left out, the turn uses `jsonRenderer`. */
    readonly renderer?: Renderer
    /** Records the turn as a run beneath this one. */
    readonly parentRunId?: RunId
    /** Files sent with the message, stored as blobs. */
    readonly files?: readonly FileInput[]
    /** The agent the run names. The conversation is never bound to it. */
    readonly agent?: string
  } = {},
): Promise<RunId> {
  const conversation = await openConversation(driver, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    principal: PRINCIPAL,
  })
  const files = await Promise.all(
    (options.files ?? []).map((file) => storeFile(driver, SCOPE, file, ['user-content'])),
  )
  const asked = await conversation.appendMessage({
    ...context(),
    expectedHeadNodeId: conversation.head,
    role: 'user',
    parts: [inlineText(text), ...files],
  })
  if (!asked.ok) throw new Error(`fixture message did not land: ${asked.reason}`)

  const result = await runTurn({
    driver,
    conversation,
    ...(options.agent === undefined ? {} : { agent: options.agent }),
    context: { ...context(), initiator: 'system', causedBy: asked.eventId },
    renderer: options.renderer ?? jsonRenderer,
    adapter,
    model: 'fake-model',
    modelSettings: MODEL_SETTINGS,
    assembly: {
      budgetLimit: 100_000,
      systemPrompt: { text: 'be terse', version: 'fixture@1' },
      ...(options.slotBlockPosition === undefined
        ? {}
        : { slotBlockPosition: options.slotBlockPosition }),
      ...(options.skills === undefined ? {} : { skills: options.skills }),
    },
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(options.stepSettings === undefined ? {} : { stepSettings: options.stepSettings }),
    ...(options.slots === undefined ? {} : { slots: options.slots }),
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.guardrail === undefined ? {} : { guardrail: options.guardrail }),
    ...(options.guardrails === undefined ? {} : { guardrails: options.guardrails }),
    ...(options.parentRunId === undefined ? {} : { parentRunId: options.parentRunId }),
  })
  return result.runId
}
