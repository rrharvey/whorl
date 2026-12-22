/**
 * Per-step settings: the function a turn asks once per step for its model, its
 * settings and its tool choice.
 */

import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '../conversation/index.js'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type RunId,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { toolRegistry, type ToolDeclaration } from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import {
  CONTEXT_ASSEMBLED,
  MODEL_RESPONSE_COMPLETED,
  type ContextAssembledPayload,
  type ModelResponseCompletedPayload,
} from './events.js'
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
        modelSettings: input.modelSettings,
        toolChoice: input.toolChoice ?? null,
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
    modelSettings: { maxOutputTokens: 64 },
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
        modelSettings: { maxOutputTokens: 16 },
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
    expect(result.status).toBe('completed')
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
    expect(result.status).toBe('completed')

    expect(seen.map((step) => [step.stepIndex, step.toolCalls])).toStrictEqual([
      [0, []],
      [1, ['clock']],
    ])
    // The path the function sees is the one assembly reads: step 1's holds the
    // call and its result.
    expect(seen.map((step) => step.path.length)).toStrictEqual([1, 3])

    expect(adapter.sent.map((sent) => sent.model)).toStrictEqual(['small', 'big'])
    expect(adapter.sent.map((sent) => sent.modelSettings.maxOutputTokens)).toStrictEqual([16, 64])

    const recorded = await recipes(store, result.runId)
    expect(
      recorded.map((recipe) => [
        recipe.model,
        recipe.modelSettings.maxOutputTokens,
        recipe.toolChoice,
      ]),
    ).toStrictEqual([
      ['small', 16, { kind: 'tool', name: 'clock' }],
      ['big', 64, { kind: 'none' }],
    ])
  })

  it('assembles each step with its own system prompt, and records which one', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel([{ toolCalls: [CLOCK_CALL] }, {}])
    const systems: string[] = []
    const watching: Renderer = {
      ...jsonRenderer,
      render(input) {
        systems.push(
          input.blocks
            .filter((block) => block.role === 'system')
            .flatMap((block) => block.parts.map((part) => (part.kind === 'text' ? part.text : '')))
            .join(''),
        )
        return jsonRenderer.render(input)
      },
    }
    const result = await runTurn(
      request(store, conversation, {
        adapter,
        renderer: watching,
        assembly: {
          budgetLimit: 100_000,
          systemPrompt: { text: 'Pick a tool.', version: 'route@1' },
          // Off, so the system region is the step's prompt and nothing else.
          dataNotice: false,
        },
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
        ]),
        stepSettings: (step) =>
          step.toolCalls.length === 0
            ? { toolChoice: { kind: 'tool', name: 'clock' } }
            : {
                toolChoice: { kind: 'none' },
                systemPrompt: { text: 'Answer in one sentence.', version: 'reply@1' },
              },
      }),
    )
    expect(result.status).toBe('completed')
    expect(systems).toStrictEqual(['Pick a tool.', 'Answer in one sentence.'])

    const recorded = await recipes(store, result.runId)
    expect(recorded.map((recipe) => recipe.systemPromptVersion)).toStrictEqual([
      'route@1',
      'reply@1',
    ])
    // A changed prompt is stated in full, so the reply step's record holds its own text.
    expect(recorded.map((recipe) => recipe.systemPrompt)).toMatchObject([
      { value: 'Pick a tool.' },
      { value: 'Answer in one sentence.' },
    ])
  })

  it("labels a step's own prompt from its text when the step gave no version", async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel(),
        stepSettings: () => ({ systemPrompt: { text: 'Answer in one sentence.' } }),
      }),
    )
    expect((await recipes(store, result.runId))[0]?.systemPromptVersion).toMatch(
      /^sha256:[0-9a-f]{12}$/u,
    )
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
    expect(result).toMatchObject({ status: 'failed', code: 'tool-choice-not-offered' })
    expect(adapter.sent).toHaveLength(0)
  })

  it('fails the step when it forces a call and the run offers no tools', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, { stepSettings: () => ({ toolChoice: { kind: 'any' } }) }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'tool-choice-not-offered' })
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
    if (suspended.status !== 'suspended')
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
    expect(resumed.status).toBe('completed')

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

  it('runs the next step when a step that requires a call gets none', async () => {
    const { store, conversation } = await asked()
    // Step 0 answers in words. Step 1 is the host's second try, forced on
    // another model. Step 2 answers.
    const adapter = fakeModel([
      { deltas: [{ kind: 'output', text: 'It is about noon.' }] },
      { toolCalls: [CLOCK_CALL] },
      {},
    ])
    const seen: StepContext[] = []
    const calledOn: number[] = []
    const result = await runTurn(
      request(store, conversation, {
        adapter,
        assembly: { budgetLimit: 100_000, maxSteps: 3 },
        tools: toolRegistry([
          {
            declaration: CLOCK,
            run: (_args, context) => {
              calledOn.push(context.stepIndex)
              return Promise.resolve({ content: 'noon' })
            },
          },
        ]),
        stepSettings: (step) => {
          seen.push(step)
          if (step.toolCalls.length > 0) return { model: 'big', toolChoice: { kind: 'none' } }
          return step.stepIndex === 0
            ? { model: 'auto-only', toolChoice: { kind: 'auto' }, requireToolCall: true }
            : { model: 'small', toolChoice: { kind: 'tool', name: 'clock' } }
        },
      }),
    )
    expect(result).toMatchObject({ status: 'completed', stepCount: 3 })

    expect(seen.map((step) => [step.stepIndex, step.toolCalls])).toStrictEqual([
      [0, []],
      [1, []],
      [2, ['clock']],
    ])
    // The words never reached the conversation: step 1 sees only the user's
    // message, and step 2 sees the call and its result after it.
    expect(seen.map((step) => step.path.length)).toStrictEqual([1, 1, 3])
    expect(adapter.sent.map((sent) => sent.model)).toStrictEqual(['auto-only', 'small', 'big'])
    expect(calledOn).toStrictEqual([1])

    const events: readonly DurableEvent[] = await readStream(store, {
      scope: 'run',
      ...SCOPE,
      runId: result.runId,
    })
    const responses = events
      .filter((event) => event.type === MODEL_RESPONSE_COMPLETED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as ModelResponseCompletedPayload)
    expect(responses.map((response) => response.missedToolCall)).toStrictEqual([
      { parts: [expect.objectContaining({ kind: 'inline', data: 'It is about noon.' })] },
      undefined,
      undefined,
    ])
  })

  it('fails the run on max-steps when the model never calls', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel([{}, {}]),
        assembly: { budgetLimit: 100_000, maxSteps: 2 },
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
        ]),
        stepSettings: () => ({ toolChoice: { kind: 'auto' }, requireToolCall: true }),
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'max-steps' })
  })

  it('fails the step when it requires a call and turns tools off', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel()
    const result = await runTurn(
      request(store, conversation, {
        adapter,
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
        ]),
        stepSettings: () => ({ toolChoice: { kind: 'none' }, requireToolCall: true }),
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'tool-choice-not-offered' })
    expect(adapter.sent).toHaveLength(0)
  })
})

const WEATHER: ToolDeclaration = {
  name: 'weather',
  description: 'reads the forecast',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
}

describe('a step that names its tools', () => {
  /** A renderer that remembers which tools each step offered. */
  function watchingTools(): { renderer: Renderer; offered: string[][] } {
    const offered: string[][] = []
    return {
      offered,
      renderer: {
        ...jsonRenderer,
        render(input) {
          offered.push(input.tools.map((tool) => tool.name))
          return jsonRenderer.render(input)
        },
      },
    }
  }

  it('offers only those tools, and the record states only those', async () => {
    const { store, conversation } = await asked()
    const { renderer, offered } = watchingTools()
    const result = await runTurn(
      request(store, conversation, {
        renderer,
        adapter: fakeModel([{ toolCalls: [CLOCK_CALL] }, {}]),
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
          { declaration: WEATHER, run: () => Promise.resolve({ content: 'rain' }) },
        ]),
        stepSettings: (step) => (step.stepIndex === 0 ? { tools: ['clock'] } : { tools: [] }),
      }),
    )
    expect(result.status).toBe('completed')
    expect(offered).toStrictEqual([['clock'], []])
    const recorded = await recipes(store, result.runId)
    expect(JSON.stringify(recorded[0])).not.toContain('reads the forecast')
  })

  it('denies a call to a declared tool the step left out, and runs nothing', async () => {
    const { store, conversation } = await asked()
    let ran = 0
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel([{ toolCalls: [CLOCK_CALL] }, {}]),
        tools: toolRegistry([
          {
            declaration: CLOCK,
            run: () => {
              ran += 1
              return Promise.resolve({ content: 'noon' })
            },
          },
          { declaration: WEATHER, run: () => Promise.resolve({ content: 'rain' }) },
        ]),
        stepSettings: (step) => (step.stepIndex === 0 ? { tools: ['weather'] } : {}),
      }),
    )
    expect(result.status).toBe('completed')
    expect(ran).toBe(0)
    const events = await readStream(store, { scope: 'run', ...SCOPE, runId: result.runId })
    const denied = events.find((event) => event.type === 'tool.call.denied')
    expect(denied?.payload).toMatchObject({ code: 'tool-not-offered' })
  })

  it('fails the step, before any model call, when it names a tool the run does not declare', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel()
    const result = await runTurn(
      request(store, conversation, {
        adapter,
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
        ]),
        stepSettings: () => ({ tools: ['weather'] }),
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'tool-not-declared' })
    expect(adapter.sent).toHaveLength(0)
  })

  it('checks a forced call against the tools the step offers', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
          { declaration: WEATHER, run: () => Promise.resolve({ content: 'rain' }) },
        ]),
        stepSettings: () => ({ tools: ['weather'], toolChoice: { kind: 'tool', name: 'clock' } }),
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'tool-choice-not-offered' })
  })
})
