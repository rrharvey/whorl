/**
 * The derivations, against handcrafted events. No driver and no hub — this is
 * about the arithmetic and the honesty of an absent number.
 */

import {
  conversationId,
  eventId,
  principalId,
  runId,
  tenantId,
  traceId,
  type DurableEvent,
} from '@rharvey/whorl-events'
import type { StorageDriver, StreamStart } from '@rharvey/whorl-log'
import {
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_STARTED,
  type ModelRequestStartedPayload,
} from '@rharvey/whorl-run'
import { describe, expect, it } from 'vitest'
import { createMetricsFold, type MetricsFoldOptions } from './fold.js'
import { staticPriceSheet } from './price.js'
import type { MetricsRecord } from './record.js'

const RUN_ID = runId('run_1')
const CONVERSATION_ID = conversationId('conv_1')

const PRICES = staticPriceSheet({
  version: 'v1',
  prices: { 'anthropic/claude-sonnet-5': { inputPerMillion: 3, outputPerMillion: 15 } },
})

const REQUEST: ModelRequestStartedPayload = {
  providerId: 'anthropic',
  model: 'claude-sonnet-5',
  renderedBytes: 100,
}

function event(type: string, seq: number, ts: number, payload: unknown): DurableEvent {
  return {
    id: eventId(`evt_${seq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts,
    traceId: traceId('trace_1'),
    tenantId: tenantId('tenant_1'),
    initiator: 'system',
    principal: principalId('usr_1'),
    runId: RUN_ID,
    durability: 'durable',
    payload,
  }
}

/** Every method refuses, which is the assertion that this path touches none. */
const UNUSED_DRIVER: StorageDriver = {
  read: () => Promise.reject(new Error('a conversation-scoped fold never reads')),
  open: () => Promise.reject(new Error('a fold never opens a stream')),
  listStreams: () => Promise.resolve([]),
  listConversations: () => Promise.resolve([]),
  listTenants: () => Promise.resolve([]),
  loadCheckpoint: () => Promise.resolve(0),
  saveCheckpoint: () => Promise.resolve(),
  listCheckpoints: () => Promise.resolve([]),
  destroyConversation: () => Promise.resolve(),
  close: () => Promise.resolve(),
}

/**
 * A conversation-scoped start, so the fold takes its stateless path and never
 * probes a driver. The events are handed to it directly.
 */
const START: StreamStart = {
  stream: {
    scope: 'conversation',
    tenantId: tenantId('tenant_1'),
    conversationId: CONVERSATION_ID,
  },
  checkpointSeq: 0,
  driver: UNUSED_DRIVER,
  signal: new AbortController().signal,
}

async function foldAll(
  events: readonly DurableEvent[],
  options: Partial<MetricsFoldOptions> = {},
): Promise<readonly MetricsRecord[]> {
  const fold = await createMetricsFold(START, { reader: 'metrics', ...options })
  return events.flatMap((each) => [...fold.fold(each)])
}

/** Narrows to one record kind, so a test can read the fields that kind actually has. */
function one<TKind extends MetricsRecord['kind']>(
  records: readonly MetricsRecord[],
  kind: TKind,
): Extract<MetricsRecord, { kind: TKind }> {
  const found = records.find(
    (record): record is Extract<MetricsRecord, { kind: TKind }> => record.kind === kind,
  )
  if (found === undefined) throw new Error(`no ${kind} record was written`)
  return found
}

describe('streaming throughput', () => {
  it('divides output tokens by the streaming window, in seconds', async () => {
    const records = await foldAll([
      event(MODEL_REQUEST_STARTED, 1, 1000, REQUEST),
      event(MODEL_RESPONSE_COMPLETED, 2, 3000, {
        stopReason: 'end',
        usage: { normalized: { inputTokens: 10, outputTokens: 400 }, provider: {} },
        firstTokenAt: 1200,
        lastTokenAt: 3200,
        deltaCount: 40,
      }),
    ])
    const call = one(records, 'model-call')
    // 400 tokens over two seconds, and the first token 200ms after the request.
    expect(call.outputTokensPerSecond).toBe(200)
    expect(call.ttftMs).toBe(200)
    expect(call.latencyMs).toBe(2000)
  })

  it('leaves throughput out when the whole response landed in one millisecond', async () => {
    const records = await foldAll([
      event(MODEL_REQUEST_STARTED, 1, 1000, REQUEST),
      event(MODEL_RESPONSE_COMPLETED, 2, 1001, {
        stopReason: 'end',
        usage: { normalized: { inputTokens: 10, outputTokens: 5 }, provider: {} },
        firstTokenAt: 1001,
        lastTokenAt: 1001,
        deltaCount: 1,
      }),
    ])
    // A division that would report infinity is not a measurement.
    expect(one(records, 'model-call').outputTokensPerSecond).toBeUndefined()
  })
})

describe('a cancelled run', () => {
  it('prices its partial spend against the request it interrupted', async () => {
    const records = await foldAll(
      [
        event(RUN_STARTED, 1, 1000, { runKind: 'conversation' }),
        event(MODEL_REQUEST_STARTED, 2, 1010, REQUEST),
        event(RUN_CANCELLED, 3, 1050, {
          parts: [],
          deltaCount: 6,
          usage: { normalized: { inputTokens: 1_000_000, outputTokens: 0 }, provider: {} },
        }),
      ],
      { prices: PRICES },
    )
    const run = one(records, 'run')
    // The cancellation names no model. The request that was still open does.
    expect(run).toMatchObject({ outcome: 'cancelled', model: 'claude-sonnet-5', durationMs: 50 })
    expect(run.cost).toMatchObject({ state: 'priced', amount: 3 })
  })

  it('refuses to guess the model when no request was open', async () => {
    const records = await foldAll(
      [
        event(RUN_STARTED, 1, 1000, { runKind: 'conversation' }),
        event(RUN_CANCELLED, 2, 1050, {
          parts: [],
          deltaCount: 0,
          usage: { normalized: { inputTokens: 5, outputTokens: 0 }, provider: {} },
        }),
      ],
      { prices: PRICES },
    )
    expect(one(records, 'run').cost).toMatchObject({ reason: 'unknown-model' })
  })
})

describe('an estimator', () => {
  it('fills in a partial the provider said nothing about, and labels it', async () => {
    const records = await foldAll(
      [
        event(MODEL_REQUEST_STARTED, 1, 1000, REQUEST),
        event(MODEL_RESPONSE_FAILED, 2, 1100, {
          code: 'stream-broken',
          message: 'gone',
          parts: [],
          deltaCount: 20,
        }),
      ],
      {
        prices: PRICES,
        estimateUsage: (input) => ({ inputTokens: 0, outputTokens: input.deltaCount * 4 }),
      },
    )
    const call = one(records, 'model-call')
    // Marked as an estimate rather than passed off as something the provider
    // reported. There is no default estimator, on purpose — tokens per delta
    // vary by provider and model, so a built-in guess would misbill quietly.
    expect(call.usageBasis).toBe('estimated')
    expect(call.usage).toStrictEqual({ inputTokens: 0, outputTokens: 80 })
    expect(call.cost).toMatchObject({ state: 'priced' })
  })
})
