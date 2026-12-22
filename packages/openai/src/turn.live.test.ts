/**
 * One real conversation, end to end, against the real provider.
 *
 * This is the stage's "done when": a real turn happens, the run stream is read
 * back, and a human looks at the printed `context.assembled` and decides
 * whether it is something a future reconstructor could actually use. The
 * assertions below can only check that every recipe field is populated — they
 * cannot check that the fields are the *right* ones, which is the question the
 * stage exists to answer.
 *
 * `pnpm test:live` runs this. The default test run excludes `*.live.test.ts`
 * outright, so nothing here can be reached by `pnpm check` — a test that costs
 * money should not be one key away from running on every commit.
 *
 * `vitest.live.config.ts` loads the repo's `.env`, so a key in there is enough.
 * Without one, this skips.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openConversation, type CommandContext } from '@rharvey/whorl/conversation'
import {
  conversationId,
  nodeId,
  principalId,
  tenantId,
  traceId,
  type DurableEvent,
} from '@rharvey/whorl/events'
import type { ConversationScope } from '@rharvey/whorl/log'
import {
  inlineText,
  readStream,
  runTurn,
  type Block,
  type ContextAssembledPayload,
  type RenderInput,
  type TransientRunEvent,
} from '@rharvey/whorl/run'
import { DEFAULT_POLICY_VERSION } from '@rharvey/whorl/run/advanced'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { openaiAdapter } from './adapter.js'
import { DEFAULT_MODEL, openaiRenderer } from './render.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_live'),
}

/** Any 32 bytes will do here; nothing in these tests reads the hash back. */
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

const USER: CommandContext = {
  traceId: traceId('trace_live'),
  initiator: 'user',
  principal: principalId('usr_live'),
}

/** The SDK reads `OPENAI_API_KEY` on its own. Without one, this skips. */
const KEY = process.env['OPENAI_API_KEY']

const directory = mkdtempSync(join(tmpdir(), 'whorl-live-'))

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

describe.skipIf(KEY === undefined)('a real turn', () => {
  it('writes a record a reconstructor could use', async () => {
    // A real file, not `:memory:`. The point is that this survives the process.
    const store = new SqliteDriver({ path: join(directory, 'whorl.db') })
    try {
      const conversation = await openConversation(store, SCOPE, {
        secretHashKey: SECRET_HASH_KEY,
        principal: USER.principal,
      })
      const asked = await conversation.appendMessage({
        ...USER,
        expectedHeadNodeId: undefined,
        role: 'user',
        parts: [inlineText('Name one bird. Answer with the name and nothing else.')],
      })
      if (!asked.ok) throw new Error('the question did not land')

      const streamed: TransientRunEvent[] = []
      const result = await runTurn({
        driver: store,
        conversation,
        context: { ...USER, initiator: 'system', causedBy: asked.eventId },
        renderer: openaiRenderer,
        adapter: openaiAdapter(KEY === undefined ? {} : { apiKey: KEY }),
        model: DEFAULT_MODEL,
        modelSettings: { maxOutputTokens: 256, effort: 'low' },
        assembly: {
          budgetLimit: 200_000,
          systemPrompt: { text: 'You are terse.', version: 'live@1' },
        },
        sink: (event) => streamed.push(event),
      })

      if (result.status === 'failed') throw new Error(`${result.code}: ${result.message}`)

      const answer = conversation.tree.nodes.get(result.head)
      const said = answer?.parts
        .map((part) => (part.kind === 'inline' ? part.data : `<${part.kind}>`))
        .join('')
      expect(said).toBeTruthy()

      const events = await readStream(store, {
        scope: 'run',
        ...SCOPE,
        runId: result.runId,
      })
      expect(events.map((event) => event.type)).toStrictEqual([
        'run.started',
        'step.started',
        'context.assembled',
        'model.request.started',
        'model.response.completed',
        'step.completed',
        'run.completed',
      ])

      const assembled = events.find((event) => event.type === 'context.assembled')
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const recipe = assembled?.payload as ContextAssembledPayload

      // Every recipe field, populated. A field that is silently absent is one
      // a reconstructor will not have.
      expect(recipe.headNodeId).toBe(asked.head)
      expect(recipe.model).toBe(DEFAULT_MODEL)
      expect(recipe.providerId).toBe('openai')
      expect(recipe.systemPromptVersion).toBe('live@1')
      expect(recipe.assemblyPolicyId).toBe('whorl/default')
      expect(recipe.assemblyPolicyVersion).toBe(DEFAULT_POLICY_VERSION)
      expect(recipe.rendererVersion).toBe(openaiRenderer.version)
      expect(recipe.budgetEstimatorVersion).toBe('whorl/chars-4@1')
      expect(recipe.reducerVersion).toBeTruthy()
      expect(recipe.placementPolicy).toBe('substitute')
      expect(recipe.contextIntegrity).toBe('reconstructible')
      expect(recipe.renderedHash).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(recipe.assembledAt).toBeGreaterThan(0)
      expect(recipe.modelSettings.maxOutputTokens).toBe(256)

      // Real usage, from a real provider.
      const completed = events.find((event) => event.type === 'model.response.completed')
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const response = completed?.payload as {
        usage: { normalized: { inputTokens: number; outputTokens: number } }
        deltaCount: number
      }
      expect(response.usage.normalized.inputTokens).toBeGreaterThan(0)
      expect(response.usage.normalized.outputTokens).toBeGreaterThan(0)
      expect(response.deltaCount).toBeGreaterThan(0)
      expect(streamed.length).toBe(response.deltaCount)

      print(said ?? '', streamed.length, events)
    } finally {
      await store.close()
    }
  }, 120_000)
})

describe.skipIf(KEY === undefined)('a tool call with reasoning on', () => {
  it('takes provider options beside the settings Whorl writes', async () => {
    const response = await openaiAdapter().send(
      openaiRenderer.render({
        model: DEFAULT_MODEL,
        blocks: [
          {
            role: 'user',
            nodeId: nodeId('n1'),
            parts: [{ kind: 'text', text: 'Is 391 prime? Answer in one short sentence.' }],
          },
        ],
        modelSettings: {
          maxOutputTokens: 2000,
          effort: 'low',
          providerOptions: {
            openai: {
              text: { verbosity: 'low' },
              reasoning: { summary: 'auto' },
              metadata: { suite: 'whorl-live' },
            },
            anthropic: { thinking: { display: 'summarized' } },
          },
        },
        tools: [],
      }),
      {},
    )
    expect(response.stopReason).toBe('end')
  })

  it('sends the reasoning back with the call, and the API takes it', async () => {
    const adapter = openaiAdapter(KEY === undefined ? {} : { apiKey: KEY })
    const tools = [
      {
        name: 'get_weather',
        description: 'The weather in a city.',
        inputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
          additionalProperties: false,
        },
        strict: true,
      },
    ]
    const first: Block[] = [
      { role: 'system', parts: [{ kind: 'text', text: 'You answer weather questions.' }] },
      {
        role: 'user',
        nodeId: nodeId('n1'),
        parts: [
          {
            kind: 'text',
            text: 'Think about which Nordic capital is rainiest, then look up its weather.',
          },
        ],
      },
    ]
    const step = (blocks: readonly Block[]): RenderInput => ({
      model: DEFAULT_MODEL,
      blocks,
      modelSettings: { maxOutputTokens: 4000, effort: 'medium' },
      tools,
      toolChoice: { kind: 'any' },
    })

    const asked = await adapter.send(openaiRenderer.render(step(first)), {})
    expect(asked.stopReason).toBe('tool-use')
    expect(asked.reasoning?.provider).toBe('openai')
    const call = asked.toolCalls?.[0]
    if (call === undefined) throw new Error('the model asked for no call')

    const second: Block[] = [
      ...first,
      {
        role: 'assistant',
        nodeId: nodeId('n2'),
        parts: [
          ...asked.parts.map((part) => ({
            kind: 'text' as const,
            text: part.kind === 'inline' ? part.data : '',
          })),
          {
            kind: 'tool-call',
            toolCallId: call.toolCallId,
            name: call.name,
            arguments: call.arguments.kind === 'inline' ? call.arguments.data : '{}',
          },
        ],
        ...(asked.reasoning === undefined ? {} : { reasoning: asked.reasoning }),
      },
      {
        role: 'tool',
        nodeId: nodeId('n3'),
        parts: [
          {
            kind: 'tool-result',
            toolCallId: call.toolCallId,
            content: '4 C and rain.',
            isError: false,
          },
        ],
        cacheBreakpoint: true,
      },
    ]
    const answered = await adapter.send(
      openaiRenderer.render({ ...step(second), toolChoice: { kind: 'auto' } }),
      {},
    )
    expect(answered.stopReason).toBe('end')
    expect(answered.parts.length).toBeGreaterThan(0)
    expect(answered.usage.normalized.outputTokens).toBeGreaterThan(0)
  })
})

/** The part a human reads. The assertions cannot judge whether this is any good. */
function print(said: string, deltas: number, events: readonly DurableEvent[]): void {
  const lines = [
    '',
    `  answer: ${said}`,
    `  deltas: ${deltas}`,
    '',
    ...events.map((event) => `  ${String(event.seq).padStart(2)}  ${event.type}`),
    '',
    '  context.assembled:',
    JSON.stringify(
      events.find((event) => event.type === 'context.assembled')?.payload,
      undefined,
      2,
    )
      .split('\n')
      .map((line) => `    ${line}`)
      .join('\n'),
    '',
  ]
  // oxlint-disable-next-line eslint/no-console
  console.log(lines.join('\n'))
}
