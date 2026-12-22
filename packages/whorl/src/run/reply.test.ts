/**
 * Reply schemas: the step's text must be JSON of a given shape, checked
 * before anything stores it.
 */

import type { StandardToolSchema } from '../agent/schema.js'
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
  type WhorlEvent,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { toolRegistry, type ToolDeclaration } from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import {
  CONTEXT_ASSEMBLED,
  MODEL_OUTPUT_DELTA,
  MODEL_RESPONSE_COMPLETED,
  type ContextAssembledPayload,
  type ModelResponseCompletedPayload,
} from './events.js'
import { fakeModel, type FakeScript } from './fake-model.js'
import type { Guardrail } from './guardrail.js'
import { runTurn, type TurnRequest } from './loop.js'
import { readStream } from './read.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'
import { checkReply, resolveReplySchema } from './reply.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_reply_schema'),
}
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}
const NOW = 1_770_000_000_000

/** Puts the reply schema and the last block's text into the bytes, so a test can read both. */
const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const last = input.blocks.at(-1)
    const body = new TextEncoder().encode(
      JSON.stringify({
        replySchema: input.replySchema ?? null,
        last: last?.parts.map((part) => (part.kind === 'text' ? part.text : part.kind)) ?? [],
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

/** A forecast: a city and a whole number of degrees. */
const FORECAST = {
  type: 'object',
  properties: { city: { type: 'string' }, degrees: { type: 'integer' } },
  required: ['city', 'degrees'],
  additionalProperties: false,
} as const

/** The same shape as a Standard Schema, which also turns the degrees into a label. */
const forecastSchema: StandardToolSchema<unknown, { readonly label: string }> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      if (
        typeof value === 'object' &&
        value !== null &&
        'city' in value &&
        'degrees' in value &&
        typeof value.city === 'string' &&
        typeof value.degrees === 'number'
      ) {
        return { value: { label: `${value.city}: ${value.degrees}°` } }
      }
      return { issues: [{ message: 'expected a city and degrees', path: ['degrees'] }] }
    },
    jsonSchema: { input: () => ({ $schema: 'draft', ...FORECAST }) },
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
    parts: [inlineText('how warm is Oslo?')],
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

function says(text: string, over: Partial<FakeScript> = {}): FakeScript {
  return { deltas: [{ kind: 'output', text }], ...over }
}

async function events(store: StorageDriver, runId: RunId): Promise<readonly DurableEvent[]> {
  return await readStream(store, { scope: 'run', ...SCOPE, runId })
}

async function recipes(store: StorageDriver, runId: RunId): Promise<ContextAssembledPayload[]> {
  return (
    (await events(store, runId))
      .filter((event) => event.type === CONTEXT_ASSEMBLED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as ContextAssembledPayload)
  )
}

async function responses(
  store: StorageDriver,
  runId: RunId,
): Promise<ModelResponseCompletedPayload[]> {
  return (
    (await events(store, runId))
      .filter((event) => event.type === MODEL_RESPONSE_COMPLETED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as ModelResponseCompletedPayload)
  )
}

function sentBody(sent: ProviderRequest | undefined): {
  replySchema: unknown
  last: readonly string[]
} {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(new TextDecoder().decode(sent?.body)) as {
    replySchema: unknown
    last: readonly string[]
  }
}

describe('a reply schema', () => {
  it('sends the schema, records it, and hands back the parsed reply', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel(says('{"city":"Oslo","degrees":4}'))
    const result = await runTurn(request(store, conversation, { adapter, replySchema: FORECAST }))
    expect(result).toMatchObject({ status: 'completed', reply: { city: 'Oslo', degrees: 4 } })
    expect(sentBody(adapter.sent[0]).replySchema).toStrictEqual(FORECAST)
    const [recipe] = await recipes(store, result.runId)
    expect(recipe?.replySchema).toStrictEqual(FORECAST)
    // The reply is stored as the text the model wrote.
    expect(conversation.tree.nodes.get(conversation.head!)?.parts[0]).toMatchObject({
      data: '{"city":"Oslo","degrees":4}',
    })
  })

  it('holds back the text deltas, as a guardrail does', async () => {
    const { store, conversation } = await asked()
    const streamed: string[] = []
    const run = (over: Partial<TurnRequest>) =>
      runTurn(
        request(store, conversation, {
          adapter: fakeModel(says('{"city":"Oslo","degrees":4}')),
          sink: (event: WhorlEvent) => {
            if (event.type === MODEL_OUTPUT_DELTA) streamed.push(event.type)
          },
          ...over,
        }),
      )
    await run({ replySchema: FORECAST })
    expect(streamed).toStrictEqual([])
    await run({})
    expect(streamed).toStrictEqual([MODEL_OUTPUT_DELTA])
  })

  it('records nothing and sends nothing when no schema is set', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel(says('About four degrees.'))
    const result = await runTurn(request(store, conversation, { adapter }))
    expect(result.status).toBe('completed')
    expect('reply' in result).toBe(false)
    expect(sentBody(adapter.sent[0]).replySchema).toBeNull()
    const [recipe] = await recipes(store, result.runId)
    expect(recipe !== undefined && 'replySchema' in recipe).toBe(false)
  })

  it("validates with a Standard Schema and hands back the schema's output", async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel(says('{"city":"Oslo","degrees":4}')),
        replySchema: forecastSchema,
      }),
    )
    expect(result).toMatchObject({ status: 'completed', reply: { label: 'Oslo: 4°' } })
    // The schema the request sends is the one the library describes, without `$schema`.
    const [recipe] = await recipes(store, result.runId)
    expect(recipe?.replySchema).toStrictEqual(FORECAST)
  })

  it('fails with reply-invalid, keeps the text off the conversation, and records it internal', async () => {
    const { store, conversation } = await asked()
    const before = conversation.head
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel(says('{"city":"Oslo","degrees":"cold"}')),
        replySchema: forecastSchema,
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'reply-invalid' })
    expect(conversation.head).toBe(before)
    const [response] = await responses(store, result.runId)
    expect(response?.invalidReply?.problem).toBe(
      'the reply does not match the schema: degrees: expected a city and degrees',
    )
    expect(response?.invalidReply?.parts[0]).toMatchObject({ tags: ['internal'] })
  })

  it('retries with a note when the host allows it', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel([says('It is four degrees.'), says('{"city":"Oslo","degrees":4}')])
    const result = await runTurn(
      request(store, conversation, { adapter, replySchema: FORECAST, replyRetries: 1 }),
    )
    expect(result).toMatchObject({ status: 'completed', stepCount: 2 })
    const note = sentBody(adapter.sent[1]).last[0]
    expect(note).toContain('Write the reply again as JSON that matches the schema')
    expect(note).toContain('the reply is not JSON')
    const recorded = await recipes(store, result.runId)
    expect(recorded[1]?.guardrailNotes?.[0]?.guardrailId).toBe('reply-schema')
    expect(recorded[1]?.guardrailNotes?.[0]?.text).toBe(note)
  })

  it('fails once the retries are used up', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel([says('no'), says('still no')]),
        replySchema: FORECAST,
        replyRetries: 1,
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'reply-invalid' })
    expect(await responses(store, result.runId)).toHaveLength(2)
  })

  it('never retries a refusal', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel(says('I cannot help with that.', { stopReason: 'refusal' })),
        replySchema: FORECAST,
        replyRetries: 3,
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'reply-refused' })
  })

  it('treats a reply cut off at the token limit as invalid', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel(says('{"city":"Oslo","degrees":4}', { stopReason: 'max-tokens' })),
        replySchema: FORECAST,
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'reply-invalid' })
  })

  it('leaves text beside tool calls unchecked, and checks the reply after them', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel([
      says('Let me look.', { toolCalls: [CLOCK_CALL] }),
      says('{"city":"Oslo","degrees":4}'),
    ])
    const result = await runTurn(
      request(store, conversation, {
        adapter,
        replySchema: FORECAST,
        tools: toolRegistry([
          { declaration: CLOCK, run: () => Promise.resolve({ content: 'noon' }) },
        ]),
      }),
    )
    expect(result).toMatchObject({ status: 'completed', reply: { city: 'Oslo' } })
  })

  it('takes a schema from the step settings', async () => {
    const { store, conversation } = await asked()
    const adapter = fakeModel(says('{"city":"Oslo","degrees":4}'))
    const result = await runTurn(
      request(store, conversation, { adapter, stepSettings: () => ({ replySchema: FORECAST }) }),
    )
    expect(result).toMatchObject({ status: 'completed', reply: { degrees: 4 } })
  })

  it('refuses a schema with an open object before anything is written', async () => {
    const { store, conversation } = await asked()
    await expect(
      runTurn(request(store, conversation, { replySchema: { type: 'object' } })),
    ).rejects.toThrow('replySchema is an object without additionalProperties: false')
    await expect(
      runTurn(request(store, conversation, { replySchema: FORECAST, replyRetries: -1 })),
    ).rejects.toThrow('replyRetries is -1')
  })

  it("fails a step whose own schema has an open object, with the schema's issue", async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, { stepSettings: () => ({ replySchema: { type: 'object' } }) }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'reply-schema-invalid' })
  })

  it('checks the text a guardrail wrote in place of the reply', async () => {
    const { store, conversation } = await asked()
    const prose: Guardrail = {
      id: 'prose',
      version: '1',
      check: () => ({ verdict: 'replace', text: 'Mild.' }),
    }
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel(says('{"city":"Oslo","degrees":4}')),
        replySchema: FORECAST,
        guardrails: [prose],
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'reply-invalid' })
  })

  it('refuses a guardrail that takes the reply note id', async () => {
    const { store, conversation } = await asked()
    const taken: Guardrail = {
      id: 'reply-schema',
      version: '1',
      check: () => ({ verdict: 'allow' }),
    }
    await expect(runTurn(request(store, conversation, { guardrails: [taken] }))).rejects.toThrow(
      'may not use the id reply-schema',
    )
  })
})

describe('checkReply', () => {
  it('parses plain JSON Schema replies without validating them', async () => {
    const schema = resolveReplySchema(FORECAST)
    expect(
      await checkReply({ parts: [inlineText('{"anything":true}')], stopReason: 'end' }, schema),
    ).toStrictEqual({ ok: true, value: { anything: true } })
  })
})
