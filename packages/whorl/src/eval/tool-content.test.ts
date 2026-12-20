/**
 * A scorer that reads a tool's arguments and result. The fold tests use
 * handcrafted events and a driver that counts its reads. The last group runs the
 * whole projection over a memory driver, so a blob-backed result travels the path
 * a host's would.
 */

import {
  conversationId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  type ContentPart,
  type DurableEvent,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import { type ContentTag } from '../events/tags.js'
import {
  StreamHub,
  type ConversationScope,
  type StorageDriver,
  type StreamId,
} from '../log/index.js'
import { type StreamStart } from '../log/projection.js'
import { MemoryDriver } from '../memory/index.js'
import {
  inlineText,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
} from '../run/index.js'
import { sha256 } from '../run/content.js'
import { describe, expect, it } from 'vitest'
import { createScoringFold, type ScoringFoldOptions } from './fold.js'
import { createScoringProjection } from './projection.js'
import type { ScoreRecord } from './record.js'
import type { RunSummary, ToolCallContent, ToolContentScorer } from './scorer.js'
import { runCompleted } from './scorers.js'
import { MemoryEvalStore } from './store.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const RUN_ID = runId('run_1')
const SCOPE: ConversationScope = { tenantId: TENANT_ID, conversationId: CONVERSATION_ID }
const RUN_STREAM = { scope: 'run', ...SCOPE, runId: RUN_ID } as const satisfies StreamId

let nextSeq = 0

function event(type: string, payload: unknown, callId?: string): DurableEvent {
  nextSeq += 1
  return {
    id: eventId(`evt_${nextSeq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq: nextSeq,
    ts: 1000 + nextSeq,
    traceId: traceId('trace_1'),
    tenantId: TENANT_ID,
    initiator: 'system',
    principal: principalId('usr_1'),
    runId: RUN_ID,
    durability: 'durable',
    ...(callId === undefined ? {} : { toolCallId: toolCallId(callId) }),
    payload,
  }
}

const args = (text: string, tags: readonly ContentTag[] = ['tool-io']): ContentPart =>
  inlineText(text, tags, 'application/json')

function requested(callId: string, name: string, part: ContentPart): DurableEvent {
  return event(TOOL_CALL_REQUESTED, { name, arguments: part }, callId)
}

function completed(callId: string, name: string, result: ContentPart, isError = false) {
  return event(
    TOOL_CALL_COMPLETED,
    { name, result, isError, durationMs: 5, fulfilledBy: { kind: 'tool' } },
    callId,
  )
}

const ended = () => event(RUN_COMPLETED, { stepCount: 1 })

/** A scorer that keeps what it was handed, and declares what the test says. */
function reader(
  tools: readonly string[],
  revealTags: readonly ContentTag[] = ['tool-io'],
): { scorer: ToolContentScorer; seen: Array<readonly ToolCallContent[]> } {
  const seen: Array<readonly ToolCallContent[]> = []
  return {
    seen,
    scorer: {
      id: 'test/reader',
      version: 1,
      toolContent: { tools, revealTags },
      score: (_run: RunSummary, toolCalls) => {
        seen.push(toolCalls)
        return { value: toolCalls.length }
      },
    },
  }
}

/** A driver holding the given blobs, which counts reads and refuses everything else. */
function blobDriver(blobs: Readonly<Record<string, string | Uint8Array | Error>> = {}): {
  driver: StorageDriver
  reads: string[]
} {
  const reads: string[] = []
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const driver = {
    read: () => Promise.reject(new Error('a fold only reads blobs here')),
    readBlob: (_scope: ConversationScope, uri: string) => {
      reads.push(uri)
      const held = blobs[uri]
      if (held === undefined) return Promise.resolve(undefined)
      if (held instanceof Error) return Promise.reject(held)
      return Promise.resolve(typeof held === 'string' ? new TextEncoder().encode(held) : held)
    },
  } as unknown as StorageDriver
  return { driver, reads }
}

function start(driver: StorageDriver, signal = new AbortController().signal): StreamStart {
  return { stream: RUN_STREAM, checkpointSeq: 0, driver, signal }
}

async function foldAll(
  events: readonly DurableEvent[],
  scorers: ScoringFoldOptions['scorers'],
  driver: StorageDriver = blobDriver().driver,
  signal?: AbortSignal,
): Promise<readonly ScoreRecord[]> {
  const fold = await createScoringFold(start(driver, signal), { reader: 'scores', scorers })
  const rows: ScoreRecord[] = []
  for (const one of events) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- events fold in stream order
    rows.push(...(await fold.fold(one)))
  }
  return rows
}

function ref(uri: string, tags: readonly ContentTag[] = ['tool-io'], text = 'x'): ContentPart {
  const inline = inlineText(text, tags)
  return {
    kind: 'ref',
    uri,
    mediaType: inline.mediaType,
    bytes: inline.bytes,
    hash: inline.hash,
    tags,
  }
}

describe('what a scorer is handed', () => {
  it('gets the arguments and result of the tools it named, in request order', async () => {
    const { scorer, seen } = reader(['get_forecast'])
    const rows = await foldAll(
      [
        event(RUN_STARTED, { runKind: 'conversation' }),
        requested('call_1', 'get_forecast', args('{"city":"Oslo"}')),
        completed('call_1', 'get_forecast', args('{"high":4}')),
        requested('call_2', 'get_forecast', args('{"city":"Lima"}')),
        completed('call_2', 'get_forecast', args('no such station'), true),
        ended(),
      ],
      [scorer],
    )

    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject([
      {
        toolCallId: 'call_1',
        name: 'get_forecast',
        outcome: 'completed',
        isError: false,
        arguments: { state: 'revealed', text: '{"city":"Oslo"}' },
        result: { state: 'revealed', text: '{"high":4}' },
      },
      {
        toolCallId: 'call_2',
        isError: true,
        arguments: { state: 'revealed', text: '{"city":"Lima"}' },
        result: { state: 'revealed', text: 'no such station' },
      },
    ])
    expect(rows[0]?.outcome).toEqual({ state: 'scored', value: 2 })
  })

  it('never hands a scorer a tool it did not name', async () => {
    const forecast = reader(['get_forecast'])
    const alerts = reader(['list_alerts'])
    await foldAll(
      [
        requested('call_1', 'get_forecast', args('{}')),
        completed('call_1', 'get_forecast', args('forecast')),
        requested('call_2', 'list_alerts', args('{}')),
        completed('call_2', 'list_alerts', args('alerts')),
        requested('call_3', 'send_note', args('{}')),
        completed('call_3', 'send_note', args('note')),
        ended(),
      ],
      [forecast.scorer, alerts.scorer],
    )

    expect(forecast.seen[0]?.map((call) => call.name)).toEqual(['get_forecast'])
    expect(alerts.seen[0]?.map((call) => call.name)).toEqual(['list_alerts'])
  })

  it('leaves the result off a call that failed, was denied, or never closed', async () => {
    const { scorer, seen } = reader(['get_forecast'])
    await foldAll(
      [
        requested('call_1', 'get_forecast', args('{"city":"a"}')),
        event(
          TOOL_CALL_FAILED,
          { name: 'get_forecast', code: 'timeout', message: 'slow', durationMs: 9 },
          'call_1',
        ),
        requested('call_2', 'get_forecast', args('{"city":"b"}')),
        event(TOOL_CALL_DENIED, { code: 'unknown-tool', message: 'no' }, 'call_2'),
        requested('call_3', 'get_forecast', args('{"city":"c"}')),
        event(RUN_CANCELLED, { reason: 'user' }),
      ],
      [scorer],
    )

    const calls = seen[0] ?? []
    expect(calls.map((call) => call.outcome)).toEqual(['failed', 'denied', 'unfinished'])
    expect(calls.map((call) => call.result)).toEqual([undefined, undefined, undefined])
    expect(calls.map((call) => call.arguments?.state)).toEqual(['revealed', 'revealed', 'revealed'])
  })

  it('keeps the result of a call whose request fell outside the read window', async () => {
    const { scorer, seen } = reader(['get_forecast'])
    await foldAll([completed('call_1', 'get_forecast', args('sunny')), ended()], [scorer])

    expect(seen[0]?.[0]).toMatchObject({ outcome: 'completed', result: { text: 'sunny' } })
    expect(seen[0]?.[0]?.arguments).toBeUndefined()
  })

  it('hands an empty list when the run never called the tool', async () => {
    const { scorer, seen } = reader(['get_forecast'])
    await foldAll([ended()], [scorer])
    expect(seen).toEqual([[]])
  })
})

describe('the tag policy', () => {
  async function resultOf(part: ContentPart, revealTags: readonly ContentTag[] = ['tool-io']) {
    const { driver, reads } = blobDriver({ 'blob:held': 'the bytes' })
    const { scorer, seen } = reader(['get_forecast'], revealTags)
    await foldAll([completed('call_1', 'get_forecast', part), ended()], [scorer], driver)
    return { result: seen[0]?.[0]?.result, reads }
  }

  it('withholds a tag the scorer did not declare, keeping the metadata', async () => {
    const part = args('kept private', ['internal'])
    const { result } = await resultOf(part)
    expect(result).toEqual({
      state: 'withheld',
      mediaType: part.mediaType,
      bytes: part.bytes,
      hash: part.hash,
      tags: ['internal'],
    })
  })

  it('withholds untagged content, whatever the scorer declared', async () => {
    const { result } = await resultOf(args('unlabelled', []), [
      'tool-io',
      'internal',
      'user-content',
      'model-output',
    ])
    expect(result?.state).toBe('withheld')
  })

  it('withholds a dropped secret even from a scorer that declares the tag', async () => {
    const inline = inlineText('gone', ['secret'])
    const dropped: ContentPart = {
      kind: 'dropped',
      mediaType: inline.mediaType,
      bytes: inline.bytes,
      hash: inline.hash,
      tags: ['secret'],
    }
    const { result } = await resultOf(dropped, ['secret'])
    expect(result?.state).toBe('withheld')
  })

  it('never fetches a blob the policy withholds', async () => {
    const { result, reads } = await resultOf(ref('blob:held', ['internal']))
    expect(result?.state).toBe('withheld')
    expect(reads).toEqual([])
  })

  it('gives each scorer its own answer for the same part', async () => {
    const open = reader(['get_forecast'], ['tool-io'])
    const closed = reader(['get_forecast'], ['model-output'])
    await foldAll(
      [completed('call_1', 'get_forecast', args('sunny')), ended()],
      [open.scorer, closed.scorer],
    )
    expect(open.seen[0]?.[0]?.result?.state).toBe('revealed')
    expect(closed.seen[0]?.[0]?.result?.state).toBe('withheld')
  })
})

describe('a result held in a blob', () => {
  const events = (part: ContentPart) => [
    requested('call_1', 'get_forecast', args('{}')),
    completed('call_1', 'get_forecast', part),
    ended(),
  ]

  it('reads the blob once across scorers that share it', async () => {
    const { driver, reads } = blobDriver({ 'blob:held': '{"high":4}' })
    const first = reader(['get_forecast'])
    const second = reader(['get_forecast'])
    await foldAll(events(ref('blob:held')), [first.scorer, second.scorer], driver)

    expect(first.seen[0]?.[0]?.result).toMatchObject({ state: 'revealed', text: '{"high":4}' })
    expect(second.seen[0]?.[0]?.result).toMatchObject({ state: 'revealed', text: '{"high":4}' })
    expect(reads).toEqual(['blob:held'])
  })

  it('says a blob is missing, and still scores', async () => {
    const { scorer, seen } = reader(['get_forecast'])
    const rows = await foldAll(events(ref('blob:gone')), [scorer])
    expect(seen[0]?.[0]?.result).toMatchObject({ state: 'unavailable', reason: 'missing' })
    expect(rows).toHaveLength(1)
  })

  it('says a failed read is unreadable, and the reader keeps going', async () => {
    const { driver } = blobDriver({ 'blob:bad': new Error('disk on fire') })
    const { scorer, seen } = reader(['get_forecast'])
    const rows = await foldAll(events(ref('blob:bad')), [scorer], driver)
    expect(seen[0]?.[0]?.result).toMatchObject({ state: 'unavailable', reason: 'unreadable' })
    expect(rows).toHaveLength(1)
  })

  it('says bytes that are not text are unreadable', async () => {
    const { driver } = blobDriver({ 'blob:png': new Uint8Array([0xff, 0xfe, 0x00]) })
    const { scorer, seen } = reader(['get_forecast'])
    await foldAll(events(ref('blob:png')), [scorer], driver)
    expect(seen[0]?.[0]?.result).toMatchObject({ state: 'unavailable', reason: 'unreadable' })
  })

  it('rejects when the projection is stopping, so the next start folds the ending again', async () => {
    const { driver } = blobDriver({ 'blob:bad': new Error('driver closed') })
    const stopping = new AbortController()
    stopping.abort()
    const { scorer, seen } = reader(['get_forecast'])
    await expect(
      foldAll(events(ref('blob:bad')), [scorer], driver, stopping.signal),
    ).rejects.toThrow('driver closed')
    expect(seen).toEqual([])
  })
})

describe('the row', () => {
  it('holds the verdict and none of the content', async () => {
    const scorer: ToolContentScorer = {
      id: 'test/forecast-is-positive',
      version: 1,
      toolContent: { tools: ['get_forecast'], revealTags: ['tool-io'] },
      score: (_run, [call]) => {
        if (call?.result?.state !== 'revealed') return undefined
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const { high } = JSON.parse(call.result.text) as { high: number }
        return { value: high, passed: high > 0 }
      },
    }
    const rows = await foldAll(
      [completed('call_1', 'get_forecast', args('{"high":4}')), ended()],
      [scorer],
    )
    expect(rows[0]).toMatchObject({
      scorerId: 'test/forecast-is-positive',
      outcome: { state: 'scored', value: 4, passed: true },
    })
    expect(JSON.stringify(rows[0])).not.toContain('high')
  })

  it('keeps a throw off the stream, and its message off the row', async () => {
    const scorer: ToolContentScorer = {
      id: 'test/parses',
      version: 1,
      toolContent: { tools: ['get_forecast'], revealTags: ['tool-io'] },
      score: (_run, [call]) => {
        JSON.parse(call?.result?.state === 'revealed' ? call.result.text : '')
        return { value: 1 }
      },
    }
    const rows = await foldAll(
      [completed('call_1', 'get_forecast', args('home address, not json')), ended()],
      [scorer],
    )
    expect(rows[0]?.outcome).toEqual({
      state: 'failed',
      message: 'SyntaxError thrown while reading tool content',
    })
  })

  it('declines with no row', async () => {
    const scorer: ToolContentScorer = {
      id: 'test/declines',
      version: 1,
      toolContent: { tools: ['get_forecast'], revealTags: ['tool-io'] },
      score: () => undefined,
    }
    expect(await foldAll([ended()], [scorer])).toEqual([])
  })

  it('writes rows in the order the scorers were given, beside a plain scorer', async () => {
    const { scorer } = reader(['get_forecast'])
    const rows = await foldAll([ended()], [runCompleted, scorer])
    expect(rows.map((one) => one.scorerId)).toEqual([runCompleted.id, scorer.id])
  })
})

describe('a set of scorers that declares nothing', () => {
  it('folds without waiting and never touches a blob', async () => {
    const { driver, reads } = blobDriver({ 'blob:held': 'x' })
    const fold = await createScoringFold(start(driver), {
      reader: 'scores',
      scorers: [runCompleted],
    })
    await fold.fold(completed('call_1', 'get_forecast', ref('blob:held')))
    const rows = fold.fold(ended())
    expect(rows).toBeInstanceOf(Array)
    expect(reads).toEqual([])
  })
})

describe('the scoring projection', () => {
  it('lands a verdict on a blob-backed result as a row in the store', async () => {
    const driver = new MemoryDriver()
    const text = '{"high":4}'
    const bytes = new TextEncoder().encode(text)
    const uri = await driver.putBlob(SCOPE, { hash: sha256(bytes), bytes })

    nextSeq = 0
    const { handle } = await driver.open(RUN_STREAM)
    await handle.append(
      [
        event(RUN_STARTED, { runKind: 'conversation' }),
        requested('call_1', 'get_forecast', args('{"city":"Oslo"}')),
        completed('call_1', 'get_forecast', ref(uri, ['tool-io'], text)),
        ended(),
      ].map((one) => ({ seq: one.seq, bytes: encodeEvent(one) })),
    )
    await handle.close()

    const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
    const store = new MemoryEvalStore()
    const scorer: ToolContentScorer = {
      id: 'test/forecast-above-freezing',
      version: 1,
      toolContent: { tools: ['get_forecast'], revealTags: ['tool-io'] },
      score: (_run, calls) => {
        const result = calls[0]?.result
        if (result?.state !== 'revealed') throw new Error('no result to read')
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const { high } = JSON.parse(result.text) as { high: number }
        return { value: high, passed: high > 0 }
      },
    }
    const projection = createScoringProjection({ driver, hub, store, scorers: [scorer] })
    try {
      await projection.follow(RUN_STREAM)
      expect(store.records()).toMatchObject([
        {
          scorerId: 'test/forecast-above-freezing',
          runId: RUN_ID,
          outcome: { state: 'scored', value: 4, passed: true },
        },
      ])
    } finally {
      await projection.stop()
      await hub.close()
      await driver.close()
    }
  })
})
