/**
 * The pieces a replay test needs that are not worth building twice: a model
 * that says what it is told to, a renderer that turns blocks into JSON, and a
 * recorded run to replay.
 *
 * The model is written out here rather than borrowed from `@rharvey/whorl/run`,
 * whose own scripted adapter is deliberately not part of its public surface.
 * The interface is two members wide, so a local one costs less than reaching
 * across a package boundary that was closed on purpose.
 */

import { openConversation, type CalledSkill, type ToolCall } from '../conversation/index.js'
import {
  conversationId as toConversationId,
  principalId,
  tenantId as toTenantId,
  toolCallId as toToolCallId,
  traceId,
  type ContentPart,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import {
  inlineText,
  runTurn,
  type ModelAdapter,
  type ModelResponse,
  type ProposalHook,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
  type ModelSettings,
  type StepSettingsFunction,
  type TurnResult,
} from '../run/index.js'
import { proposalHookRegistry } from '../run/hook.js'
import type { SlotDeclaration } from '../slots/index.js'
import {
  toolRegistry,
  type EffectfulTool,
  type ReadOnlyEvalSpec,
  type ReadOnlyTool,
  type ToolRegistry,
  type ToolResult,
} from '../tools/index.js'
import { ToolError } from '../tools/execute.js'
import type { CommandContext } from '../conversation/index.js'
import type { RetentionBasis } from './case.js'
import type { DatasetStore } from './dataset-store.js'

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

export const MODEL_SETTINGS: ModelSettings = { maxOutputTokens: 64 }

export const NOW = (): number => 1_770_000_000_000

export const DATASET_ID = 'ds_regression'

/**
 * What a host asserts when it captures. The kind is the host's own word for it —
 * nothing in the framework reads it — and `survivesSourceErasure` is the one
 * field anything ever compares against.
 */
export const BASIS: RetentionBasis = {
  kind: 'consent',
  statement: 'the account holder agreed to their transcripts being kept for evaluation',
  reference: 'consent/2026-01-11',
  assertedBy: principalId('usr_ops'),
  assertedAt: 1_770_000_000_000,
  survivesSourceErasure: false,
}

/**
 * The other answer, and the one the whole comparison turns on: a host claiming
 * this copy outlives erasure of what it was copied from. A case captured under
 * it records the date its source went and keeps its content.
 */
export const SURVIVING_BASIS: RetentionBasis = {
  kind: 'synthetic',
  statement: 'rewritten by hand from a template, holding nothing of the original account',
  assertedBy: principalId('usr_ops'),
  assertedAt: 1_770_000_000_000,
  survivesSourceErasure: true,
}

/** A dataset in the tenant every test here uses. */
export async function newDataset(store: DatasetStore): Promise<string> {
  await store.createDataset({ datasetId: DATASET_ID, tenantId: TENANT, createdAt: NOW() })
  return DATASET_ID
}

/** One turn of what the model says: some text, and the calls it asks for. */
export interface ScriptedStep {
  readonly text: string
  readonly toolCalls?: readonly ScriptedCall[]
  /** Wins over `text`. For an answer that is not words in the event — a blob reference, say. */
  readonly parts?: readonly ContentPart[]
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
        parts: current?.parts ?? [inlineText(text, ['model-output'])],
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
 * The slot the recording declares. Exported because a case-driven replay is
 * given its declarations by the caller rather than by the case, so a test
 * replaying that recording has to hand over the same one.
 */
export const TICKET_SLOT: SlotDeclaration = {
  name: 'ticket',
  shape: 'register',
  member: 'value',
  scope: 'conversation',
  addBy: ['system'],
  removeBy: ['system'],
  onRemoved: 'silent',
}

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
  options: {
    readonly pin?: boolean
    readonly tools?: ToolRegistry
    /** Push the recipe's restated fields into blobs past this many bytes. */
    readonly blobStatementsOver?: number
    /** Which step the hook pins at. Past 0 the recorded slot block changes mid-run. */
    readonly pinAtStep?: number
    /**
     * Text the hook appends to the path before the first step assembles, the way
     * a retrieval hook puts what it found where the model will read it. The run
     * then assembles against that message rather than against the user's.
     */
    readonly announce?: string
  } = {},
): Promise<TurnResult> {
  const pinTicket: ProposalHook = {
    id: 'ticket-retrieval',
    version: 'test@1',
    async run(ctx) {
      if (ctx.stepIndex !== (options.pinAtStep ?? 0)) return
      if (options.announce !== undefined) {
        await ctx.appendMessage({ role: 'system', parts: [inlineText(options.announce)] })
      }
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
      modelSettings: MODEL_SETTINGS,
      assembly: {
        budgetLimit: 100_000,
        ...(options.tools === undefined ? {} : { tools: options.tools.declarations }),
      },
      ...(options.tools === undefined ? {} : { tools: options.tools }),
      slots: { declarations: [TICKET_SLOT] },
      // Left out to record the other case: a slot declared and never filled,
      // whose prompt has nothing a replay would have to rebuild.
      ...(options.pin === false ? {} : { hooks: proposalHookRegistry([pinTicket]) }),
      ...(options.blobStatementsOver === undefined
        ? {}
        : { blobStatementsOver: options.blobStatementsOver }),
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
/** A skill called with a message, as the message stores it. */
export const STORM_CALLED: CalledSkill = {
  name: 'storm-safety',
  version: '1',
  content: inlineText('Lead with the warning.', ['internal']),
}

export async function recordRun(
  driver: StorageDriver,
  script: readonly ScriptedStep[],
  registry: ToolRegistry,
  options: {
    readonly scope?: ConversationScope
    readonly text?: string
    /** Skills the recorded question calls. */
    readonly skills?: readonly CalledSkill[]
    /** How many steps the run may take. Set to 1 with a script that asks for a tool to record a failure. */
    readonly maxSteps?: number
    /** Per-step model, its settings and tool choice for the recording. */
    readonly stepSettings?: StepSettingsFunction
  } = {},
): Promise<TurnResult> {
  const conversation = await openConversation(driver, options.scope ?? SOURCE_SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: NOW,
  })
  // At the current head rather than at nothing, so a second recording can go
  // into a conversation that already holds one.
  const sent = await conversation.appendMessage({
    ...CONTEXT,
    initiator: 'user',
    expectedHeadNodeId: conversation.head,
    role: 'user',
    parts: [inlineText(options.text ?? 'find me something')],
    ...(options.skills === undefined ? {} : { skills: options.skills }),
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
      modelSettings: MODEL_SETTINGS,
      ...(options.stepSettings === undefined ? {} : { stepSettings: options.stepSettings }),
      assembly: {
        budgetLimit: 100_000,
        tools: registry.declarations,
        ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
      },
      tools: registry,
      now: NOW,
    })
  } finally {
    await conversation.close()
  }
}
