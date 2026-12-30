import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '../conversation/index.js'
import {
  conversationId,
  principalId,
  stepId,
  tenantId,
  traceId,
  type ContentHash,
  type DurableEvent,
  type EventId,
  type NodeId,
} from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import {
  type AppendHandle,
  type BlobRecord,
  type Checkpoint,
  type ConversationQuery,
  type ConversationScope,
  type VerifiedTail,
  type LogRecord,
  type OpenOptions,
  type OpenedStream,
  type StorageDriver,
  type StreamId,
} from '../log/index.js'
import { streamKey } from '../log/stream.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { DEFAULT_POLICY } from './default.js'
import {
  CONTEXT_ASSEMBLED,
  CONTEXT_STATE_APPENDED,
  CONTEXT_STATE_APPENDED_VERSION,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  RUN_COMPLETED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_STARTED,
  type ContextAssembledPayload,
  TOOL_PROGRESS,
  type ToolProgress,
  type TransientRunEvent,
} from './events.js'
import { resolveConfig } from './policy.js'
import { openRun, type RunWriter } from './writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

/** Any 32 bytes will do here; nothing in these tests reads the hash back. */
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
}

const STEP = stepId('step_1')

/**
 * Counts driver `append` calls per stream.
 *
 * "One fsync per step" is a claim about batching, and batching is invisible
 * from above the writer — buffered and flushed look identical unless something
 * is counting the calls that reach storage.
 */
class CountingDriver implements StorageDriver {
  readonly appends: string[] = []
  readonly #inner: StorageDriver

  constructor(inner: StorageDriver) {
    this.#inner = inner
  }

  async open(stream: StreamId, options?: OpenOptions): Promise<OpenedStream> {
    const opened = await this.#inner.open(stream, options)
    const key = streamKey(stream)
    const handle: AppendHandle = {
      epoch: opened.handle.epoch,
      append: async (records: readonly LogRecord[]): Promise<void> => {
        this.appends.push(key)
        await opened.handle.append(records)
      },
      close: (): Promise<void> => opened.handle.close(),
    }
    return { handle, tailSeq: opened.tailSeq }
  }

  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    return this.#inner.read(stream, fromSeq, limit)
  }

  listStreams(scope: ConversationScope): Promise<readonly StreamId[]> {
    return this.#inner.listStreams(scope)
  }

  listConversations(query: ConversationQuery): ReturnType<StorageDriver['listConversations']> {
    return this.#inner.listConversations(query)
  }

  listTenants(): ReturnType<StorageDriver['listTenants']> {
    return this.#inner.listTenants()
  }

  loadCheckpoint(reader: string, stream: StreamId): Promise<number> {
    return this.#inner.loadCheckpoint(reader, stream)
  }

  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void> {
    return this.#inner.saveCheckpoint(reader, stream, seq)
  }

  listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]> {
    return this.#inner.listCheckpoints(stream)
  }

  putBlob(scope: ConversationScope, blob: BlobRecord): Promise<string> {
    return this.#inner.putBlob(scope, blob)
  }
  readBlob(scope: ConversationScope, uri: string): Promise<Uint8Array | undefined> {
    return this.#inner.readBlob(scope, uri)
  }
  destroyConversation(scope: ConversationScope, verified: readonly VerifiedTail[]): Promise<void> {
    return this.#inner.destroyConversation(scope, verified)
  }

  close(): Promise<void> {
    return this.#inner.close()
  }
}

const opened: StorageDriver[] = []

function driver(): CountingDriver {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  return new CountingDriver(store)
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

/** A real recipe, so the test writes the payload the loop will write. */
const recipe = (head: NodeId): ContextAssembledPayload => {
  const decision = DEFAULT_POLICY.decide(
    {
      path: [{ nodeId: head, role: 'user', parts: [inlineText('hello')] }],
      model: 'claude-opus-5',
      providerId: 'anthropic',
      modelSettings: { maxOutputTokens: 64 },
      assembledAt: 1_770_000_000_000,
      stepIndex: 0,
      slots: [],
      substitutions: [],
    },
    resolveConfig({ budgetLimit: 1000 }),
  )
  return {
    ...decision.recipe,
    rendererVersion: 'anthropic/messages@1',
    renderedHash: 'sha256:d1g3st' satisfies ContentHash,
  }
}

interface Turn {
  readonly conversation: ConversationWriter
  readonly run: RunWriter
  readonly userEventId: EventId
}

/** Opens a conversation, sends one user message, and opens a run caused by it. */
async function begin(
  store: StorageDriver,
  sink?: (event: TransientRunEvent) => void,
): Promise<Turn> {
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => 1_770_000_000_000,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('hello')],
  })
  if (!sent.ok) throw new Error('setup failed')

  const run = await openRun(
    store,
    conversation,
    { ...USER, initiator: 'system', causedBy: sent.eventId },
    { now: () => 1_770_000_000_000, ...(sink === undefined ? {} : { sink }) },
  )
  return { conversation, run, userEventId: sent.eventId }
}

/** Everything a turn writes on the run stream, in order, decoded. */
async function runRecords(store: StorageDriver, run: RunWriter): Promise<readonly DurableEvent[]> {
  const records = await store.read(run.stream, 1, 100)
  return records.flatMap((record) => {
    const decoded = decodeEvent(record.bytes)
    return decoded.ok && decoded.value.durability === 'durable' ? [decoded.value] : []
  })
}

/** The whole turn, staged the way the loop will stage it. */
async function turn(store: StorageDriver, sink?: (event: TransientRunEvent) => void) {
  const { conversation, run, userEventId } = await begin(store, sink)

  const head = conversation.head
  if (head === undefined) throw new Error('setup failed')

  run.stage(RUN_STARTED, { runKind: 'conversation' })
  run.stage(STEP_STARTED, { stepIndex: 0 }, { stepId: STEP })
  run.stage(CONTEXT_ASSEMBLED, recipe(head), { stepId: STEP })
  const request = run.stage(
    MODEL_REQUEST_STARTED,
    { providerId: 'anthropic', model: 'claude-opus-5', renderedBytes: 128 },
    { stepId: STEP },
  )
  run.delta(request.event.id, 'output', 'hi ', { stepId: STEP })
  run.delta(request.event.id, 'reasoning', '…', { stepId: STEP })
  run.delta(request.event.id, 'output', 'there', { stepId: STEP })
  run.stage(
    MODEL_RESPONSE_COMPLETED,
    {
      stopReason: 'end',
      usage: { normalized: { inputTokens: 12, outputTokens: 3 }, provider: { raw: true } },
      deltaCount: 3,
    },
    { stepId: STEP },
  )

  const appended = await run.appendMessage(
    { role: 'assistant', parts: [inlineText('hi there')] },
    conversation.head,
  )

  const completed = run.stage(STEP_COMPLETED, { stepIndex: 0 }, { stepId: STEP })
  const finished = run.stage(RUN_COMPLETED, { stepCount: 1 })
  return { conversation, run, userEventId, request, appended, completed, finished }
}

describe('openRun', () => {
  it('gives the run its own stream, with its own seq space starting at 1', async () => {
    const store = driver()
    const { conversation, run } = await begin(store)

    expect(run.stream).toStrictEqual({ scope: 'run', ...SCOPE, runId: run.runId })
    // The conversation already has the user message at seq 1. The run starts
    // over at 1, because scopes have no order between them.
    run.stage(RUN_STARTED, { runKind: 'conversation' })
    await run.flushThrough(run.bufferedSeq)

    const [first] = await runRecords(store, run)
    expect(first?.seq).toBe(1)
    expect((await store.read(conversation.stream, 1, 10)).at(-1)?.seq).toBe(1)
  })

  it('borrows the conversation writer rather than fencing it', async () => {
    const store = driver()
    const { conversation, run } = await begin(store)

    // Opening a second handle on the conversation stream would bump the epoch
    // and the next user message would throw `StaleEpochError`. This is the
    // whole reason `openRun` takes a writer instead of making one.
    run.stage(RUN_STARTED, { runKind: 'conversation' })
    const next = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: conversation.head,
      role: 'user',
      parts: [inlineText('still working')],
    })
    expect(next.ok).toBe(true)
  })
})

describe('the two streams', () => {
  it('lands the whole turn on the run stream in one driver append', async () => {
    const store = driver()
    const { run, finished } = await turn(store)
    const runStream = streamKey(run.stream)

    expect(store.appends.filter((key) => key === runStream)).toHaveLength(0)
    await run.flushThrough(finished.seq)

    // Seven records, one call: one disk write for the whole step, carrying
    // everything it buffered. The eighth event of the turn is the assistant
    // message, which is on the other stream and already synced.
    expect(store.appends.filter((key) => key === runStream)).toHaveLength(1)
    expect(await runRecords(store, run)).toHaveLength(7)
  })

  it('makes the assistant message durable before any of the run stream is', async () => {
    const store = driver()
    const { run, appended } = await turn(store)

    expect(appended.ok).toBe(true)
    // The message is on disk. `step.completed`, which is caused by it, is not.
    expect(await runRecords(store, run)).toStrictEqual([])
    expect(run.durableSeq).toBe(0)
  })

  it('numbers each stream on its own', async () => {
    const store = driver()
    const { conversation, run, finished, appended } = await turn(store)
    await run.flushThrough(finished.seq)

    expect((await runRecords(store, run)).map((event) => event.seq)).toStrictEqual([
      1, 2, 3, 4, 5, 6, 7,
    ])
    // The assistant message took seq 2 on the conversation stream, behind the
    // user's message. Nothing on the run stream ever sees those numbers.
    expect(appended.ok && appended.seq).toBe(2)
    expect(await store.read(conversation.stream, 1, 10)).toHaveLength(2)
  })
})

describe('causedBy', () => {
  it('links the whole turn end to end, across both streams', async () => {
    const store = driver()
    const { conversation, run, userEventId, finished, appended } = await turn(store)
    await run.flushThrough(finished.seq)

    const events = await runRecords(store, run)
    const chain = events.map((event) => [event.type, event.causedBy] as const)

    const byType = new Map(events.map((event) => [event.type, event]))
    const id = (type: string): EventId | undefined => byType.get(type)?.id

    expect(chain).toStrictEqual([
      [RUN_STARTED, userEventId],
      [STEP_STARTED, id(RUN_STARTED)],
      [CONTEXT_ASSEMBLED, id(STEP_STARTED)],
      [MODEL_REQUEST_STARTED, id(CONTEXT_ASSEMBLED)],
      [MODEL_RESPONSE_COMPLETED, id(MODEL_REQUEST_STARTED)],
      // The chain crossed to the conversation stream and came back.
      [STEP_COMPLETED, appended.ok ? appended.eventId : undefined],
      [RUN_COMPLETED, id(STEP_COMPLETED)],
    ])

    const [, assistant] = await store.read(conversation.stream, 1, 10)
    const decoded = assistant === undefined ? undefined : decodeEvent(assistant.bytes)
    expect(decoded?.ok === true && decoded.value.causedBy).toBe(id(MODEL_RESPONSE_COMPLETED))
  })

  it('leaves `causedBy` off when a run had no cause', async () => {
    const store = driver()
    const conversation = await openConversation(store, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    const run = await openRun(store, conversation, { ...USER, initiator: 'system' })
    const started = run.stage(RUN_STARTED, { runKind: 'conversation' })
    expect('causedBy' in started.event).toBe(false)
  })
})

describe('initiator', () => {
  it('is `system` for what the loop did and `model` for what the model did', async () => {
    const store = driver()
    const { run, finished } = await turn(store)
    await run.flushThrough(finished.seq)

    expect(
      (await runRecords(store, run)).map((event) => [event.type, event.initiator]),
    ).toStrictEqual([
      [RUN_STARTED, 'system'],
      [STEP_STARTED, 'system'],
      [CONTEXT_ASSEMBLED, 'system'],
      // The loop sent the request. The model answered it.
      [MODEL_REQUEST_STARTED, 'system'],
      [MODEL_RESPONSE_COMPLETED, 'model'],
      [STEP_COMPLETED, 'system'],
      [RUN_COMPLETED, 'system'],
    ])
  })

  it('marks the assistant message as the model talking', async () => {
    const store = driver()
    const { conversation, run, finished } = await turn(store)
    await run.flushThrough(finished.seq)

    const [, assistant] = await store.read(conversation.stream, 1, 10)
    const decoded = assistant === undefined ? undefined : decodeEvent(assistant.bytes)
    expect(decoded?.ok === true && decoded.value.initiator).toBe('model')
    // The user's own message kept whatever the caller passed.
    const [user] = await store.read(conversation.stream, 1, 1)
    const first = user === undefined ? undefined : decodeEvent(user.bytes)
    expect(first?.ok === true && first.value.initiator).toBe('user')
  })
})

/** A transient event the model's own output makes, which leaves out a tool's progress. */
type ModelDelta = Exclude<TransientRunEvent, ToolProgress>

function keepDeltas(seen: ModelDelta[]): (event: TransientRunEvent) => void {
  return (event) => {
    if (event.type !== TOOL_PROGRESS) seen.push(event)
  }
}

describe('deltas', () => {
  it('reach the sink with no seq, anchored on the request, indices 0..n-1', async () => {
    const store = driver()
    const seen: ModelDelta[] = []
    const { request } = await turn(store, keepDeltas(seen))

    expect(seen.map((event) => [event.type, event.payload.deltaIndex, event.payload.text])).toEqual(
      [
        ['model.output.delta', 0, 'hi '],
        // One counter per anchor, shared with the output deltas — so a consumer
        // can order this against the text either side of it.
        ['model.reasoning.delta', 1, '…'],
        ['model.output.delta', 2, 'there'],
      ],
    )
    expect(seen.every((event) => event.payload.anchorId === request.event.id)).toBe(true)
    expect(seen.every((event) => event.seq === undefined)).toBe(true)
    expect(seen.every((event) => event.durability === 'transient')).toBe(true)
  })

  it('never reach the log', async () => {
    const store = driver()
    const { run, finished } = await turn(store, () => {})
    await run.flushThrough(finished.seq)

    const types = (await runRecords(store, run)).map((event) => event.type)
    expect(types.some((type) => type.endsWith('.delta'))).toBe(false)
  })

  it('restart the index when the anchor changes', async () => {
    const store = driver()
    const seen: ModelDelta[] = []
    const { run } = await begin(store, keepDeltas(seen))
    const first = run.stage(
      MODEL_REQUEST_STARTED,
      { providerId: 'anthropic', model: 'm', renderedBytes: 1 },
      { stepId: STEP },
    )
    run.delta(first.event.id, 'output', 'a')
    const second = run.stage(
      MODEL_REQUEST_STARTED,
      { providerId: 'anthropic', model: 'm', renderedBytes: 1 },
      { stepId: STEP },
    )
    run.delta(second.event.id, 'output', 'b')

    expect(seen.map((event) => event.payload.deltaIndex)).toStrictEqual([0, 0])
  })

  it('survives a sink that throws', async () => {
    const store = driver()
    const { run } = await begin(store, () => {
      throw new Error('the client hung up')
    })
    const request = run.stage(
      MODEL_REQUEST_STARTED,
      { providerId: 'anthropic', model: 'm', renderedBytes: 1 },
      { stepId: STEP },
    )
    // Everything a transient event says turns up again in a later durable one,
    // so losing one costs a consumer nothing it cannot recover. Losing the
    // model call would cost real money.
    expect(() => run.delta(request.event.id, 'output', 'a')).not.toThrow()
  })
})

describe('a stale head', () => {
  it('comes back as a result, not a throw', async () => {
    const store = driver()
    const { conversation, run } = await begin(store)
    const stale = conversation.head

    // The user forked while the model was streaming.
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: stale,
      role: 'user',
      parts: [inlineText('actually, never mind')],
    })

    const appended = await run.appendMessage(
      { role: 'assistant', parts: [inlineText('hi there')] },
      stale,
    )
    expect(appended.ok).toBe(false)
    if (appended.ok) throw new Error('the fork should have won')
    if (appended.reason !== 'stale-head') throw new Error(`unexpected: ${appended.reason}`)
    expect(appended.actualHead).toBe(conversation.head)
  })

  it('leaves the chain where it was, so the failure records point somewhere real', async () => {
    const store = driver()
    const { conversation, run } = await begin(store)
    const stale = conversation.head
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: stale,
      role: 'user',
      parts: [inlineText('never mind')],
    })

    const response = run.stage(
      MODEL_RESPONSE_COMPLETED,
      {
        stopReason: 'end',
        usage: { normalized: { inputTokens: 1, outputTokens: 1 }, provider: undefined },
        deltaCount: 0,
      },
      { stepId: STEP },
    )
    await run.appendMessage({ role: 'assistant', parts: [inlineText('hi')] }, stale)
    // No message id to point at, so the next event still hangs off the response.
    expect(run.cause).toBe(response.event.id)
  })
})

describe('recordEvent', () => {
  it('buffers a run-scoped event of a type outside the fixed vocabulary, with the given initiator', async () => {
    const store = driver()
    const { run } = await begin(store)

    const staged = run.recordEvent(
      CONTEXT_STATE_APPENDED,
      CONTEXT_STATE_APPENDED_VERSION,
      'system',
      { slot: 'ticket', scope: 'run', op: 'state.clear' },
    )
    // Nothing on disk yet — buffered like `stage`, not flushed like
    // `ConversationWriter.recordEvent`.
    expect(await runRecords(store, run)).toStrictEqual([])
    await run.flushThrough(staged.seq)

    const [record] = await runRecords(store, run)
    expect(record?.type).toBe(CONTEXT_STATE_APPENDED)
    expect(record?.v).toBe(CONTEXT_STATE_APPENDED_VERSION)
    expect(record?.initiator).toBe('system')
    expect(record?.runId).toBe(run.runId)
  })

  it('appears in `ownEvents` immediately, before any flush', async () => {
    const store = driver()
    const { run } = await begin(store)

    const staged = run.recordEvent(
      CONTEXT_STATE_APPENDED,
      CONTEXT_STATE_APPENDED_VERSION,
      'model',
      { slot: 'ticket', scope: 'local', op: 'state.clear' },
    )
    expect(run.ownEvents.map((event) => event.id)).toContain(staged.event.id)
    expect(await runRecords(store, run)).toStrictEqual([])
  })
})

describe('close', () => {
  it('flushes what is buffered and leaves the conversation open', async () => {
    const store = driver()
    const { conversation, run } = await turn(store)
    await run.close()

    expect(await runRecords(store, run)).toHaveLength(7)
    const next = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: conversation.head,
      role: 'user',
      parts: [inlineText('and another thing')],
    })
    expect(next.ok).toBe(true)
  })
})
