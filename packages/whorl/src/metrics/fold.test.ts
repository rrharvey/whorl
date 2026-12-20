/**
 * The derivations, against handcrafted events. No driver and no hub — this is
 * about the arithmetic and the honesty of an absent number.
 */

import {
  conversationId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
} from '../events/index.js'
import { eventId } from '../events/ids.js'
import type { StorageDriver } from '../log/index.js'
import type { StreamStart } from '../log/projection.js'
import {
  MODEL_REQUEST_RETRIED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_FAILED,
  RUN_STARTED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_FAILED,
  type ModelRequestStartedPayload,
} from '../run/index.js'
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
  putBlob: () => Promise.reject(new Error('this fake stores no blobs')),
  readBlob: () => Promise.resolve(undefined),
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

describe('a request the adapter retried', () => {
  const RESPONSE = {
    stopReason: 'end',
    usage: { normalized: { inputTokens: 10, outputTokens: 5 }, provider: {} },
    deltaCount: 2,
    retries: 2,
  }
  const retried = (seq: number, ts: number, delayMs: number): DurableEvent =>
    event(MODEL_REQUEST_RETRIED, seq, ts, {
      attempt: seq - 1,
      code: 'overloaded_error',
      message: 'overloaded',
      status: 529,
      delayMs,
    })

  it('sums the waits onto the model-call row, where they explain the latency', async () => {
    const records = await foldAll([
      event(MODEL_REQUEST_STARTED, 1, 1_000, REQUEST),
      retried(2, 1_100, 1_200),
      retried(3, 2_400, 8_000),
      event(MODEL_RESPONSE_COMPLETED, 4, 12_000, RESPONSE),
    ])
    const call = one(records, 'model-call')
    expect(call.retryCount).toBe(2)
    expect(call.retryWaitMs).toBe(9_200)
    // The latency stays response minus request. The waits sit inside it.
    expect(call.latencyMs).toBe(11_000)
  })

  it('writes no record for the retried event itself', async () => {
    const records = await foldAll([
      event(MODEL_REQUEST_STARTED, 1, 1_000, REQUEST),
      retried(2, 1_100, 500),
    ])
    expect(records).toHaveLength(0)
  })

  it('carries the waits onto a response that still failed', async () => {
    const records = await foldAll([
      event(MODEL_REQUEST_STARTED, 1, 1_000, REQUEST),
      retried(2, 1_100, 500),
      event(MODEL_RESPONSE_FAILED, 3, 2_000, {
        code: 'overloaded_error',
        message: 'still overloaded',
        parts: [],
        deltaCount: 0,
        retries: 1,
      }),
    ])
    const call = one(records, 'model-call')
    expect(call.retryCount).toBe(1)
    expect(call.retryWaitMs).toBe(500)
  })

  it('leaves both fields off a call that was never retried', async () => {
    const records = await foldAll([
      event(MODEL_REQUEST_STARTED, 1, 1_000, REQUEST),
      event(MODEL_RESPONSE_COMPLETED, 2, 2_000, { ...RESPONSE, retries: undefined }),
    ])
    const call = one(records, 'model-call')
    expect('retryCount' in call).toBe(false)
    expect('retryWaitMs' in call).toBe(false)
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
        estimateUsage: (input) => ({ inputTokens: 0, outputTokens: (input.deltaCount ?? 0) * 4 }),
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

  it('meters an expired suspension as a long wait, never as a long model call', async () => {
    const HOUR = 3_600_000
    const records = await foldAll(
      [
        event(RUN_STARTED, 1, 1_000, { runKind: 'turn' }),
        event(STEP_STARTED, 2, 1_000, { stepIndex: 0 }),
        event(MODEL_REQUEST_STARTED, 3, 1_000, REQUEST),
        event(MODEL_RESPONSE_COMPLETED, 4, 3_000, {
          stopReason: 'tool_use',
          usage: { normalized: { inputTokens: 100, outputTokens: 50 }, provider: {} },
          deltaCount: 5,
        }),
        // The run then suspends on a client-side tool and waits four hours for
        // a client that never comes back, until a sweep gives up on it.
        event(STEP_FAILED, 5, 1_000 + HOUR * 4, {
          stepIndex: 0,
          code: 'suspension-expired',
          message: 'approve waited too long',
        }),
        event(RUN_FAILED, 6, 1_000 + HOUR * 4, {
          code: 'suspension-expired',
          message: 'approve waited too long',
        }),
      ],
      { prices: PRICES },
    )

    // The model call is the two seconds it actually took. It closed long before
    // the suspension began, so nothing about the wait reaches it — which is
    // what keeps a four-hour wait from being billed as a four-hour call.
    const call = one(records, 'model-call')
    expect(call.latencyMs).toBe(2_000)
    expect(call.usage).toStrictEqual({ inputTokens: 100, outputTokens: 50 })

    // The step and the run carry the wait, because that is how long they really
    // lasted. The failure code is what tells this apart from slowness.
    expect(one(records, 'step')).toMatchObject({
      durationMs: HOUR * 4,
      outcome: 'failed',
      failureCode: 'suspension-expired',
    })
    expect(one(records, 'run')).toMatchObject({
      durationMs: HOUR * 4,
      outcome: 'failed',
      failureCode: 'suspension-expired',
    })
  })
})

describe('fields an older log carries', () => {
  // Logs written by whorl 0.1 to 0.4 can hold the quantities a tool reported
  // through a meter whorl no longer offers, and a name for a tool's own model
  // call. Neither reaches a row.
  const SPENT = [{ meter: 'search/query', quantity: 2 }]
  const SHEET = staticPriceSheet({
    version: 'v1',
    prices: { 'anthropic/claude-sonnet-5': { inputPerMillion: 3, outputPerMillion: 15 } },
    meters: { 'search/query': { perUnit: 0.5 } },
  })
  const onCall = (type: string, seq: number, payload: unknown): DurableEvent => ({
    ...event(type, seq, 1_000, payload),
    toolCallId: toolCallId('call_1'),
  })

  it('prices no spend on a completed tool call', async () => {
    const records = await foldAll(
      [
        onCall(TOOL_CALL_COMPLETED, 1, {
          name: 'forecast',
          result: { kind: 'inline', data: 'rain' },
          isError: false,
          durationMs: 40,
          fulfilledBy: { kind: 'tool' },
          spend: SPENT,
        }),
      ],
      { prices: SHEET },
    )
    const tool = one(records, 'tool-call')
    expect(tool).toMatchObject({ outcome: 'completed', durationMs: 40 })
    expect(tool).not.toHaveProperty('spend')
    expect(tool).not.toHaveProperty('cost')
  })

  it('prices no spend on a failed tool call', async () => {
    const records = await foldAll(
      [
        onCall(TOOL_CALL_FAILED, 1, {
          name: 'forecast',
          code: 'tool-failed',
          message: 'the service was down',
          durationMs: 40,
          spend: SPENT,
        }),
      ],
      { prices: SHEET },
    )
    const tool = one(records, 'tool-call')
    expect(tool).toMatchObject({ outcome: 'failed', failureCode: 'tool-failed' })
    expect(tool).not.toHaveProperty('cost')
  })

  it('carries no purpose onto a model call', async () => {
    const records = await foldAll([
      event(MODEL_REQUEST_STARTED, 1, 1_000, { ...REQUEST, purpose: 'rerank' }),
      event(MODEL_RESPONSE_COMPLETED, 2, 2_000, {
        stopReason: 'end',
        usage: { normalized: { inputTokens: 10, outputTokens: 1 }, provider: {} },
        deltaCount: 0,
      }),
    ])
    expect(one(records, 'model-call')).not.toHaveProperty('purpose')
  })
})
