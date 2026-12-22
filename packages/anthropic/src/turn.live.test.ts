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
  type ContextAssembledPayload,
  type TransientRunEvent,
} from '@rharvey/whorl/run'
import { DEFAULT_POLICY_VERSION } from '@rharvey/whorl/run/advanced'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { anthropicAdapter } from './adapter.js'
import { anthropicRenderer, DEFAULT_MODEL } from './render.js'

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

/**
 * The SDK reads `ANTHROPIC_API_KEY` on its own. `CLAUDE_API_KEY` is accepted
 * too, because that is what people tend to already have, and a test that skips
 * for the name of a key you do have is a test that never runs.
 */
const KEY = process.env['ANTHROPIC_API_KEY'] ?? process.env['CLAUDE_API_KEY']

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
        renderer: anthropicRenderer,
        adapter: anthropicAdapter(KEY === undefined ? {} : { apiKey: KEY }),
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
      expect(recipe.providerId).toBe('anthropic')
      expect(recipe.systemPromptVersion).toBe('live@1')
      expect(recipe.assemblyPolicyId).toBe('whorl/default')
      expect(recipe.assemblyPolicyVersion).toBe(DEFAULT_POLICY_VERSION)
      expect(recipe.rendererVersion).toBe(anthropicRenderer.version)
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
