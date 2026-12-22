import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  conversationId,
  principalId,
  runId,
  tenantId,
  traceId,
  type ConversationScopedEvent,
  type RunScopedEvent,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import { StreamHub, type LogRecord, type StreamId } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { inlineText } from '../run/index.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JsonlDiagnosticSink, readJsonlTail } from './jsonl.js'
import { createDiagnosticsReader } from './reader.js'
import { sampleRate } from './sample.js'
import { MemoryDiagnosticSink } from './sink.js'
import { faultAt, traceAt } from './narrow.test-support.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const TRACE_ID = traceId('trace_1')
const PRINCIPAL = principalId('usr_1')
const RUN_ID = runId('run_1')

const CONVERSATION_STREAM: StreamId = {
  scope: 'conversation',
  tenantId: TENANT_ID,
  conversationId: CONVERSATION_ID,
}
const RUN_STREAM: StreamId = {
  scope: 'run',
  tenantId: TENANT_ID,
  conversationId: CONVERSATION_ID,
  runId: RUN_ID,
}

const OTHER_RUN_STREAM: StreamId = { ...RUN_STREAM, runId: runId('run_2') }
const SCOPE = { tenantId: TENANT_ID, conversationId: CONVERSATION_ID }

const open: Array<{ close: () => Promise<void> }> = []

function settle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

afterEach(async () => {
  // Reverse order: a hub's reads must settle before the driver under it closes.
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- that ordering is the point
    await closeable.close()
  }
  open.length = 0
})

function newDriver(): MemoryDriver {
  const driver = new MemoryDriver()
  open.push(driver)
  return driver
}

function newHub(driver: MemoryDriver): StreamHub {
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })
  return hub
}

function runEvent<TPayload>(
  type: string,
  seq: number,
  payload: TPayload,
  trace = TRACE_ID,
): RunScopedEvent<string, TPayload> {
  return {
    id: eventId(`evt_run_${seq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts: 1000 + seq,
    traceId: trace,
    tenantId: TENANT_ID,
    initiator: 'model',
    principal: PRINCIPAL,
    runId: RUN_ID,
    durability: 'durable',
    payload,
  }
}

function conversationEvent<TPayload>(
  type: string,
  seq: number,
  payload: TPayload,
): ConversationScopedEvent<string, TPayload> {
  return {
    id: eventId(`evt_conv_${seq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts: 2000 + seq,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'user',
    principal: PRINCIPAL,
    durability: 'durable',
    payload,
  }
}

async function append(
  driver: MemoryDriver,
  stream: StreamId,
  records: readonly LogRecord[],
): Promise<void> {
  const { handle } = await driver.open(stream)
  await handle.append(records)
  await handle.close()
}

/** The message Node's parser gives for text that is not JSON, which quotes the text. */
function quotingParserError(text: string): string {
  try {
    JSON.parse(text)
  } catch (error) {
    if (error instanceof Error) return `the reply is not JSON: ${error.message}`
  }
  throw new Error('expected the text not to parse')
}

function encoded(event: Parameters<typeof encodeEvent>[0], seq: number): LogRecord {
  return { seq, bytes: encodeEvent(event) }
}

describe('the diagnostics reader', () => {
  /**
   * The property the whole "best effort" argument rests on. A checkpoint would
   * make this a reader the deletion gate could wait for, and a reader that
   * stalls holds a user's deletion. Nothing else in the codebase would catch a
   * regression here, because saving a checkpoint is what every other reader is
   * supposed to do.
   */
  it('never saves a checkpoint', async () => {
    const driver = newDriver()
    const save = vi.spyOn(driver, 'saveCheckpoint')
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()

    await append(driver, RUN_STREAM, [
      encoded(runEvent('run.started', 1, {}), 1),
      encoded(runEvent('step.started', 2, {}), 2),
    ])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    expect(save).not.toHaveBeenCalled()
    expect(sink.records).toHaveLength(2)
  })

  it('leaves no checkpoint row behind for a gate to find', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    await append(driver, RUN_STREAM, [encoded(runEvent('run.started', 1, {}), 1)])

    const reader = createDiagnosticsReader({ driver, hub, sink: new MemoryDiagnosticSink() })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    expect(await driver.listCheckpoints(RUN_STREAM)).toStrictEqual([])
  })

  /**
   * A run stream is short and lives once, so joining part-way would hand over
   * half a trace — the same half-kept trace that sampling on `traceId` exists
   * to avoid.
   */
  it('reads a run stream from its beginning', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    await append(driver, RUN_STREAM, [
      encoded(runEvent('run.started', 1, {}), 1),
      encoded(runEvent('step.started', 2, {}), 2),
      encoded(runEvent('step.completed', 3, {}), 3),
    ])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    expect(sink.records.map((_unused, index) => traceAt(sink.records, index).type)).toStrictEqual([
      'run.started',
      'step.started',
      'step.completed',
    ])
  })

  /**
   * A conversation stream is long-lived and its history is not what anyone is
   * debugging, so it joins at the end — and drops what came before without
   * decoding it.
   */
  it('joins a conversation stream at the end', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    await append(driver, CONVERSATION_STREAM, [
      encoded(conversationEvent('message.appended', 1, {}), 1),
      encoded(conversationEvent('message.appended', 2, {}), 2),
    ])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await reader.follow(CONVERSATION_STREAM)
    expect(sink.records).toStrictEqual([])

    await append(driver, CONVERSATION_STREAM, [
      encoded(conversationEvent('message.appended', 3, {}), 3),
    ])
    await vi.waitFor(() => expect(sink.records).toHaveLength(1))
    await reader.stop()

    expect(traceAt(sink.records, 0).seq).toBe(3)
  })

  it('keeps a sampled trace and drops one that misses the rate', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    // `trace_kept` sits at 0.531 and `trace_drop` at 0.849.
    await append(driver, RUN_STREAM, [
      encoded(runEvent('run.started', 1, {}, traceId('trace_kept')), 1),
      encoded(runEvent('run.started', 2, {}, traceId('trace_drop')), 2),
    ])

    const reader = createDiagnosticsReader({ driver, hub, sink, sample: sampleRate(0.7) })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    expect(sink.records).toHaveLength(1)
    expect(traceAt(sink.records, 0).traceId).toBe('trace_kept')
  })

  it('carries content as shape and never as bytes', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    await append(driver, RUN_STREAM, [
      encoded(
        runEvent('tool.call.completed', 1, {
          result: inlineText('the secret answer is 42', ['tool-io']),
        }),
        1,
      ),
    ])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    const record = traceAt(sink.records, 0)
    expect(record.content).toHaveLength(1)
    expect(record.content[0]?.bytes).toBe(23)
    expect(JSON.stringify(record)).not.toContain('the secret answer')
  })

  it('reads the failure block off a *.failed', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    await append(driver, RUN_STREAM, [
      encoded(
        runEvent('model.response.failed', 1, {
          code: 'overloaded',
          message: 'the provider is busy',
          retriable: true,
        }),
        1,
      ),
    ])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    const record = traceAt(sink.records, 0)
    expect(record.severity).toBe('error')
    expect(record.failure).toStrictEqual({ code: 'overloaded', retriable: true })
  })

  /**
   * A failure's message is free text that can quote content. Node's JSON parser
   * quotes the text it was given, and a tool writes whatever it likes.
   */
  it.each([
    ['run.failed', { code: 'reply-invalid', message: quotingParserError('my salary is 90000') }],
    ['tool.call.failed', { code: 'tool-threw', message: 'no account for my salary is 90000' }],
  ])('keeps back the message of a %s, which can quote content', async (type, payload) => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    await append(driver, RUN_STREAM, [encoded(runEvent(type, 1, payload), 1)])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    expect(traceAt(sink.records, 0).failure).toStrictEqual({ code: payload.code })
    expect(JSON.stringify(sink.records)).not.toContain('my salary')
  })

  it('sends the message when the host asks for it', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    const payload = { code: 'overloaded', message: 'the provider is busy', retriable: true }
    await append(driver, RUN_STREAM, [encoded(runEvent('model.response.failed', 1, payload), 1)])

    const reader = createDiagnosticsReader({ driver, hub, sink, revealErrorMessages: true })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    expect(traceAt(sink.records, 0).failure).toStrictEqual(payload)
  })

  it('does not quote a record that is not JSON', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    const bytes = new TextEncoder().encode('my salary is 90000')
    await append(driver, RUN_STREAM, [{ seq: 1, bytes }])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    expect(faultAt(sink.records, 0).detail).toMatchObject({
      kind: 'unreadable-record',
      issues: ['record is not JSON'],
    })
  })

  /**
   * A projection stops at a record it cannot read, because there is a
   * checkpoint behind it to protect. This reader has none, and stopping would
   * cost the rest of the trace for nothing.
   */
  it('reports an unreadable record and keeps going', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    await append(driver, RUN_STREAM, [
      encoded(runEvent('run.started', 1, {}), 1),
      { seq: 2, bytes: new TextEncoder().encode('not an event at all') },
      encoded(runEvent('run.completed', 3, {}), 3),
    ])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await reader.follow(RUN_STREAM)
    await reader.stop()

    const kinds = sink.records.map((record) => record.kind)
    expect(kinds).toStrictEqual(['trace', 'fault', 'trace'])
    const fault = faultAt(sink.records, 1)
    expect(fault.detail.kind).toBe('unreadable-record')
  })

  it('picks up a run stream that starts after it began watching', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()

    const reader = createDiagnosticsReader({
      driver,
      hub,
      sink,
      discoveryIntervalMs: 5,
    })
    await reader.followConversation({ tenantId: TENANT_ID, conversationId: CONVERSATION_ID })

    await append(driver, RUN_STREAM, [encoded(runEvent('run.started', 1, {}), 1)])
    await vi.waitFor(() => expect(sink.records).toHaveLength(1))
    await reader.stop()

    expect(traceAt(sink.records, 0).type).toBe('run.started')
  })

  it('starts one discovery loop however many times it is asked, and unfollow stops it', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    const listStreams = vi.spyOn(driver, 'listStreams')

    const reader = createDiagnosticsReader({ driver, hub, sink, discoveryIntervalMs: 5 })
    await reader.followConversation(SCOPE)
    await reader.followConversation(SCOPE)
    await reader.followConversation(SCOPE)
    await reader.unfollowConversation(SCOPE)

    // Nothing is looking any more. A second loop that survived would keep listing.
    const listed = listStreams.mock.calls.length
    await settle(40)
    expect(listStreams.mock.calls.length).toBe(listed)
    await reader.stop()
  })

  it('hands over nothing more from a conversation it unfollowed', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    await append(driver, RUN_STREAM, [encoded(runEvent('run.started', 1, {}), 1)])

    const reader = createDiagnosticsReader({ driver, hub, sink, discoveryIntervalMs: 5 })
    await reader.followConversation(SCOPE)
    await vi.waitFor(() => expect(sink.records).toHaveLength(1))
    await reader.unfollowConversation(SCOPE)

    await append(driver, RUN_STREAM, [encoded(runEvent('model.request.started', 2, {}), 2)])
    await append(driver, OTHER_RUN_STREAM, [encoded(runEvent('run.started', 1, {}), 1)])
    await settle(40)
    await reader.stop()

    expect(sink.records).toHaveLength(1)
  })

  it('can follow a conversation again after unfollowing it', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()

    const reader = createDiagnosticsReader({ driver, hub, sink, discoveryIntervalMs: 5 })
    await reader.followConversation(SCOPE)
    await reader.unfollowConversation(SCOPE)
    await reader.followConversation(SCOPE)

    await append(driver, RUN_STREAM, [encoded(runEvent('run.started', 1, {}), 1)])
    await vi.waitFor(() => expect(sink.records).toHaveLength(1))
    await reader.stop()

    expect(traceAt(sink.records, 0).type).toBe('run.started')
  })

  it('is safe to unfollow a conversation it never followed', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const reader = createDiagnosticsReader({ driver, hub, sink: new MemoryDiagnosticSink() })
    await expect(reader.unfollowConversation(SCOPE)).resolves.toBeUndefined()
    await reader.stop()
  })

  it('does not follow the same stream twice', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new MemoryDiagnosticSink()
    await append(driver, RUN_STREAM, [encoded(runEvent('run.started', 1, {}), 1)])

    const reader = createDiagnosticsReader({ driver, hub, sink })
    await Promise.all([reader.follow(RUN_STREAM), reader.follow(RUN_STREAM)])
    await reader.follow(RUN_STREAM)
    await reader.stop()

    expect(sink.records).toHaveLength(1)
  })

  /**
   * The two halves together: what the reader produces has to survive being
   * written to a file and read back. Everything else here checks the reader
   * against a sink that keeps objects in memory, where a record that would not
   * serialize looks fine.
   */
  it('writes records a file can hold and give back', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'whorl-diagnostics-reader-'))
    const path = join(directory, 'diagnostics.jsonl')
    const driver = newDriver()
    const hub = newHub(driver)
    const sink = new JsonlDiagnosticSink({ path })

    await append(driver, RUN_STREAM, [
      encoded(runEvent('run.started', 1, {}), 1),
      encoded(
        runEvent('tool.call.completed', 2, {
          result: inlineText('the secret answer is 42', ['tool-io']),
        }),
        2,
      ),
      encoded(runEvent('run.failed', 3, { code: 'overloaded', message: 'busy' }), 3),
    ])

    try {
      const reader = createDiagnosticsReader({ driver, hub, sink })
      await reader.follow(RUN_STREAM)
      await reader.stop()
      await sink.close()

      const records = await readJsonlTail(path)
      expect(records.map((record) => record.kind)).toStrictEqual(['trace', 'trace', 'trace'])
      expect(traceAt(records, 2).failure?.code).toBe('overloaded')
      expect(traceAt(records, 1).content[0]?.bytes).toBe(23)
      // The whole point, checked on the bytes that actually reached the disk.
      expect(await readFile(path, 'utf8')).not.toContain('the secret answer')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('survives a destination that throws', async () => {
    const driver = newDriver()
    const hub = newHub(driver)
    await append(driver, RUN_STREAM, [
      encoded(runEvent('run.started', 1, {}), 1),
      encoded(runEvent('run.completed', 2, {}), 2),
    ])

    let seen = 0
    const reader = createDiagnosticsReader({
      driver,
      hub,
      sink: {
        emit: () => {
          seen += 1
          throw new Error('the destination is down')
        },
      },
    })
    await expect(reader.follow(RUN_STREAM)).resolves.toBeUndefined()
    await reader.stop()

    expect(seen).toBe(2)
  })
})
