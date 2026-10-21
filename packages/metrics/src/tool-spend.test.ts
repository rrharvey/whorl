/**
 * A tool's own spend, metered from a real turn.
 *
 * The tool calls a model through its meter and pays for two search queries.
 * Nothing hands the projection a number: it reads the run, the sub-run the
 * tool's model call landed on, and the tool call's outcome event, and the run's
 * total has to come out with all three in it.
 */

import { openConversation, type SecretHashKey } from '@rrharvey/whorl-conversation'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type RunId,
} from '@rrharvey/whorl-events'
import { StreamHub, type ConversationScope, type StorageDriver } from '@rrharvey/whorl-log'
import { MemoryDriver } from '@rrharvey/whorl-memory'
import {
  inlineText,
  recordModelCall,
  runTurn,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
} from '@rrharvey/whorl-run'
import { toolRegistry } from '@rrharvey/whorl-tools'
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
  prices: {
    'fake/fake-1': { inputPerMillion: 1, outputPerMillion: 1 },
    'judge/judge-1': { inputPerMillion: 10, outputPerMillion: 10 },
  },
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
      sampling: input.sampling,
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
                  name: 'research',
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

/** Runs the turn, with the tool spending what the description above says. */
async function spendingTurn(): Promise<{ driver: StorageDriver; runId: RunId; hub: StreamHub }> {
  const driver = new MemoryDriver()
  open.push(driver)
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })

  const conversation = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
  const asked = await conversation.appendMessage({
    ...CONTEXT,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('research this')],
  })
  if (!asked.ok) throw new Error('the message did not land')

  const result = await runTurn({
    driver,
    conversation,
    context: { ...CONTEXT, initiator: 'system', causedBy: asked.eventId },
    renderer,
    adapter: adapter(),
    model: 'fake-1',
    sampling: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    tools: toolRegistry([
      {
        declaration: {
          name: 'research',
          description: 'Searches, then asks a judge',
          inputSchema: { type: 'object' },
          schemaVersion: '1',
          effectful: false,
        },
        async run(_args, context) {
          context.meter.spend('search/query', 2)
          const verdict = await context.meter.model(
            { providerId: 'judge', model: 'judge-1', body: '{}' },
            () =>
              Promise.resolve({
                value: 'relevant',
                usage: { normalized: { inputTokens: 100_000, outputTokens: 0 }, provider: {} },
                body: '{}',
              }),
          )
          return { content: verdict }
        },
      },
    ]),
  })
  if (result.ok !== true) throw new Error('the turn did not finish')
  return { driver, runId: result.runId, hub }
}

describe('a tool’s own spend', () => {
  it('counts toward the run that called the tool and the conversation it ran in', async () => {
    const { driver, runId, hub } = await spendingTurn()
    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({
      driver,
      hub,
      store,
      prices: staticPriceSheet(SHEET),
    })
    await metrics.followConversation(SCOPE)

    // Two of the run's own model calls at 1 each, the judge's 100k tokens at
    // 10 per million, and two queries at 0.5.
    const whole = { modelCalls: 3, toolCalls: 1, inputTokens: 2_100_000, unpriced: 0 }
    expect(store.totals({ runId })).toMatchObject({ ...whole, cost: { amount: 4 } })
    expect(store.totals({ conversationId: SCOPE.conversationId })).toMatchObject({
      ...whole,
      cost: { amount: 4 },
    })

    // Without the sub-run, the judge's call drops out and the queries stay,
    // because they ride the run's own tool-call row.
    expect(store.totals({ runId, includeSubRuns: false })).toMatchObject({
      modelCalls: 2,
      inputTokens: 2_000_000,
      cost: { amount: 3 },
    })

    const judged = store
      .records()
      .find((row) => row.kind === 'model-call' && row.providerId === 'judge')
    expect(judged).toMatchObject({ parentRunId: runId, usageBasis: 'reported' })

    const tool = store.records().find((row) => row.kind === 'tool-call')
    expect(tool).toMatchObject({
      spend: [{ meter: 'search/query', quantity: 2 }],
      cost: {
        state: 'priced',
        amount: 1,
        breakdown: { input: 0, output: 0, meters: { 'search/query': 1 } },
      },
    })
    await metrics.stop()
  })

  it('counts a meter the sheet has no rate for as unpriced, never as free', async () => {
    const { driver, runId, hub } = await spendingTurn()
    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({
      driver,
      hub,
      store,
      prices: staticPriceSheet({ ...SHEET, meters: {} }),
    })
    await metrics.followConversation(SCOPE)

    expect(store.totals({ runId })).toMatchObject({ unpriced: 1, cost: { amount: 3 } })
    const tool = store.records().find((row) => row.kind === 'tool-call')
    expect(tool).toMatchObject({
      cost: { state: 'unpriced', reason: 'missing-rate', field: 'search/query' },
    })
    await metrics.stop()
  })
})

describe('a model call made outside any turn', () => {
  it('is metered as a row of its own, in the conversation it was recorded under', async () => {
    const driver = new MemoryDriver()
    open.push(driver)
    const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
    open.push({ close: () => hub.close() })
    await recordModelCall(
      { driver, scope: SCOPE, context: { ...CONTEXT, initiator: 'system' } },
      {
        providerId: 'judge',
        model: 'judge-1',
        body: '{"prompt":"read this recipe"}',
        purpose: 'extract',
      },
      () =>
        Promise.resolve({
          value: 'a soup',
          usage: { normalized: { inputTokens: 100_000, outputTokens: 0 }, provider: {} },
          body: '{"answer":"leek and potato"}',
        }),
    )

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({
      driver,
      hub,
      store,
      prices: staticPriceSheet(SHEET),
    })
    await metrics.followConversation(SCOPE)

    // 100k tokens at 10 per million.
    expect(store.totals({ conversationId: SCOPE.conversationId })).toMatchObject({
      modelCalls: 1,
      inputTokens: 100_000,
      unpriced: 0,
      cost: { amount: 1 },
    })
    const row = store.records().find((record) => record.kind === 'model-call')
    expect(row).toMatchObject({
      providerId: 'judge',
      model: 'judge-1',
      purpose: 'extract',
      runKind: 'call',
      usageBasis: 'reported',
    })
    expect(row?.parentRunId).toBeUndefined()
    // The purpose is a name. The request and the response it sits beside are
    // content, and neither reaches the row.
    expect(JSON.stringify(store.records())).not.toContain('read this recipe')
    expect(JSON.stringify(store.records())).not.toContain('leek and potato')
    await metrics.stop()
  })
})
