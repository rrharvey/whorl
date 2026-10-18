/**
 * Per-step settings: the function a turn asks once per step for its model, its
 * sampling and its tool choice.
 */

import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '@rrharvey/whorl-conversation'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type RunId,
} from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { toolRegistry, type ToolDeclaration } from '@rrharvey/whorl-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { CONTEXT_ASSEMBLED, type ContextAssembledPayload } from './events.js'
import { fakeModel } from './fake-model.js'
import { runTurn, type TurnRequest } from './loop.js'
import { readStream } from './read.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'
import { resumeTurn } from './resume-turn.js'
import type { StepContext, StepSettingsFunction } from './step-settings.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_step_settings'),
}
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}
const NOW = 1_770_000_000_000

/** Puts every input that matters here into the bytes, so a rebuild that dropped one would show. */
const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const body = new TextEncoder().encode(
      JSON.stringify({
        model: input.model,
        blocks: input.blocks.length,
        sampling: input.sampling,
        toolChoice: input.toolChoice ?? null,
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

const CLOCK: ToolDeclaration = {
  name: 'clock',
  description: 'reads the time',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
}

const CLOCK_CALL = {
  toolCallId: toolCallId('call_clock'),
  name: 'clock',
  arguments: inlineText('{}', ['tool-io'], 'application/json'),
}

const APPROVE: ToolDeclaration = {
  name: 'approve',
  description: 'Waits for a human to click a button',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: true,
  honorsIdempotencyKey: false,
  clientSide: true,
}

const APPROVE_CALL = {
  toolCallId: toolCallId('call_approve'),
  name: 'approve',
  arguments: inlineText('{}', ['tool-io'], 'application/json'),
}

const opened: StorageDriver[] = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function asked(): Promise<{ store: StorageDriver; conversation: ConversationWriter }> {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => NOW,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('what time is it?')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { store, conversation }
}

function request(
  store: StorageDriver,
  conversation: ConversationWriter,
  over: Partial<TurnRequest>,
): TurnRequest {
  return {
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system' },
    renderer: jsonRenderer,
    adapter: fakeModel(),
    model: 'base-model',
    sampling: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    now: () => NOW,
    ...over,
  }
}

async function recipes(store: StorageDriver, runId: RunId): Promise<ContextAssembledPayload[]> {
  const events: readonly DurableEvent[] = await readStream(store, { scope: 'run', ...SCOPE, runId })
  return (
    events
      .filter((event) => event.type === CONTEXT_ASSEMBLED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as ContextAssembledPayload)
  )
}

/** Step 0 must call `clock` on a small model. Every later step must answer on a big one. */
const TWO_ROLES: StepSettingsFunction = (step) =>
  step.toolCalls.length === 0
    ? {
        model: 'small',
        sampling: { maxOutputTokens: 16 },
        toolChoice: { kind: 'tool', name: 'clock' },
      }
    : { model: 'big', toolChoice: { kind: 'none' } }

describe('a turn with no step settings', () => {
  it('records no toolChoice and sends the turn model on every step', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel([{ toolCalls: [CLOCK_CALL] }, {}])
    const result = await runTurn(
      request(store, conversation, {
        adapter,
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
        ]),
      }),
    )
    expect(result.ok).toBe(true)
    const recorded = await recipes(store, result.runId)
    expect(recorded.map((recipe) => recipe.model)).toStrictEqual(['base-model', 'base-model'])
    for (const recipe of recorded) expect(recipe).not.toHaveProperty('toolChoice')
  })
})

describe('a turn with step settings', () => {
  it('asks once per step, and each step sends and records what it chose', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel([{ toolCalls: [CLOCK_CALL] }, {}])
    const seen: StepContext[] = []
    const result = await runTurn(
      request(store, conversation, {
        adapter,
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
        ]),
        stepSettings: (step) => {
          seen.push(step)
          return TWO_ROLES(step)
        },
      }),
    )
    expect(result.ok).toBe(true)

    expect(seen.map((step) => [step.stepIndex, step.toolCalls])).toStrictEqual([
      [0, []],
      [1, ['clock']],
    ])
    // The path the function sees is the one assembly reads: step 1's holds the
    // call and its result.
    expect(seen.map((step) => step.path.length)).toStrictEqual([1, 3])

    expect(adapter.sent.map((sent) => sent.model)).toStrictEqual(['small', 'big'])
    expect(adapter.sent.map((sent) => sent.sampling.maxOutputTokens)).toStrictEqual([16, 64])

    const recorded = await recipes(store, result.runId)
    expect(
      recorded.map((recipe) => [recipe.model, recipe.sampling.maxOutputTokens, recipe.toolChoice]),
    ).toStrictEqual([
      ['small', 16, { kind: 'tool', name: 'clock' }],
      ['big', 64, { kind: 'none' }],
    ])
  })

  it('fails the step, before any model call, when the named tool is not offered', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel()
    const result = await runTurn(
      request(store, conversation, {
        adapter,
        stepSettings: () => ({ toolChoice: { kind: 'tool', name: 'clock' } }),
      }),
    )
    expect(result).toMatchObject({ ok: false, code: 'tool-choice-not-offered' })
    expect(adapter.sent).toHaveLength(0)
  })

  it('fails the step when it forces a call and the run offers no tools', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, { stepSettings: () => ({ toolChoice: { kind: 'any' } }) }),
    )
    expect(result).toMatchObject({ ok: false, code: 'tool-choice-not-offered' })
  })

  it('asks again after a suspension, with the step index and calls rebuilt from the log', async () => {
    const { store, conversation } = await asked()
    const seen: StepContext[] = []
    const stepSettings: StepSettingsFunction = (step) => {
      seen.push(step)
      return step.toolCalls.length === 0
        ? { model: 'small', toolChoice: { kind: 'tool', name: 'approve' } }
        : { model: 'big', toolChoice: { kind: 'none' } }
    }
    const assembly = { budgetLimit: 100_000, tools: [APPROVE] }

    const suspended = await runTurn(
      request(store, conversation, {
        adapter: fakeModel({ toolCalls: [APPROVE_CALL] }),
        assembly,
        stepSettings,
      }),
    )
    if (suspended.ok !== 'suspended')
      throw new Error(`expected a suspension: ${JSON.stringify(suspended)}`)

    // A fresh process: nothing carried over in memory except the function.
    const adapter = fakeModel()
    const resumed = await resumeTurn({
      ...request(store, conversation, { adapter, assembly, stepSettings }),
      runId: suspended.runId,
      toolCallId: suspended.toolCallId,
      result: { content: 'approved' },
      now: () => NOW + 1_000,
    })
    expect(resumed.ok).toBe(true)

    expect(seen.map((step) => [step.stepIndex, step.toolCalls])).toStrictEqual([
      [0, []],
      [1, ['approve']],
    ])
    expect(adapter.sent.map((sent) => sent.model)).toStrictEqual(['big'])
    const recorded = await recipes(store, suspended.runId)
    expect(recorded.map((recipe) => [recipe.model, recipe.toolChoice])).toStrictEqual([
      ['small', { kind: 'tool', name: 'approve' }],
      ['big', { kind: 'none' }],
    ])
  })
})
