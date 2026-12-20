import {
  conversationId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  type ConversationScopedEvent,
  type RunScopedEvent,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import { CONVERSATION_DELETION_MARKED } from '../conversation/index.js'
import { StreamHub, type LogRecord, type StreamId } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import {
  inlineText,
  MODEL_RESPONSE_COMPLETED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_STARTED,
  type ToolCallCompletedPayload,
  type ToolCallStartedPayload,
} from '../run/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { readerLag } from './lag.js'
import { AuditStoppedError, createAuditProjection, UnreadableRecordError } from './projection.js'
import type { AuditRecord } from './record.js'
import { MemoryAuditStore, type AuditBatch, type AuditStore } from './store.js'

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

const STARTED: ToolCallStartedPayload = {
  name: 'send_email',
  idempotencyKey: 'key_1',
  effectful: true,
  honorsIdempotencyKey: true,
}
const COMPLETED: ToolCallCompletedPayload = {
  name: 'send_email',
  result: inlineText('sent', ['tool-io']),
  isError: false,
  durationMs: 5,
  fulfilledBy: { kind: 'tool' },
}

function runEvent<TPayload>(
  type: string,
  seq: number,
  payload: TPayload,
): RunScopedEvent<string, TPayload> {
  return {
    id: eventId(`evt_run_${seq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts: 1000 + seq,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'model',
    principal: PRINCIPAL,
    runId: RUN_ID,
    durability: 'durable',
    payload,
  }
}

/** A tool event, which is the only kind that names a call. */
function toolEvent<TPayload>(
  type: string,
  seq: number,
  payload: TPayload,
): RunScopedEvent<string, TPayload> {
  return { ...runEvent(type, seq, payload), toolCallId: toolCallId('call_1') }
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
    initiator: 'system',
    principal: PRINCIPAL,
    durability: 'durable',
    payload,
  }
}

const open: Array<{ close: () => Promise<void> }> = []

async function newDriver(): Promise<MemoryDriver> {
  const driver = new MemoryDriver()
  open.push(driver)
  return Promise.resolve(driver)
}

function newHub(driver: MemoryDriver): StreamHub {
  // A short backstop so a test that waits for live records is not waiting on
  // the default schedule.
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })
  return hub
}

/** Appends already-encoded events, since these tests write no run of their own. */
async function append(
  driver: MemoryDriver,
  stream: StreamId,
  records: readonly LogRecord[],
): Promise<void> {
  const { handle } = await driver.open(stream)
  await handle.append(records)
  await handle.close()
}

function encoded(event: RunScopedEvent | ConversationScopedEvent): LogRecord {
  return { seq: event.seq, bytes: encodeEvent(event) }
}

afterEach(async () => {
  // Reverse order: a hub's reads must settle before the driver under it closes.
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- that ordering is the point
    await closeable.close()
  }
  open.length = 0
})

describe('folding a stream', () => {
  it('records what is in scope, skips what is not, and checkpoints past both', async () => {
    const driver = await newDriver()
    await append(driver, RUN_STREAM, [
      encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED)),
      encoded(runEvent(MODEL_RESPONSE_COMPLETED, 2, { stopReason: 'end' })),
      encoded(toolEvent(TOOL_CALL_COMPLETED, 3, COMPLETED)),
    ])

    const store = new MemoryAuditStore()
    const audit = createAuditProjection({ driver, hub: newHub(driver), store })
    await audit.follow(RUN_STREAM)

    expect(store.records().map((record) => record.type)).toEqual([
      TOOL_CALL_STARTED,
      TOOL_CALL_COMPLETED,
    ])
    // The model response is out of scope, and the checkpoint still moves past
    // it — otherwise a quiet stream would never advance.
    expect(await driver.loadCheckpoint('audit', RUN_STREAM)).toBe(3)
    expect(audit.position(RUN_STREAM)).toBe(3)
    await audit.stop()
  })

  it('picks up where it left off instead of folding history again', async () => {
    const driver = await newDriver()
    await append(driver, RUN_STREAM, [encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED))])

    const first = createAuditProjection({
      driver,
      hub: newHub(driver),
      store: new MemoryAuditStore(),
    })
    await first.follow(RUN_STREAM)
    await first.stop()

    await append(driver, RUN_STREAM, [encoded(toolEvent(TOOL_CALL_COMPLETED, 2, COMPLETED))])

    const secondStore = new MemoryAuditStore()
    const second = createAuditProjection({ driver, hub: newHub(driver), store: secondStore })
    await second.follow(RUN_STREAM)

    expect(secondStore.records().map((record) => record.seq)).toEqual([2])
    await second.stop()
  })

  it('leaves one record when a crash makes it fold the same event twice', async () => {
    const driver = await newDriver()
    await append(driver, RUN_STREAM, [encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED))])

    // A crash between the store write and the checkpoint: the record is
    // durable, the checkpoint still says 0, and the restart re-reads it.
    const store = new MemoryAuditStore()
    const before = createAuditProjection({ driver, hub: newHub(driver), store })
    await before.follow(RUN_STREAM)
    await before.stop()
    await driver.saveCheckpoint('audit', RUN_STREAM, 0)

    const folded = structuredClone(store.records())
    const after = createAuditProjection({ driver, hub: newHub(driver), store })
    await after.follow(RUN_STREAM)

    // Not just "one row" — the same row. A record whose id or contents shifted
    // between folds would give a store keyed on the id two different answers.
    expect(store.records()).toEqual(folded)
    expect(store.size).toBe(1)
    await after.stop()
  })

  it('refuses to say it holds a position it stopped before reaching', async () => {
    const driver = await newDriver()
    const audit = createAuditProjection({
      driver,
      hub: newHub(driver),
      store: new MemoryAuditStore(),
    })
    await audit.follow(RUN_STREAM)

    const waiting = audit.waitFor(RUN_STREAM, 5)
    await audit.stop()

    await expect(waiting).rejects.toThrow(AuditStoppedError)
    await expect(audit.waitFor(RUN_STREAM, 5)).rejects.toThrow(AuditStoppedError)
  })

  it('follows a stream live, past where it was when it joined', async () => {
    const driver = await newDriver()
    const store = new MemoryAuditStore()
    const audit = createAuditProjection({ driver, hub: newHub(driver), store })
    await audit.follow(RUN_STREAM)
    expect(store.size).toBe(0)

    await append(driver, RUN_STREAM, [encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED))])
    await audit.waitFor(RUN_STREAM, 1)

    expect(store.records().map((record) => record.type)).toEqual([TOOL_CALL_STARTED])
    await audit.stop()
  })
})

describe('the ordering rule', () => {
  it('leaves the checkpoint where it was when the records could not be written', async () => {
    const driver = await newDriver()
    await append(driver, RUN_STREAM, [encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED))])

    const broken: AuditStore = {
      append: () => Promise.reject(new Error('disk full')),
    }
    const errors: unknown[] = []
    const audit = createAuditProjection({
      driver,
      hub: newHub(driver),
      store: broken,
      onError: (error) => errors.push(error),
    })

    await expect(audit.follow(RUN_STREAM)).rejects.toThrow('disk full')
    // The one dangerous mistake in this design is a checkpoint ahead of the
    // work it claims: deletion would then destroy a record nobody read.
    expect(await driver.loadCheckpoint('audit', RUN_STREAM)).toBe(0)
    expect(errors).toHaveLength(1)
    await audit.stop()
  })

  it('skips its own checkpoint write when the store made it durable already', async () => {
    const driver = await newDriver()
    await append(driver, RUN_STREAM, [encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED))])

    const seen: AuditBatch[] = []
    const coupled: AuditStore = {
      savesCheckpoint: true,
      append: (batch) => {
        seen.push(batch)
        return Promise.resolve()
      },
    }
    const audit = createAuditProjection({ driver, hub: newHub(driver), store: coupled })
    await audit.follow(RUN_STREAM)

    expect(seen.map((batch) => batch.throughSeq)).toEqual([1])
    // Untouched: a coupled store writes the row itself, in the same transaction.
    expect(await driver.loadCheckpoint('audit', RUN_STREAM)).toBe(0)
    await audit.stop()
  })

  it('resumes from the position a coupled store wrote, not from the start', async () => {
    const driver = await newDriver()
    await append(driver, RUN_STREAM, [encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED))])

    const folded: number[] = []
    // A store that keeps its own records and its own checkpoint together. Only
    // SQLite's one-transaction-at-a-time rule stops a real one writing the row
    // through the driver like this.
    const coupled: AuditStore = {
      savesCheckpoint: true,
      append: async (batch) => {
        for (const record of batch.records) folded.push(record.seq)
        await driver.saveCheckpoint(batch.reader, batch.stream, batch.throughSeq)
      },
    }

    const before = createAuditProjection({ driver, hub: newHub(driver), store: coupled })
    await before.follow(RUN_STREAM)
    await before.stop()

    const after = createAuditProjection({ driver, hub: newHub(driver), store: coupled })
    await after.follow(RUN_STREAM)

    expect(folded).toEqual([1])
    await after.stop()
  })
})

describe('a record it cannot read', () => {
  it('stops the stream there, keeping everything before it', async () => {
    const driver = await newDriver()
    await append(driver, RUN_STREAM, [
      encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED)),
      { seq: 2, bytes: new TextEncoder().encode('{"ev":99,"type":"tool.call.completed"}') },
      encoded(toolEvent(TOOL_CALL_COMPLETED, 3, COMPLETED)),
    ])

    const store = new MemoryAuditStore()
    const audit = createAuditProjection({ driver, hub: newHub(driver), store })

    await expect(audit.follow(RUN_STREAM)).rejects.toThrow(UnreadableRecordError)
    expect(store.records().map((record) => record.seq)).toEqual([1])
    // Stopped at the bad record, not past it. Reading on would leave a hole
    // nothing would ever know about.
    expect(await driver.loadCheckpoint('audit', RUN_STREAM)).toBe(1)
    await audit.stop()
  })
})

describe('following a conversation', () => {
  it('finds the run streams under it, including one that starts later', async () => {
    const driver = await newDriver()
    await append(driver, CONVERSATION_STREAM, [
      encoded(conversationEvent('message.appended', 1, { text: 'hello' })),
    ])
    await append(driver, RUN_STREAM, [encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED))])

    const store = new MemoryAuditStore()
    const audit = createAuditProjection({
      driver,
      hub: newHub(driver),
      store,
      discoveryIntervalMs: 5,
    })
    await audit.followConversation({ tenantId: TENANT_ID, conversationId: CONVERSATION_ID })
    expect(store.size).toBe(1)

    // A sub-agent run opens its own stream after audit was already following.
    const subRun: StreamId = {
      scope: 'run',
      tenantId: TENANT_ID,
      conversationId: CONVERSATION_ID,
      runId: runId('run_sub'),
    }
    await append(driver, subRun, [
      {
        seq: 1,
        bytes: encodeEvent({
          ...toolEvent(TOOL_CALL_STARTED, 1, STARTED),
          id: eventId('evt_sub_1'),
          runId: runId('run_sub'),
          parentRunId: RUN_ID,
        }),
      },
    ])
    await waitUntil(() => store.size === 2)

    const subRecord = store
      .records()
      .find((record: AuditRecord) => record.runId === runId('run_sub'))
    expect(subRecord?.parentRunId).toBe(RUN_ID)
    await audit.stop()
  })
})

describe('lag', () => {
  it('is what a gate reads to tell a caught-up reader from a stalled one', async () => {
    const driver = await newDriver()
    await append(driver, RUN_STREAM, [
      encoded(toolEvent(TOOL_CALL_STARTED, 1, STARTED)),
      encoded(toolEvent(TOOL_CALL_COMPLETED, 2, COMPLETED)),
    ])

    expect(await readerLag(driver, 'audit', RUN_STREAM)).toMatchObject({
      checkpointSeq: 0,
      tailSeq: 2,
      lag: 2,
    })

    const audit = createAuditProjection({
      driver,
      hub: newHub(driver),
      store: new MemoryAuditStore(),
    })
    await audit.follow(RUN_STREAM)

    expect(await readerLag(driver, 'audit', RUN_STREAM)).toMatchObject({ tailSeq: 2, lag: 0 })
    await audit.stop()
  })
})

describe('surviving the conversation', () => {
  it('keeps its records after the conversation is destroyed', async () => {
    // The whole design rests on this. Destruction takes the log, so audit's
    // own copy is the only thing left that says what happened — and it is the
    // reason destruction waits for audit before it runs.
    const driver = await newDriver()
    const store = new MemoryAuditStore()
    await append(driver, CONVERSATION_STREAM, [
      encoded(conversationEvent(CONVERSATION_DELETION_MARKED, 1, { reason: 'user-request' })),
    ])

    const audit = createAuditProjection({ driver, hub: newHub(driver), store })
    await audit.follow(CONVERSATION_STREAM)
    await audit.waitFor(CONVERSATION_STREAM, 1)
    await audit.stop()

    const folded = await driver.loadCheckpoint('audit', CONVERSATION_STREAM)
    await driver.destroyConversation({ tenantId: TENANT_ID, conversationId: CONVERSATION_ID }, [
      { stream: CONVERSATION_STREAM, tailSeq: folded },
    ])

    // The log is gone, including the checkpoint that said audit had read it.
    expect(await driver.read(CONVERSATION_STREAM, 1, 10)).toStrictEqual([])
    expect(await driver.loadCheckpoint('audit', CONVERSATION_STREAM)).toBe(0)
    // The trail is not.
    expect(store.records().map((record) => record.details)).toStrictEqual([
      { kind: 'conversation.deletion.marked', reason: 'user-request' },
    ])
    expect(store.records()[0]?.principal).toBe(PRINCIPAL)
  })
})

/** Polls a condition rather than sleeping a guessed interval. */
async function waitUntil(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the projection to catch up')
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling, one tick at a time
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
