/**
 * A request whose process died, metered after recovery closed it.
 *
 * The run stream ends on a durable `model.request.started`, as a process killed
 * mid-request leaves it. On its own that span never closes, and the projection
 * emits nothing for it, because a timeout would invent spend. Recovery writes
 * `model.request.abandoned`, and from then on the projection reads the request
 * as spend it cannot measure, or as an estimate when the host supplies one.
 */

import { openConversation, type SecretHashKey } from '../conversation/index.js'
import {
  conversationId,
  principalId,
  runId as toRunId,
  stepId,
  tenantId,
  traceId,
} from '../events/index.js'
import { StreamHub, type ConversationScope } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import {
  inlineText,
  recoverAbandonedRequests,
  runTurn,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
} from '../run/index.js'
import { ModelStreamError } from '../run/model.js'
import { openRun } from '../run/writer.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { UsageEstimateInput } from './fold.js'
import { staticPriceSheet } from './price.js'
import { createMetricsProjection, type MetricsProjectionConfig } from './projection.js'
import { MemoryMetricsStore } from './store.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('tenant_1'),
  conversationId: conversationId('conv_abandoned'),
}
const SECRET_HASH_KEY: SecretHashKey = { id: 'k1', key: new Uint8Array(32).fill(7) }
const CONTEXT = {
  traceId: traceId('trace_1'),
  initiator: 'system' as const,
  principal: principalId('usr_1'),
}
const RUN = toRunId('run_died')
const PRICES = staticPriceSheet({
  version: 'v1',
  prices: {
    'fake/fake-1': { inputPerMillion: 2, outputPerMillion: 10 },
    'fake/fake-big': { inputPerMillion: 20, outputPerMillion: 100 },
  },
})

const open: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a hub's reads settle before its driver closes
    await closeable.close()
  }
  open.length = 0
})

/** A run whose request reached disk and whose process then died. */
async function diedMidRequest(): Promise<MemoryDriver> {
  const driver = new MemoryDriver()
  open.push(driver)
  const conversation = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
  const run = await openRun(driver, conversation, CONTEXT, { runId: RUN })
  const refs = { stepId: stepId('step_1') }
  run.stage('run.started', { runKind: 'conversation' })
  run.stage('step.started', { stepIndex: 0 }, refs)
  run.stage(
    'model.request.started',
    { providerId: 'fake', model: 'fake-1', renderedBytes: 40_000 },
    refs,
  )
  await run.flushThrough(run.bufferedSeq)
  // No close and no further write: the process is gone.
  return driver
}

async function meter(
  driver: MemoryDriver,
  options: Partial<MetricsProjectionConfig> = {},
): Promise<MemoryMetricsStore> {
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })
  const store = new MemoryMetricsStore()
  const metrics = createMetricsProjection({ driver, hub, store, prices: PRICES, ...options })
  await metrics.followConversation(SCOPE)
  await metrics.stop()
  return store
}

/** The restarted process opens the conversation and runs recovery before anything else. */
async function recover(driver: MemoryDriver): Promise<void> {
  const conversation = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
  await recoverAbandonedRequests({ driver, conversation, context: CONTEXT })
}

describe('a request whose process died', () => {
  it('is invisible to the meter until recovery closes it', async () => {
    const driver = await diedMidRequest()
    const store = await meter(driver)
    expect(store.totals({ runId: RUN })).toMatchObject({ modelCalls: 0, unmetered: 0 })
  })

  it('reads as unmetered spend once recovery has closed it', async () => {
    const driver = await diedMidRequest()
    await recover(driver)
    const store = await meter(driver)

    // A spend cap reading this total sees that money may have gone out.
    expect(store.totals({ runId: RUN })).toMatchObject({
      modelCalls: 1,
      inputTokens: 0,
      unmetered: 1,
      unpriced: 0,
    })
    expect(store.totals({ conversationId: SCOPE.conversationId })).toMatchObject({ unmetered: 1 })

    const row = store.records().find((record) => record.kind === 'model-call')
    expect(row).toMatchObject({
      outcome: 'abandoned',
      failureCode: 'request-abandoned',
      providerId: 'fake',
      model: 'fake-1',
      usageBasis: 'absent',
      cost: { state: 'unpriced', reason: 'no-usage' },
    })
    // Recovery's clock says when somebody noticed, not how long the model took.
    expect(row).not.toHaveProperty('latencyMs')
    expect(row).not.toHaveProperty('deltaCount')

    // The run's own row says it failed, and why.
    expect(store.records().find((record) => record.kind === 'run')).toMatchObject({
      outcome: 'failed',
      failureCode: 'request-abandoned',
    })
  })

  it('reads as estimated spend when the host estimates it', async () => {
    const driver = await diedMidRequest()
    await recover(driver)
    const seen: UsageEstimateInput[] = []
    const store = await meter(driver, {
      // About four bytes a token for the request, and the whole output budget
      // assumed spent. The framework ships no such rule. A host chooses one.
      estimateUsage: (input) => {
        seen.push(input)
        return { inputTokens: (input.renderedBytes ?? 0) / 4, outputTokens: 1_000 }
      },
    })

    expect(seen).toStrictEqual([
      { providerId: 'fake', model: 'fake-1', outcome: 'abandoned', renderedBytes: 40_000 },
    ])
    expect(store.totals({ runId: RUN })).toMatchObject({
      inputTokens: 10_000,
      outputTokens: 1_000,
      unmetered: 0,
      cost: { amount: 0.03 },
    })
    expect(store.records().find((record) => record.kind === 'model-call')).toMatchObject({
      usageBasis: 'estimated',
    })
  })
})

describe('a request from a step that picked its own model', () => {
  it('is metered against the model that step called', async () => {
    const driver = new MemoryDriver()
    open.push(driver)
    const conversation = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    const asked = await conversation.appendMessage({
      ...CONTEXT,
      initiator: 'user',
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('a hard question')],
    })
    if (!asked.ok) throw new Error('the message did not land')

    // The send never answers on its own. By the time it is called the request
    // is on disk, which is the moment a crash would hit.
    let sent!: () => void
    const reached = new Promise<void>((resolve) => {
      sent = resolve
    })
    let abort!: (error: Error) => void
    const turn = runTurn({
      driver,
      conversation,
      context: { ...CONTEXT, causedBy: asked.eventId },
      renderer: {
        providerId: 'fake',
        version: 'fake/json@1',
        render: (input: RenderInput): ProviderRequest => ({
          providerId: 'fake',
          model: input.model,
          rendererVersion: 'fake/json@1',
          body: new TextEncoder().encode(JSON.stringify(input.blocks.length)),
          sampling: input.sampling,
        }),
      },
      adapter: {
        providerId: 'fake',
        send: () =>
          new Promise<ModelResponse>((_resolve, reject) => {
            abort = reject
            sent()
          }),
      },
      model: 'fake-1',
      sampling: { maxOutputTokens: 64 },
      assembly: { budgetLimit: 100_000 },
      stepSettings: () => ({ model: 'fake-big' }),
    })
    await reached

    // A restarted process takes the conversation and recovers. The old turn
    // is then let go, and its late writes are rejected.
    await recover(driver)
    abort(new ModelStreamError('connection-error', 'gone', { parts: [], deltaCount: 0 }))
    await turn.catch(() => undefined)

    const store = await meter(driver, {
      estimateUsage: () => ({ inputTokens: 1_000_000, outputTokens: 0 }),
    })
    expect(store.records().find((record) => record.kind === 'model-call')).toMatchObject({
      outcome: 'abandoned',
      model: 'fake-big',
      usageBasis: 'estimated',
      cost: { state: 'priced', amount: 20 },
    })
  })
})
