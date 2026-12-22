/**
 * A real turn, metered.
 *
 * The other tests hand the fold events this file's author wrote. This one runs
 * `runTurn` and meters whatever it actually put on the log, which is the only
 * way to catch the fold assuming an order or a shape the loop does not produce.
 */

import { openConversation, type SecretHashKey } from '../conversation/index.js'
import { conversationId, principalId, tenantId, traceId } from '../events/index.js'
import { StreamHub, type ConversationScope, type StreamId } from '../log/index.js'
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
import { afterEach, describe, expect, it } from 'vitest'
import { staticPriceSheet } from './price.js'
import { createMetricsProjection, DEFAULT_METRICS_READER } from './projection.js'
import { MemoryMetricsStore } from './store.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('tenant_1'),
  conversationId: conversationId('conv_1'),
}
const SECRET_HASH_KEY: SecretHashKey = { id: 'k1', key: new Uint8Array(32).fill(7) }
const PRINCIPAL = principalId('usr_1')

const PRICES = staticPriceSheet({
  version: 'v1',
  prices: { 'fake/fake-1': { inputPerMillion: 3, outputPerMillion: 15 } },
})

/** Bytes out, and the same blocks give the same bytes. That is all the loop wants. */
const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body: new TextEncoder().encode(JSON.stringify({ model: input.model })),
      modelSettings: input.modelSettings,
    }
  },
}

/** Answers once, with numbers a real adapter would have measured. */
const adapter: ModelAdapter = {
  providerId: 'fake',
  send(_request, options): Promise<ModelResponse> {
    options.onDelta?.({ kind: 'output', text: 'an answer' })
    return Promise.resolve({
      parts: [inlineText('an answer', ['model-output'])],
      stopReason: 'end',
      usage: {
        normalized: { inputTokens: 1_000_000, outputTokens: 200_000 },
        provider: { input_tokens: 1_000_000, output_tokens: 200_000 },
      },
      deltaCount: 1,
      firstTokenAt: 1_770_000_000_050,
      lastTokenAt: 1_770_000_000_450,
    })
  },
}

const open: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  // Reverse order: a hub's reads must settle before the driver under it closes.
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- that ordering is the point
    await closeable.close()
  }
  open.length = 0
})

describe('a real turn', () => {
  it('meters what the loop actually wrote, with no help from the loop', async () => {
    const driver = new MemoryDriver()
    open.push(driver)
    const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
    open.push({ close: () => hub.close() })

    const conversation = await openConversation(driver, SCOPE, {
      secretHashKey: SECRET_HASH_KEY,
      now: () => 1_770_000_000_000,
    })
    const context = {
      traceId: traceId('trace_1'),
      initiator: 'user' as const,
      principal: PRINCIPAL,
    }
    const asked = await conversation.appendMessage({
      ...context,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('a question')],
    })
    if (!asked.ok) throw new Error(`the message did not land: ${asked.reason}`)

    const result = await runTurn({
      driver,
      conversation,
      context: { ...context, initiator: 'system', causedBy: asked.eventId },
      renderer: jsonRenderer,
      adapter,
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      assembly: { budgetLimit: 100_000 },
      agent: 'weather',
      now: () => 1_770_000_000_000,
    })
    if (result.status !== 'completed') throw new Error('the turn did not finish')

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({ driver, hub, store, prices: PRICES })
    const runStream: StreamId = { scope: 'run', ...SCOPE, runId: result.runId }
    await metrics.follow(runStream)

    // Nothing above handed the projection a number. It read the same log the
    // turn wrote and worked all of this out.
    expect(store.totals({ runId: result.runId })).toMatchObject({
      runs: 1,
      modelCalls: 1,
      inputTokens: 1_000_000,
      outputTokens: 200_000,
      unpriced: 0,
      cost: { amount: 6, currency: 'USD', priceSheetVersions: ['v1'] },
    })

    // Every row of the run carries the agent off `run.started`, so spend groups by agent.
    expect(store.records().every((row) => row.agent === 'weather')).toBe(true)
    expect(store.totals({ agent: 'weather' }).runs).toBe(1)
    expect(store.totals({ agent: 'notes' }).runs).toBe(0)

    const call = store.records().find((row) => row.kind === 'model-call')
    if (call?.kind !== 'model-call') throw new Error('no model call was metered')
    // The clock is pinned, so the request and the response share a timestamp and
    // the latency is zero — but the adapter's own stamps are not the loop's, and
    // time to first token comes out of them.
    expect(call).toMatchObject({ model: 'fake-1', providerId: 'fake', ttftMs: 50 })
    // 200k output tokens over the 400ms the adapter said it streamed for.
    expect(call.outputTokensPerSecond).toBe(500_000)

    // A checkpoint is a read position, so it reaches the end of the run. The run
    // ended, so the projection let go of its stream and only the driver holds it.
    expect(await driver.loadCheckpoint(DEFAULT_METRICS_READER, runStream)).toBeGreaterThan(0)
    expect(metrics.position(runStream)).toBe(0)
    await metrics.stop()
  })
})
