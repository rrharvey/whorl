/**
 * A tool call, metered from a real turn.
 *
 * Whorl sees a tool call's arguments, its result and how long it took. It does
 * not see what the handler does inside, such as calling a paid search API, so
 * the metrics projection gives a tool call a row with its timing and no cost.
 * The run's total is the run's own model calls and nothing else. A host that
 * records its tools' outside calls adds those to this total itself.
 */

import { openConversation, type SecretHashKey } from '../conversation/index.js'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type RunId,
} from '../events/index.js'
import { StreamHub, type ConversationScope, type StorageDriver } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import {
  inlineText,
  runTurn,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
} from '../run/index.js'
import { toolRegistry } from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { staticPriceSheet, type PriceSheetSpec } from './price.js'
import { createMetricsProjection } from './projection.js'
import { MemoryMetricsStore } from './store.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('tenant_1'),
  conversationId: conversationId('conv_tool_spend'),
}
const SECRET_HASH_KEY: SecretHashKey = { id: 'k1', key: new Uint8Array(32).fill(7) }
const CONTEXT = {
  traceId: traceId('trace_1'),
  initiator: 'user' as const,
  principal: principalId('usr_1'),
}

const SHEET: PriceSheetSpec = {
  version: 'v1',
  prices: { 'fake/fake-1': { inputPerMillion: 1, outputPerMillion: 1 } },
  meters: { 'search/query': { perUnit: 0.5 } },
}

const renderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body: new TextEncoder().encode(JSON.stringify(input.blocks.length)),
      modelSettings: input.modelSettings,
    }
  },
}

/** Step 0 asks for the tool, step 1 answers. A million tokens in each, so each costs 1. */
function adapter(): ModelAdapter {
  let step = 0
  return {
    providerId: 'fake',
    send(): Promise<ModelResponse> {
      step += 1
      return Promise.resolve({
        parts: [inlineText(step === 1 ? 'checking' : 'done', ['model-output'])],
        ...(step === 1
          ? {
              toolCalls: [
                {
                  toolCallId: toolCallId('call_1'),
                  name: 'forecast',
                  arguments: inlineText('{}', ['tool-io'], 'application/json'),
                },
              ],
            }
          : {}),
        stopReason: step === 1 ? 'tool-use' : 'end',
        usage: { normalized: { inputTokens: 1_000_000, outputTokens: 0 }, provider: {} },
        deltaCount: 1,
      })
    },
  }
}

const open: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a hub's reads settle before its driver closes
    await closeable.close()
  }
  open.length = 0
})

/** Runs the turn. The tool pretends to call a paid weather service. */
async function toolTurn(): Promise<{ driver: StorageDriver; runId: RunId; hub: StreamHub }> {
  const driver = new MemoryDriver()
  open.push(driver)
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })

  const conversation = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
  const asked = await conversation.appendMessage({
    ...CONTEXT,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('will it rain in Lisbon')],
  })
  if (!asked.ok) throw new Error('the message did not land')

  const result = await runTurn({
    driver,
    conversation,
    context: { ...CONTEXT, initiator: 'system', causedBy: asked.eventId },
    renderer,
    adapter: adapter(),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    tools: toolRegistry([
      {
        declaration: {
          name: 'forecast',
          description: 'Asks a paid weather service for a forecast',
          inputSchema: { type: 'object' },
          schemaVersion: '1',
          effectful: false,
        },
        run() {
          // A real handler would call the weather service here, and the host
          // would record that call in its own store.
          return { content: 'light rain after noon' }
        },
      },
    ]),
  })
  if (result.status !== 'completed') throw new Error('the turn did not finish')
  return { driver, runId: result.runId, hub }
}

describe('a tool call', () => {
  it('adds a row with its timing and no cost, and the run costs its own model calls', async () => {
    const { driver, runId, hub } = await toolTurn()
    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({
      driver,
      hub,
      store,
      prices: staticPriceSheet(SHEET),
    })
    await metrics.followConversation(SCOPE)

    // Two of the run's own model calls at 1 each. The sheet prices a search
    // query, but nothing in the log reports one, so nothing adds it.
    const whole = { modelCalls: 2, toolCalls: 1, inputTokens: 2_000_000, unpriced: 0 }
    expect(store.totals({ runId })).toMatchObject({ ...whole, cost: { amount: 2 } })
    expect(store.totals({ conversationId: SCOPE.conversationId })).toMatchObject({
      ...whole,
      cost: { amount: 2 },
    })

    const tool = store.records().find((row) => row.kind === 'tool-call')
    expect(tool).toMatchObject({ name: 'forecast', outcome: 'completed', fulfilledBy: 'tool' })
    expect(tool).not.toHaveProperty('cost')
    expect(tool).not.toHaveProperty('spend')
    await metrics.stop()
  })
})
