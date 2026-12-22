/**
 * A fixed-shape turn through the real renderer: step 0 forces one named tool
 * on one model, and step 1 answers with no tools on another. The model is
 * scripted, so nothing here needs a key or a network.
 */

import {
  openConversation,
  pathTo,
  type CommandContext,
  type ConversationWriter,
} from '@rharvey/whorl/conversation'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type EventId,
} from '@rharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import {
  CONTEXT_ASSEMBLED,
  DEFAULT_POLICY,
  inlineText,
  isStated,
  readStatement,
  readStream,
  renderedHash,
  resolveConfig,
  runTurn,
  type ContextAssembledPayload,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type Restated,
  type StepSettingsFunction,
} from '@rharvey/whorl/run'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { toolRegistry, type ReadOnlyTool } from '@rharvey/whorl/tools'
import { afterEach, describe, expect, it } from 'vitest'
import { anthropicRenderer } from './render.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_steps'),
}
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const CONTEXT: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}
const NOW = 1_770_000_000_000

const ROUTE: ReadOnlyTool = {
  name: 'route',
  description: 'Pick which team handles the question',
  inputSchema: { type: 'object', properties: { team: { type: 'string' } } },
  schemaVersion: '1',
  effectful: false,
}

const USAGE = {
  normalized: { inputTokens: 10, outputTokens: 5 },
  provider: { input_tokens: 10, output_tokens: 5 },
}

/** Step 0 calls `route`, step 1 answers in text. Keeps every request it was sent. */
function scripted(): ModelAdapter & { readonly sent: ProviderRequest[] } {
  const sent: ProviderRequest[] = []
  return {
    providerId: 'anthropic',
    sent,
    send(request: ProviderRequest): Promise<ModelResponse> {
      sent.push(request)
      const response: ModelResponse =
        sent.length === 1
          ? {
              parts: [],
              deltaCount: 1,
              toolCalls: [
                {
                  toolCallId: toolCallId('toolu_1'),
                  name: 'route',
                  arguments: inlineText('{"team":"billing"}', ['tool-io'], 'application/json'),
                },
              ],
              stopReason: 'tool-use',
              usage: USAGE,
            }
          : {
              parts: [inlineText('Billing will reply today.', ['model-output'])],
              deltaCount: 1,
              stopReason: 'end',
              usage: USAGE,
            }
      return Promise.resolve(response)
    },
  }
}

const TWO_ROLES: StepSettingsFunction = (step) =>
  step.toolCalls.length === 0
    ? {
        model: 'claude-haiku-5-5',
        modelSettings: { maxOutputTokens: 256 },
        toolChoice: { kind: 'tool', name: 'route', disableParallelToolUse: true },
      }
    : { model: 'claude-opus-5-5', toolChoice: { kind: 'none' } }

const opened: StorageDriver[] = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function asked(
  store: StorageDriver,
): Promise<{ conversation: ConversationWriter; causedBy: EventId }> {
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => NOW,
  })
  const sent = await conversation.appendMessage({
    ...CONTEXT,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('I was charged twice')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { conversation, causedBy: sent.eventId }
}

/** The value a restated field stands for, following a pointer one hop back. */
async function stated<T>(
  store: StorageDriver,
  events: readonly DurableEvent[],
  field: Restated<T> | undefined,
  read: (recipe: ContextAssembledPayload) => Restated<T> | undefined,
): Promise<T | undefined> {
  if (field === undefined) return undefined
  if (isStated(field)) return readStatement(store, SCOPE, field)
  const carrier = events.find((event) => event.seq === field.seq)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const full = carrier === undefined ? undefined : read(carrier.payload as ContextAssembledPayload)
  if (full === undefined || !isStated(full)) throw new Error('pointer names no full statement')
  return readStatement(store, SCOPE, full)
}

/**
 * Rebuilds every step's request from its recipe alone and checks it matches the
 * bytes that went out, hash and all.
 */
async function expectRebuilds(
  store: StorageDriver,
  conversation: ConversationWriter,
  events: readonly DurableEvent[],
  recipes: readonly ContextAssembledPayload[],
  sent: readonly ProviderRequest[],
): Promise<void> {
  for (const [stepIndex, recipe] of recipes.entries()) {
    // Sequential: a later step's pointer names an earlier step's event.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const prompt = await stated(store, events, recipe.systemPrompt, (r) => r.systemPrompt)
    // oxlint-disable-next-line eslint/no-await-in-loop
    const tools = await stated(store, events, recipe.tools, (r) => r.tools)
    const blocks = DEFAULT_POLICY.replay(
      {
        path: pathTo(conversation.tree, recipe.headNodeId),
        model: recipe.model,
        providerId: recipe.providerId,
        modelSettings: recipe.modelSettings,
        assembledAt: recipe.assembledAt,
        stepIndex,
        slots: [],
        substitutions: recipe.substitutions,
      },
      resolveConfig({
        budgetLimit: 100_000,
        ...(prompt === undefined ? {} : { systemPrompt: { text: prompt, version: '1' } }),
        includeDate: recipe.includeDate,
        includeInterrupted: recipe.includeInterrupted,
        restatementSteps: recipe.restatementSteps,
        placementPolicy: recipe.placementPolicy,
        // The notice reads only how many tools the step offered.
        tools: (tools ?? []).map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          schemaVersion: '',
          effectful: false,
        })),
        ...(recipe.dataNotice === false ? { dataNotice: false } : {}),
      }),
      recipe.deviations,
    )
    const rebuilt = anthropicRenderer.render({
      model: recipe.model,
      blocks,
      modelSettings: recipe.modelSettings,
      tools: tools ?? [],
      ...(recipe.toolChoice === undefined ? {} : { toolChoice: recipe.toolChoice }),
    })
    expect(renderedHash(rebuilt.body)).toBe(recipe.renderedHash)
    expect(rebuilt.body).toStrictEqual(sent[stepIndex]?.body)
  }
}

/** The bodies a scripted adapter was sent, decoded. */
function sentBodies(sent: readonly ProviderRequest[]): Record<string, unknown>[] {
  return sent.map(
    (request) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      JSON.parse(new TextDecoder().decode(request.body)) as Record<string, unknown>,
  )
}

/** Every `context.assembled` on the run's stream, in order. */
function assembled(events: readonly DurableEvent[]): ContextAssembledPayload[] {
  return (
    events
      .filter((event) => event.type === CONTEXT_ASSEMBLED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as ContextAssembledPayload)
  )
}

describe('a turn whose steps choose their own model and tool choice', () => {
  it('sends each step with its own model and tool_choice, and every step rebuilds', async () => {
    const store = new SqliteDriver({ path: ':memory:' })
    opened.push(store)
    const { conversation, causedBy } = await asked(store)
    const adapter = scripted()

    const result = await runTurn({
      driver: store,
      conversation,
      context: { ...CONTEXT, initiator: 'system', causedBy },
      renderer: anthropicRenderer,
      adapter,
      model: 'claude-sonnet-5',
      modelSettings: { maxOutputTokens: 1024, effort: 'low' },
      stepSettings: TWO_ROLES,
      assembly: {
        budgetLimit: 100_000,
        systemPrompt: { text: 'Route, then answer.', version: '1' },
      },
      tools: toolRegistry([
        { declaration: ROUTE, run: () => Promise.resolve({ content: 'billing' }) },
      ]),
      now: () => NOW,
    })
    expect(result.status).toBe('completed')

    // What went to the provider.
    const bodies = sentBodies(adapter.sent)
    expect(bodies.map((body) => body['model'])).toStrictEqual([
      'claude-haiku-5-5',
      'claude-opus-5-5',
    ])
    expect(bodies[0]?.['tool_choice']).toStrictEqual({
      type: 'tool',
      name: 'route',
      disable_parallel_tool_use: true,
    })
    expect(bodies[0]?.['thinking']).toStrictEqual({ type: 'disabled' })
    expect(bodies[0]?.['max_tokens']).toBe(256)
    expect(bodies[1]?.['tool_choice']).toStrictEqual({ type: 'none' })
    expect(bodies[1]?.['thinking']).toStrictEqual({ type: 'adaptive' })
    expect(bodies[1]?.['max_tokens']).toBe(1024)

    // What the record says, and that it is enough to rebuild the same bytes.
    const events = await readStream(store, { scope: 'run', ...SCOPE, runId: result.runId })
    const recipes = assembled(events)
    expect(recipes.map((recipe) => [recipe.model, recipe.toolChoice])).toStrictEqual([
      ['claude-haiku-5-5', { kind: 'tool', name: 'route', disableParallelToolUse: true }],
      ['claude-opus-5-5', { kind: 'none' }],
    ])

    await expectRebuilds(store, conversation, events, recipes, adapter.sent)
  })
  it('sends a step that asks for thinking off without it, and records the ask', async () => {
    const store = new SqliteDriver({ path: ':memory:' })
    opened.push(store)
    const { conversation, causedBy } = await asked(store)
    const adapter = scripted()
    const brief = { maxOutputTokens: 300, effort: 'low', thinking: 'off' } as const

    const result = await runTurn({
      driver: store,
      conversation,
      context: { ...CONTEXT, initiator: 'system', causedBy },
      renderer: anthropicRenderer,
      adapter,
      model: 'claude-haiku-5-5',
      modelSettings: { maxOutputTokens: 1024, effort: 'low' },
      stepSettings: (step) =>
        step.toolCalls.length === 0
          ? { toolChoice: { kind: 'tool', name: 'route' } }
          : { modelSettings: brief, toolChoice: { kind: 'none' } },
      assembly: {
        budgetLimit: 100_000,
        systemPrompt: { text: 'Route, then answer.', version: '1' },
      },
      tools: toolRegistry([
        { declaration: ROUTE, run: () => Promise.resolve({ content: 'billing' }) },
      ]),
      now: () => NOW,
    })
    expect(result.status).toBe('completed')

    // Without the ask, a step with tool_choice none would think.
    const bodies = sentBodies(adapter.sent)
    expect(bodies[1]?.['tool_choice']).toStrictEqual({ type: 'none' })
    expect(bodies[1]?.['thinking']).toStrictEqual({ type: 'disabled' })
    expect(bodies[1]?.['max_tokens']).toBe(300)

    const events = await readStream(store, { scope: 'run', ...SCOPE, runId: result.runId })
    const recipes = assembled(events)
    expect(recipes[1]?.modelSettings).toStrictEqual(brief)
    await expectRebuilds(store, conversation, events, recipes, adapter.sent)
  })
})
