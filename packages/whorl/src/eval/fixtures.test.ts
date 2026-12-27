/**
 * Reading a recorded run into fixtures, against real streams in a memory
 * driver. What matters here is which recorded calls become fixtures, which do
 * not, and that a sub-run's calls come along.
 */

import {
  conversationId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  type ContentPart,
  type RunId,
  type RunScopedEvent,
  type ToolCallId,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import { newEventId } from '../events/ulid.js'
import type { StorageDriver, StreamId } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import {
  TOOL_CALL_COMPLETED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  type FulfilledBy,
  type ToolCallCompletedPayload,
  type ToolCallFailedPayload,
  type ToolCallRequestedPayload,
} from '../run/index.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadFixtures, subRunsOf } from './fixtures.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const SCOPE = { tenantId: TENANT_ID, conversationId: CONVERSATION_ID }
const SOURCE_RUN = runId('run_source')
const CHILD_RUN = runId('run_child')
const GRANDCHILD_RUN = runId('run_grandchild')
const OTHER_RUN = runId('run_other')

function stream(id: RunId): StreamId {
  return { scope: 'run', tenantId: TENANT_ID, conversationId: CONVERSATION_ID, runId: id }
}

function inline(text: string): ContentPart {
  return {
    kind: 'inline',
    mediaType: 'text/plain',
    bytes: text.length,
    hash: 'sha256:text',
    tags: ['tool-io'],
    data: text,
  }
}

let seq = 0

function event(
  type: string,
  payload: unknown,
  refs: { readonly run: RunId; readonly parent?: RunId; readonly call: ToolCallId },
): RunScopedEvent {
  seq += 1
  return {
    id: newEventId(),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    ts: seq,
    traceId: traceId('trace_1'),
    tenantId: TENANT_ID,
    initiator: 'model',
    principal: principalId('p_1'),
    causedBy: eventId('evt_00000000000000000000000000'),
    runId: refs.run,
    ...(refs.parent === undefined ? {} : { parentRunId: refs.parent }),
    toolCallId: refs.call,
    durability: 'durable',
    seq: 0,
    payload,
  }
}

/** One recorded call and its answer, appended to a run's stream in order. */
interface RecordedCall {
  readonly call: string
  readonly name: string
  /** The arguments part, defaulting to inline JSON of `args`. */
  readonly args?: Record<string, unknown>
  readonly argumentsPart?: ContentPart
  readonly answer?: 'completed' | 'failed' | 'none'
  readonly result?: ContentPart
  readonly isError?: boolean
  /** Who answered. A completion defaults to the tool having run; a failure to nothing said. */
  readonly fulfilledBy?: FulfilledBy
  /** A detail beside a completion's result, as a log from whorl 0.4 can hold. */
  readonly detail?: ContentPart
  /** The answer the result offered to end the turn with. */
  readonly endTurn?: ContentPart
  /** The slot writes the result carried. */
  readonly slots?: ToolCallCompletedPayload['slots']
}

async function record(
  driver: StorageDriver,
  run: RunId,
  parent: RunId | undefined,
  calls: readonly RecordedCall[],
): Promise<void> {
  const events: RunScopedEvent[] = []
  for (const entry of calls) {
    const call = toolCallId(entry.call)
    const refs = { run, call, ...(parent === undefined ? {} : { parent }) }
    const requested: ToolCallRequestedPayload = {
      name: entry.name,
      arguments: entry.argumentsPart ?? inline(JSON.stringify(entry.args ?? {})),
    }
    events.push(event(TOOL_CALL_REQUESTED, requested, refs))

    if (entry.answer === 'none') continue
    if (entry.answer === 'failed') {
      const failed: ToolCallFailedPayload = {
        name: entry.name,
        durationMs: 5,
        code: 'timeout',
        message: 'the tool did not answer in time',
        retriable: true,
        ...(entry.fulfilledBy === undefined ? {} : { fulfilledBy: entry.fulfilledBy }),
      }
      events.push(event(TOOL_CALL_FAILED, failed, refs))
      continue
    }
    const completed: ToolCallCompletedPayload = {
      name: entry.name,
      result: entry.result ?? inline('ok'),
      isError: entry.isError ?? false,
      durationMs: 5,
      fulfilledBy: entry.fulfilledBy ?? { kind: 'tool' },
      ...(entry.endTurn === undefined ? {} : { endTurn: entry.endTurn }),
      ...(entry.slots === undefined ? {} : { slots: entry.slots }),
    }
    events.push(
      event(
        TOOL_CALL_COMPLETED,
        entry.detail === undefined
          ? completed
          : Object.assign({}, completed, { detail: entry.detail }),
        refs,
      ),
    )
  }

  const opened = await driver.open(stream(run))
  await opened.handle.append(
    events.map((each, index) => ({
      seq: index + 1,
      bytes: encodeEvent({ ...each, seq: index + 1 }),
    })),
  )
  await opened.handle.close()
}

let driver: StorageDriver

beforeEach(() => {
  driver = new MemoryDriver()
  seq = 0
})

describe('loading fixtures', () => {
  it('pairs a request with the completion that answered it', async () => {
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'search', args: { query: 'whorl' }, result: inline('two hits') },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.sourceRunId).toBe(SOURCE_RUN)
    expect(set.scope).toEqual(SCOPE)
    expect(set.fixtures).toHaveLength(1)
    expect(set.fixtures[0]).toMatchObject({
      sourceRunId: SOURCE_RUN,
      sourceToolCallId: toolCallId('call_1'),
      name: 'search',
      arguments: { query: 'whorl' },
      outcome: { kind: 'result', isError: false },
    })
  })

  it("replays a result's content and leaves behind a detail an older log kept", async () => {
    const detail = {
      kind: 'inline',
      mediaType: 'application/json',
      bytes: 18,
      hash: 'sha256:detail',
      tags: ['internal'],
      data: '{"dropped":["r2"]}',
    } as const
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'search', args: {}, result: inline('two hits'), detail },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures[0]?.outcome).toStrictEqual({
      kind: 'result',
      result: inline('two hits'),
      isError: false,
    })
    expect(JSON.stringify(set)).not.toContain('dropped')
  })

  it('keeps a recorded failure as a failure', async () => {
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'fetch', args: { url: 'https://example.test' }, answer: 'failed' },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures[0]?.outcome).toEqual({
      kind: 'failure',
      failure: { code: 'timeout', message: 'the tool did not answer in time', retriable: true },
    })
  })

  it('keeps the answer a result ended its turn with, so a replay ends the same way', async () => {
    await record(driver, SOURCE_RUN, undefined, [
      {
        call: 'call_1',
        name: 'search',
        args: {},
        result: inline('no hits'),
        endTurn: inline('Nothing matched.'),
      },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures[0]?.outcome).toStrictEqual({
      kind: 'result',
      result: inline('no hits'),
      isError: false,
      endTurn: inline('Nothing matched.'),
    })
  })

  it('keeps the slot writes a result carried, so a replay writes them again', async () => {
    const slots = [
      {
        op: 'state.set' as const,
        slot: 'open-note',
        member: { kind: 'value' as const, value: inline('eggs') },
      },
    ]
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'notes', args: {}, result: inline('opened'), slots },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures[0]?.outcome).toStrictEqual({
      kind: 'result',
      result: inline('opened'),
      isError: false,
      slots,
    })
  })

  it('keeps a refusal as a result, because the tool did answer', async () => {
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'pay', args: {}, isError: true, result: inline('declined') },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures[0]?.outcome).toMatchObject({ kind: 'result', isError: true })
  })

  it('leaves out a stand-in result, which no tool ever produced', async () => {
    // The run being read was itself a replay, and this call missed and was
    // answered from the tool's declared stand-in. Kept, it would come back as
    // something the tool said.
    await record(driver, SOURCE_RUN, undefined, [
      {
        call: 'call_1',
        name: 'search',
        args: { query: 'whorl' },
        result: inline('nothing found'),
        fulfilledBy: { kind: 'system' },
      },
    ])

    expect((await loadFixtures(driver, SCOPE, SOURCE_RUN)).fixtures).toHaveLength(0)
  })

  it('leaves out a miss, which is a hole in some other replay and not a failure', async () => {
    await record(driver, SOURCE_RUN, undefined, [
      {
        call: 'call_1',
        name: 'search',
        args: { query: 'whorl' },
        answer: 'failed',
        fulfilledBy: { kind: 'system' },
      },
    ])

    expect((await loadFixtures(driver, SCOPE, SOURCE_RUN)).fixtures).toHaveLength(0)
  })

  it('keeps a replayed answer that names the recording it came from', async () => {
    // Second-hand but true: a tool did say this once, and the block says which
    // call it was read from.
    await record(driver, SOURCE_RUN, undefined, [
      {
        call: 'call_1',
        name: 'search',
        args: { query: 'whorl' },
        result: inline('two hits'),
        fulfilledBy: {
          kind: 'system',
          fixture: {
            sourceRunId: OTHER_RUN,
            sourceToolCallId: toolCallId('call_0'),
            matchTier: 'exact',
          },
        },
      },
    ])

    expect((await loadFixtures(driver, SCOPE, SOURCE_RUN)).fixtures).toHaveLength(1)
  })

  it('leaves out a request nothing answered', async () => {
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'search', args: { query: 'a' }, answer: 'none' },
      { call: 'call_2', name: 'search', args: { query: 'b' } },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures.map((each) => each.sourceToolCallId)).toEqual([toolCallId('call_2')])
  })

  it('leaves out a call whose arguments were dropped as a secret', async () => {
    const dropped: ContentPart = {
      kind: 'dropped',
      mediaType: 'application/json',
      bytes: 40,
      hash: 'hmac-sha256:abc',
      tags: ['secret'],
    }
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'login', argumentsPart: dropped },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures).toHaveLength(0)
  })

  it('leaves out a call whose arguments never finished as JSON', async () => {
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'search', argumentsPart: inline('{"query": "wh') },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures).toHaveLength(0)
  })

  it('leaves out a call whose result was dropped as a secret', async () => {
    const dropped: ContentPart = {
      kind: 'dropped',
      mediaType: 'text/plain',
      bytes: 12,
      hash: 'hmac-sha256:def',
      tags: ['secret'],
    }
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'token', args: {}, result: dropped },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures).toHaveLength(0)
  })

  it('gathers a sub-run and its own sub-run, and not an unrelated run', async () => {
    await record(driver, SOURCE_RUN, undefined, [
      { call: 'call_1', name: 'search', args: { query: 'parent' } },
    ])
    await record(driver, CHILD_RUN, SOURCE_RUN, [
      { call: 'call_2', name: 'search', args: { query: 'child' } },
    ])
    await record(driver, GRANDCHILD_RUN, CHILD_RUN, [
      { call: 'call_3', name: 'search', args: { query: 'grandchild' } },
    ])
    await record(driver, OTHER_RUN, undefined, [
      { call: 'call_4', name: 'search', args: { query: 'unrelated' } },
    ])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures.map((each) => each.arguments['query'])).toEqual([
      'parent',
      'child',
      'grandchild',
    ])
    expect(set.fixtures.map((each) => each.sourceRunId)).toEqual([
      SOURCE_RUN,
      CHILD_RUN,
      GRANDCHILD_RUN,
    ])
  })

  it('reads nothing for a run the conversation does not hold', async () => {
    await record(driver, OTHER_RUN, undefined, [{ call: 'call_1', name: 'search', args: {} }])

    const set = await loadFixtures(driver, SCOPE, SOURCE_RUN)

    expect(set.fixtures).toHaveLength(0)
  })
})

describe('finding the sub-runs of a run', () => {
  it('finds none under a run that started nothing', async () => {
    await record(driver, SOURCE_RUN, undefined, [{ call: 'call_1', name: 'search' }])
    await record(driver, OTHER_RUN, undefined, [{ call: 'call_2', name: 'search' }])

    expect(await subRunsOf(driver, SCOPE, SOURCE_RUN)).toEqual([])
  })

  it('finds a sub-run and its own sub-run, and leaves out the run itself', async () => {
    await record(driver, SOURCE_RUN, undefined, [{ call: 'call_1', name: 'search' }])
    await record(driver, CHILD_RUN, SOURCE_RUN, [{ call: 'call_2', name: 'search' }])
    await record(driver, GRANDCHILD_RUN, CHILD_RUN, [{ call: 'call_3', name: 'search' }])

    expect(await subRunsOf(driver, SCOPE, SOURCE_RUN)).toEqual([
      stream(CHILD_RUN),
      stream(GRANDCHILD_RUN),
    ])
    expect(await subRunsOf(driver, SCOPE, CHILD_RUN)).toEqual([stream(GRANDCHILD_RUN)])
  })

  it('reads only the runs opened after it in a conversation that holds earlier ones', async () => {
    // Two runs share the conversation, each with a sub-run. Finding the second
    // run's sub-run must not read the first run or anything under it.
    const reads: StreamId[] = []
    class CountsReads extends MemoryDriver {
      override read(
        from: StreamId,
        fromSeq: number,
        limit: number,
      ): ReturnType<MemoryDriver['read']> {
        reads.push(from)
        return super.read(from, fromSeq, limit)
      }
    }
    const counting = new CountsReads()
    await record(counting, OTHER_RUN, undefined, [{ call: 'call_1', name: 'search' }])
    await record(counting, GRANDCHILD_RUN, OTHER_RUN, [{ call: 'call_2', name: 'search' }])
    await record(counting, SOURCE_RUN, undefined, [{ call: 'call_3', name: 'search' }])
    await record(counting, CHILD_RUN, SOURCE_RUN, [{ call: 'call_4', name: 'search' }])
    reads.length = 0

    expect(await subRunsOf(counting, SCOPE, SOURCE_RUN)).toEqual([stream(CHILD_RUN)])
    expect(reads).toEqual([stream(CHILD_RUN)])
  })
})
