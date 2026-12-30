import { conversationId, runId, tenantId } from '../events/index.js'
import { describe, expect, it, vi } from 'vitest'
import type { HostRecord, HostRecordsProvider } from './host-record.js'
import {
  createHostRecorder,
  MemoryHostRecordStore,
  type HostRecordItem,
  type HostRecordStore,
} from './host-recorder.js'

const SCOPE = { tenantId: tenantId('tenant-1'), conversationId: conversationId('conv-1') }
const RUN = runId('run-1')

// What a weather tool's handler is handed, with more on it than the recorder reads.
const WIDE_SCOPE = { ...SCOPE, region: 'not copied' }
const CONTEXT = {
  scope: WIDE_SCOPE,
  runId: RUN,
  toolCallId: 'call-1',
  stepIndex: 0,
  principal: 'user-1',
}

/** A clock that moves 10ms each time it is read. */
function ticking(start = 1_000): () => number {
  let at = start - 10
  return () => (at += 10)
}

function rows(provider: HostRecordsProvider): Promise<readonly HostRecord[]> {
  return provider(SCOPE, [RUN])
}

describe('createHostRecorder', () => {
  it('times the work, stamps it completed, and hands back its answer', async () => {
    const recorder = createHostRecorder({ now: ticking() })
    const answer = await recorder.record(
      CONTEXT,
      { kind: 'search', label: 'forecast search' },
      (item) => {
        item.spend('forecast-query', 1)
        item.facts({ results: 3 })
        return 'sunny'
      },
    )
    expect(answer).toBe('sunny')
    const [record] = await rows(recorder.provider)
    expect(record).toStrictEqual({
      id: record?.id,
      ts: 1_000,
      endedTs: 1_010,
      runId: RUN,
      toolCallId: 'call-1',
      stepIndex: 0,
      kind: 'search',
      label: 'forecast search',
      outcome: 'completed',
      spend: [{ meter: 'forecast-query', quantity: 1 }],
      facts: { results: 3 },
    })
  })

  it('writes a running row before the work starts', async () => {
    const recorder = createHostRecorder()
    let seen: readonly HostRecord[] = []
    await recorder.record(CONTEXT, { kind: 'model', label: 'classify' }, async () => {
      seen = await rows(recorder.provider)
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.outcome).toBe('running')
    expect(seen[0]?.endedTs).toBeUndefined()
  })

  it('records a throw as failed, keeps nothing the error said, and throws it again', async () => {
    const recorder = createHostRecorder()
    const failure = new Error('the forecast service refused key sk-secret')
    await expect(
      recorder.record(CONTEXT, { kind: 'search', label: 'forecast search' }, () => {
        throw failure
      }),
    ).rejects.toBe(failure)
    const [record] = await rows(recorder.provider)
    expect(record?.outcome).toBe('failed')
    expect(JSON.stringify(record)).not.toContain('sk-secret')
  })

  it('keeps three records under one tool call, one of each cost shape', async () => {
    const recorder = createHostRecorder()
    await recorder.record(CONTEXT, { kind: 'embedding', label: 'embed the question' }, (item) => {
      item.modelUsage(
        { providerId: 'acme', model: 'embed-1' },
        { inputTokens: 12, outputTokens: 0 },
      )
    })
    await recorder.record(CONTEXT, { kind: 'search', label: 'forecast search' }, (item) => {
      item.spend('forecast-query', 1)
    })
    await recorder.record(CONTEXT, { kind: 'map', label: 'map tile' }, (item) => {
      item.costUsd(0.01)
    })
    const records = await rows(recorder.provider)
    expect(records.map((record) => record.kind).toSorted()).toStrictEqual([
      'embedding',
      'map',
      'search',
    ])
    expect(new Set(records.map((record) => record.toolCallId))).toStrictEqual(new Set(['call-1']))
    expect(new Set(records.map((record) => record.id)).size).toBe(3)
  })

  it('adds up calls that name the same meter, model or cost', async () => {
    const recorder = createHostRecorder()
    await recorder.record(CONTEXT, { kind: 'model', label: 'summary' }, (item) => {
      item.modelUsage({ providerId: 'acme', model: 'small' }, { inputTokens: 10, outputTokens: 2 })
      item.modelUsage(
        { providerId: 'acme', model: 'small' },
        { inputTokens: 5, outputTokens: 1, cacheReadTokens: 4 },
      )
      item.spend('forecast-query', 1)
      item.spend('forecast-query', 2)
      item.costUsd(0.25)
      item.costUsd(0.5)
    })
    const [record] = await rows(recorder.provider)
    expect(record?.modelUsage).toStrictEqual({
      providerId: 'acme',
      model: 'small',
      usage: { inputTokens: 15, outputTokens: 3, cacheReadTokens: 4 },
    })
    expect(record?.spend).toStrictEqual([{ meter: 'forecast-query', quantity: 3 }])
    expect(record?.costUsd).toBe(0.75)
  })

  it('refuses a second model in one record', async () => {
    const recorder = createHostRecorder()
    await expect(
      recorder.record(CONTEXT, { kind: 'model', label: 'two models' }, (item) => {
        item.modelUsage({ providerId: 'acme', model: 'small' }, { inputTokens: 1, outputTokens: 1 })
        item.modelUsage({ providerId: 'acme', model: 'large' }, { inputTokens: 1, outputTokens: 1 })
      }),
    ).rejects.toThrow(/record of its own/)
  })

  it('drops a payload unless asked to keep it', async () => {
    const dropping = createHostRecorder()
    await dropping.record(CONTEXT, { kind: 'model', label: 'summary' }, (item) => {
      item.payload({ request: 'hello' })
    })
    expect((await rows(dropping.provider))[0]?.payload).toBeUndefined()

    const keeping = createHostRecorder({ keepPayloads: true })
    await keeping.record(CONTEXT, { kind: 'model', label: 'summary' }, (item) => {
      item.payload({ request: 'hello' })
    })
    expect((await rows(keeping.provider))[0]?.payload).toStrictEqual({ request: 'hello' })
  })

  const REQUEST = {
    system: 'Answer in one line.',
    messages: [{ role: 'user', parts: [{ kind: 'text', text: 'Will it rain in Lisbon?' }] }],
    tools: ['forecast'],
    modelSettings: { maxOutputTokens: 200 },
  } as const

  /** A model call that failed once with a 529, went out again and was cut off. */
  function modelCallWork(item: HostRecordItem): void {
    item.input({ place: 'Lisbon' })
    item.modelRequest(REQUEST)
    item.modelAttempt({ status: 529, code: 'overloaded', message: 'busy: Lisbon', delayMs: 500 })
    item.modelAttempt({ ts: 5, code: 'connection' })
    item.modelResponse({ parts: [{ kind: 'text', text: 'No rain.' }], stopReason: 'max-tokens' })
    item.modelFailure({ code: 'bad-request', message: 'cannot read Lisbon', status: 400 })
    item.output({ answer: 'No rain.' })
  }

  it('keeps the input, output and model call when asked to keep payloads', async () => {
    const recorder = createHostRecorder({ keepPayloads: true, now: ticking() })
    await recorder.record(CONTEXT, { kind: 'model', label: 'summary' }, modelCallWork)
    const [record] = await rows(recorder.provider)
    expect(record?.input).toStrictEqual({ place: 'Lisbon' })
    expect(record?.output).toStrictEqual({ answer: 'No rain.' })
    expect(record?.modelCall).toStrictEqual({
      request: REQUEST,
      response: { parts: [{ kind: 'text', text: 'No rain.' }], stopReason: 'max-tokens' },
      attempts: [
        // The recorder's clock stamps an attempt that names no time.
        { ts: 1_010, status: 529, code: 'overloaded', message: 'busy: Lisbon', delayMs: 500 },
        { ts: 5, code: 'connection' },
      ],
      failure: { code: 'bad-request', message: 'cannot read Lisbon', status: 400 },
    })
  })

  it('keeps only the stop reason, codes and timing of a model call by default', async () => {
    const recorder = createHostRecorder({ now: ticking() })
    await recorder.record(CONTEXT, { kind: 'model', label: 'summary' }, modelCallWork)
    const [record] = await rows(recorder.provider)
    expect(record?.input).toBeUndefined()
    expect(record?.output).toBeUndefined()
    expect(record?.modelCall).toStrictEqual({
      response: { stopReason: 'max-tokens' },
      attempts: [
        { ts: 1_010, status: 529, code: 'overloaded', delayMs: 500 },
        { ts: 5, code: 'connection' },
      ],
      failure: { code: 'bad-request', status: 400 },
    })
    expect(JSON.stringify(record)).not.toContain('Lisbon')
  })

  it('writes no model call for a response and a failure that held only text', async () => {
    const recorder = createHostRecorder()
    await recorder.record(CONTEXT, { kind: 'model', label: 'summary' }, (item) => {
      item.modelResponse({ parts: [{ kind: 'text', text: 'No rain.' }] })
      item.modelFailure({ message: 'cannot read Lisbon' })
    })
    expect((await rows(recorder.provider))[0]).not.toHaveProperty('modelCall')
  })

  it('keeps what a model call reported before it threw', async () => {
    const recorder = createHostRecorder()
    await expect(
      recorder.record(CONTEXT, { kind: 'model', label: 'summary' }, (item) => {
        item.modelAttempt({ ts: 1, status: 529 })
        item.modelFailure({ code: 'overloaded', status: 529 })
        throw new Error('gave up')
      }),
    ).rejects.toThrow('gave up')
    const [record] = await rows(recorder.provider)
    expect(record?.outcome).toBe('failed')
    expect(record?.modelCall).toStrictEqual({
      attempts: [{ ts: 1, status: 529 }],
      failure: { code: 'overloaded', status: 529 },
    })
  })

  it('copies only the scope and ids from the context', async () => {
    const store = new MemoryHostRecordStore()
    const put = vi.spyOn(store, 'put')
    const recorder = createHostRecorder({ store })
    await recorder.record(CONTEXT, { kind: 'search', label: 'search' }, () => undefined)
    expect(put.mock.calls[0]?.[0]).toStrictEqual(SCOPE)
    expect(JSON.stringify(await rows(recorder.provider))).not.toContain('user-1')
  })

  it('ignores what the work reports after it ended', async () => {
    const recorder = createHostRecorder()
    let leaked: Parameters<Parameters<typeof recorder.record>[2]>[0] | undefined
    await recorder.record(CONTEXT, { kind: 'search', label: 'search' }, (item) => {
      leaked = item
    })
    leaked?.spend('forecast-query', 5)
    expect((await rows(recorder.provider))[0]?.spend).toBeUndefined()
  })

  it('never fails the work when the store fails, even when onError throws', async () => {
    const broken: HostRecordStore = {
      put: () => Promise.reject(new Error('disk full')),
      read: () => Promise.resolve([]),
      erase: () => Promise.resolve(0),
    }
    const onError = vi.fn<(error: unknown, record: HostRecord) => void>(() => {
      throw new Error('the listener broke too')
    })
    const recorder = createHostRecorder({ store: broken, onError })
    const answer = await recorder.record(CONTEXT, { kind: 'search', label: 'search' }, () => 42)
    expect(answer).toBe(42)
    expect(onError).toHaveBeenCalledTimes(2)
    expect(onError.mock.calls.map(([, record]) => record.outcome)).toStrictEqual([
      'running',
      'completed',
    ])
  })

  it('erases one conversation and answers with how many rows went', async () => {
    const recorder = createHostRecorder()
    const other = { ...CONTEXT, scope: { ...SCOPE, conversationId: conversationId('conv-2') } }
    await recorder.record(CONTEXT, { kind: 'search', label: 'a' }, () => undefined)
    await recorder.record(CONTEXT, { kind: 'search', label: 'b' }, () => undefined)
    await recorder.record(other, { kind: 'search', label: 'c' }, () => undefined)
    expect(await recorder.erase(SCOPE)).toBe(2)
    expect(await rows(recorder.provider)).toStrictEqual([])
    expect(await recorder.provider(other.scope, [RUN])).toHaveLength(1)
  })

  describe('bind', () => {
    it('sends later records to the bound store', async () => {
      const recorder = createHostRecorder()
      const store = new MemoryHostRecordStore()
      expect(recorder.canBind).toBe(true)
      recorder.bind(store)
      recorder.bind(store)
      await recorder.record(CONTEXT, { kind: 'search', label: 'search' }, () => undefined)
      expect(await store.read(SCOPE, [RUN])).toHaveLength(1)
      expect(recorder.canBind).toBe(false)
    })

    it('refuses a recorder created with a store', () => {
      const recorder = createHostRecorder({ store: new MemoryHostRecordStore() })
      expect(recorder.canBind).toBe(false)
      expect(() => recorder.bind(new MemoryHostRecordStore())).toThrow(/created with a store/)
    })

    it('refuses once a record was written', async () => {
      const recorder = createHostRecorder()
      await recorder.record(CONTEXT, { kind: 'search', label: 'search' }, () => undefined)
      expect(() => recorder.bind(new MemoryHostRecordStore())).toThrow(/already written/)
    })
  })
})
