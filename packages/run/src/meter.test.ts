/**
 * A tool that spends money of its own: model calls through its meter land on a
 * sub-run beneath the run, and other spend lands on the call's outcome event.
 */

import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
  type ToolCall,
} from '@rrharvey/whorl-conversation'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type EventId,
  type RunId,
} from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import {
  ToolError,
  toolRegistry,
  type ToolArguments,
  type ToolContext,
  type ToolResult,
} from '@rrharvey/whorl-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inlineText } from './content.js'
import { endsRun } from './events.js'
import { fakeModel } from './fake-model.js'
import { runTurn, type TurnRequest, type TurnResult } from './loop.js'
import { readStream } from './read.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_meter'),
}

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
}

const renderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body: new TextEncoder().encode(JSON.stringify(input.blocks.length)),
      sampling: input.sampling,
    }
  },
}

const CALL: ToolCall = {
  toolCallId: toolCallId('call_score'),
  name: 'score',
  arguments: inlineText('{"text":"draft"}', ['tool-io'], 'application/json'),
}

const opened: StorageDriver[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function asked(): Promise<{
  store: StorageDriver
  conversation: ConversationWriter
  causedBy: EventId
}> {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('score my draft')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { store, conversation, causedBy: sent.eventId }
}

/** One step that asks for `score`, then one that answers. */
async function turnWith(
  run: (args: ToolArguments, context: ToolContext) => Promise<ToolResult>,
  extra: Partial<TurnRequest> = {},
): Promise<{ store: StorageDriver; result: TurnResult }> {
  const { store, conversation, causedBy } = await asked()
  const result = await runTurn({
    ...extra,
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system', causedBy },
    renderer,
    adapter: fakeModel([{ toolCalls: [CALL], stopReason: 'tool-use' }, {}]),
    model: 'fake-1',
    sampling: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    tools: toolRegistry([
      {
        declaration: {
          name: 'score',
          description: 'Scores a draft with a model of its own',
          inputSchema: { type: 'object' },
          schemaVersion: '1',
          effectful: false,
        },
        run,
      },
    ]),
  })
  return { store, result }
}

/** Every run stream under the conversation, read whole, keyed by run id. */
async function runStreams(store: StorageDriver): Promise<Map<RunId, readonly DurableEvent[]>> {
  const streams = await store.listStreams(SCOPE)
  const runs = new Map<RunId, readonly DurableEvent[]>()
  for (const stream of streams) {
    if (stream.scope !== 'run') continue
    // oxlint-disable-next-line eslint/no-await-in-loop -- a handful of streams, read in turn
    runs.set(stream.runId, await readStream(store, stream))
  }
  return runs
}

/** The run's own stream and the one sub-run the tool opened. */
async function parentAndChild(
  store: StorageDriver,
  parent: RunId,
): Promise<{ parent: readonly DurableEvent[]; child: readonly DurableEvent[] }> {
  const runs = await runStreams(store)
  const own = runs.get(parent)
  const children = [...runs.values()].filter((events) => events[0]?.parentRunId === parent)
  expect(children).toHaveLength(1)
  const child = children[0]
  if (own === undefined || child === undefined) throw new Error('streams missing')
  return { parent: own, child }
}

/** The model each `model.request.started` on a stream names, in order. */
function requestedModels(events: readonly DurableEvent[]): unknown[] {
  return events
    .filter((event) => event.type === 'model.request.started')
    .map((event) => (isRecord(event.payload) ? event.payload['model'] : undefined))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

const USAGE = {
  normalized: { inputTokens: 300, outputTokens: 20 },
  provider: { prompt_tokens: 300, completion_tokens: 20 },
}

const JUDGE_BODY = JSON.stringify({ system: 'Judge the draft.', prompt: 'draft: hello' })

/** The provider's answer, as the fake hands it to the meter. */
const REPLY = JSON.stringify({ content: [{ type: 'text', text: 'ok' }] })

describe('a tool that records its own model calls', () => {
  it('writes each call as a step of a sub-run beneath the run', async () => {
    const { store, result } = await turnWith(async (_args, context) => {
      const verdict = await context.meter.model(
        { providerId: 'judge', model: 'judge-1', body: JUDGE_BODY },
        () =>
          Promise.resolve({
            value: 'good',
            usage: USAGE,
            body: REPLY,
            firstTokenAt: 5,
            lastTokenAt: 9,
          }),
      )
      return { content: verdict }
    })
    expect(result.ok).toBe(true)

    const { parent, child } = await parentAndChild(store, result.runId)
    expect(child.map((event) => event.type)).toStrictEqual([
      'run.started',
      'step.started',
      'model.request.started',
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])
    // A projection lets go of a run's stream when it folds the run's ending, so
    // neither stream may have anything after it, or an ending before its end.
    for (const events of [parent, child]) {
      expect(endsRun(events.at(-1) ?? { type: '' })).toBe(true)
      expect(events.slice(0, -1).some((one) => endsRun(one))).toBe(false)
    }

    // Linked to the call by envelope, and caused by its intent record.
    const started = parent.find((event) => event.type === 'tool.call.started')
    expect(child[0]?.toolCallId).toBe('call_score')
    expect(child[0]?.causedBy).toBe(started?.id)
    expect(child.every((event) => event.parentRunId === result.runId)).toBe(true)

    expect(child[2]?.payload).toStrictEqual({
      providerId: 'judge',
      model: 'judge-1',
      renderedBytes: new TextEncoder().encode(JUDGE_BODY).length,
      request: inlineText(JUDGE_BODY, ['internal'], 'application/json'),
    })
    expect(child[3]?.payload).toStrictEqual({
      stopReason: 'end',
      usage: USAGE,
      deltaCount: 0,
      firstTokenAt: 5,
      lastTokenAt: 9,
      response: inlineText(REPLY, ['internal'], 'application/json'),
    })
    expect(child[5]?.payload).toStrictEqual({ stepCount: 1 })

    // The sub-run put nothing in the tree. The tree has the question, the
    // request for the tool, the tool's answer, and the final answer.
    const appended = (await readStream(store, { scope: 'conversation', ...SCOPE })).filter(
      (event) => event.type === 'message.appended',
    )
    expect(appended).toHaveLength(4)
  })

  it('leaves step settings to the run’s own steps', async () => {
    // The run's steps call `big`. The tool's call names its own model, and its
    // sub-run takes no steps from the turn, so the function is asked once per
    // run step and never for the sub-run's.
    const stepsAsked: number[] = []
    const { store, result } = await turnWith(
      async (_args, context) => {
        const verdict = await context.meter.model(
          { providerId: 'judge', model: 'judge-1', body: '{}' },
          () => Promise.resolve({ value: 'good', usage: USAGE, body: REPLY }),
        )
        return { content: verdict }
      },
      {
        stepSettings: (step) => {
          stepsAsked.push(step.stepIndex)
          return { model: 'big' }
        },
      },
    )
    expect(result.ok).toBe(true)
    expect(stepsAsked).toStrictEqual([0, 1])

    const { parent, child } = await parentAndChild(store, result.runId)
    expect(requestedModels(parent)).toStrictEqual(['big', 'big'])
    expect(requestedModels(child)).toStrictEqual(['judge-1'])
    expect(child.some((event) => event.type === 'context.assembled')).toBe(false)
  })

  it('opens no stream for a tool that makes no model call', async () => {
    const { store, result } = await turnWith(() => Promise.resolve({ content: 'ok' }))
    expect(result.ok).toBe(true)
    expect((await runStreams(store)).size).toBe(1)
  })

  it('runs calls one at a time, so each step pairs one request with its own response', async () => {
    let inFlight = 0
    let most = 0
    const { store, result } = await turnWith(async (_args, context) => {
      const one = (value: string): Promise<string> =>
        context.meter.model({ providerId: 'embed', model: 'embed-1', body: '{}' }, async () => {
          inFlight += 1
          most = Math.max(most, inFlight)
          await new Promise((resolve) => setTimeout(resolve, 5))
          inFlight -= 1
          return { value, usage: USAGE, body: REPLY }
        })
      const values = await Promise.all([one('a'), one('b'), one('c')])
      return { content: values.join('') }
    })
    expect(result.ok).toBe(true)
    expect(most).toBe(1)

    const { child } = await parentAndChild(store, result.runId)
    // Each request is followed by its response before the next step starts.
    const step = [
      'step.started',
      'model.request.started',
      'model.response.completed',
      'step.completed',
    ]
    expect(child.map((event) => event.type)).toStrictEqual([
      'run.started',
      ...step,
      ...step,
      ...step,
      'run.completed',
    ])
    expect(child.at(-1)?.payload).toStrictEqual({ stepCount: 3 })
  })

  it('records a failed call and hands the error back to the tool', async () => {
    let caught: unknown
    const { store, result } = await turnWith(async (_args, context) => {
      try {
        await context.meter.model({ providerId: 'judge', model: 'judge-1', body: '{}' }, () =>
          Promise.reject(new ToolError('rate-limited', 'slow down', { retriable: true })),
        )
      } catch (error) {
        caught = error
      }
      return { content: 'scored without the judge' }
    })
    expect(result.ok).toBe(true)
    expect(caught).toBeInstanceOf(ToolError)

    const { child } = await parentAndChild(store, result.runId)
    expect(child.map((event) => event.type)).toStrictEqual([
      'run.started',
      'step.started',
      'model.request.started',
      'model.response.failed',
      'step.failed',
      // The tool recovered, so the work the sub-run belongs to still finished.
      'run.completed',
    ])
    expect(child[3]?.payload).toStrictEqual({
      code: 'rate-limited',
      message: 'slow down',
      retriable: true,
      parts: [],
      deltaCount: 0,
    })
  })

  it('has the request on disk before the call goes out, and counts it in UTF-8 bytes', async () => {
    const body = JSON.stringify({ prompt: 'crème brûlée' })
    let onDisk: unknown
    const { result } = await turnWith(async (_args, context) => {
      const verdict = await context.meter.model(
        { providerId: 'judge', model: 'judge-1', body },
        async () => {
          // The one store the test opened, read while the call is in flight.
          const store = opened.at(-1)
          if (store === undefined) throw new Error('no store')
          const requests = [...(await runStreams(store)).values()]
            .flat()
            .filter(
              (event) => event.type === 'model.request.started' && event.parentRunId !== undefined,
            )
          onDisk = requests.at(0)?.payload
          return { value: 'good', usage: USAGE, body: REPLY }
        },
      )
      return { content: verdict }
    })
    expect(result.ok).toBe(true)

    expect(onDisk).toStrictEqual({
      providerId: 'judge',
      model: 'judge-1',
      renderedBytes: new TextEncoder().encode(body).length,
      request: inlineText(body, ['internal'], 'application/json'),
    })
    expect(new TextEncoder().encode(body).length).toBeGreaterThan(body.length)
  })

  it("keeps a request body over the loop's blob cutoff in the conversation, with a reference on the event", async () => {
    const body = JSON.stringify({ prompt: 'x'.repeat(2000) })
    const { store, result } = await turnWith(
      async (_args, context) => {
        const verdict = await context.meter.model(
          { providerId: 'judge', model: 'judge-1', body },
          () => Promise.resolve({ value: 'good', usage: USAGE, body: REPLY }),
        )
        return { content: verdict }
      },
      { blobStatementsOver: 500 },
    )
    expect(result.ok).toBe(true)

    const { child } = await parentAndChild(store, result.runId)
    const payload = child[2]?.payload
    const request = isRecord(payload) ? payload['request'] : undefined
    expect(request).toMatchObject({
      kind: 'ref',
      bytes: new TextEncoder().encode(body).length,
    })
    const uri = isRecord(request) ? request['uri'] : undefined
    if (typeof uri !== 'string') throw new Error('no uri on the request')
    const blob = await store.readBlob(SCOPE, uri)
    expect(new TextDecoder().decode(blob)).toBe(body)
  })

  it('keeps a response body over the cutoff in the conversation, with a reference on the event', async () => {
    const reply = JSON.stringify({ content: [{ type: 'text', text: 'y'.repeat(2000) }] })
    const { store, result } = await turnWith(
      async (_args, context) => {
        const verdict = await context.meter.model(
          { providerId: 'judge', model: 'judge-1', body: '{}' },
          () => Promise.resolve({ value: 'good', usage: USAGE, body: reply }),
        )
        return { content: verdict }
      },
      { blobStatementsOver: 500 },
    )
    expect(result.ok).toBe(true)

    const { child } = await parentAndChild(store, result.runId)
    const payload = child[3]?.payload
    const response = isRecord(payload) ? payload['response'] : undefined
    expect(response).toMatchObject({
      kind: 'ref',
      mediaType: 'application/json',
      bytes: new TextEncoder().encode(reply).length,
      tags: ['internal'],
    })
    const uri = isRecord(response) ? response['uri'] : undefined
    if (typeof uri !== 'string') throw new Error('no uri on the response')
    expect(new TextDecoder().decode(await store.readBlob(SCOPE, uri))).toBe(reply)
  })

  it('puts a response body inline when its blob cannot be written, and keeps the usage', async () => {
    const reply = JSON.stringify({ content: [{ type: 'text', text: 'y'.repeat(2000) }] })
    // Only the response is over the cutoff, so this refuses its blob and nothing else.
    const refused = vi
      .spyOn(SqliteDriver.prototype, 'putBlob')
      .mockRejectedValue(new Error('the disk is full'))
    try {
      const { store, result } = await turnWith(
        async (_args, context) => {
          const verdict = await context.meter.model(
            { providerId: 'judge', model: 'judge-1', body: '{}' },
            () => Promise.resolve({ value: 'good', usage: USAGE, body: reply }),
          )
          return { content: verdict }
        },
        { blobStatementsOver: 500 },
      )
      expect(result.ok).toBe(true)
      expect(refused).toHaveBeenCalled()

      const { child } = await parentAndChild(store, result.runId)
      expect(child[3]?.type).toBe('model.response.completed')
      expect(child[3]?.payload).toMatchObject({
        usage: USAGE,
        response: inlineText(reply, ['internal'], 'application/json'),
      })
      expect(child.at(-1)?.type).toBe('run.completed')
    } finally {
      refused.mockRestore()
    }
  })

  it('records the purpose a call names on its request', async () => {
    const { store, result } = await turnWith(async (_args, context) => {
      const verdict = await context.meter.model(
        { providerId: 'judge', model: 'judge-1', body: '{}', purpose: 'fit-score' },
        () => Promise.resolve({ value: 'good', usage: USAGE, body: REPLY }),
      )
      return { content: verdict }
    })
    expect(result.ok).toBe(true)
    const { child } = await parentAndChild(store, result.runId)
    expect(child[2]?.payload).toMatchObject({ purpose: 'fit-score' })
  })

  it('refuses a purpose that is empty, and opens no sub-run for it', async () => {
    let caught: unknown
    let sent = false
    const { store, result } = await turnWith(async (_args, context) => {
      try {
        await context.meter.model(
          { providerId: 'judge', model: 'judge-1', body: '{}', purpose: '' },
          () => {
            sent = true
            return Promise.resolve({ value: 'good', usage: USAGE, body: REPLY })
          },
        )
      } catch (error) {
        caught = error
      }
      return { content: 'scored without the judge' }
    })
    expect(result.ok).toBe(true)
    expect(caught).toBeInstanceOf(TypeError)
    expect(sent).toBe(false)
    expect((await runStreams(store)).size).toBe(1)
  })

  it('ends the sub-run failed when the tool fails', async () => {
    const { store, result } = await turnWith(async (_args, context) => {
      await context.meter.model({ providerId: 'judge', model: 'judge-1', body: '{}' }, () =>
        Promise.resolve({ value: 'x', usage: USAGE, body: REPLY }),
      )
      throw new ToolError('scorer-broke', 'the scorer gave up')
    })
    expect(result.ok).toBe(true)

    const { parent, child } = await parentAndChild(store, result.runId)
    expect(child.at(-1)?.type).toBe('run.failed')
    expect(child.at(-1)?.payload).toMatchObject({ code: 'scorer-broke' })
    expect(parent.find((event) => event.type === 'tool.call.failed')?.payload).toMatchObject({
      code: 'scorer-broke',
    })
  })

  it('refuses a model call made after the tool call ended', async () => {
    let kept: ToolContext | undefined
    const { result } = await turnWith((_args, context) => {
      kept = context
      return Promise.resolve({ content: 'done' })
    })
    expect(result.ok).toBe(true)
    await expect(
      kept?.meter.model({ providerId: 'judge', model: 'judge-1', body: '{}' }, () =>
        Promise.resolve({ value: 'late', usage: USAGE, body: REPLY }),
      ),
    ).rejects.toMatchObject({ code: 'meter-closed' })
  })
})

describe('a tool that records other spend', () => {
  it('adds quantities up per meter name onto the completion', async () => {
    const { store, result } = await turnWith((_args, context) => {
      context.meter.spend('search/query', 1)
      context.meter.spend('search/query', 2)
      context.meter.spend('maps/geocode', 1)
      return Promise.resolve({ content: 'found it' })
    })
    expect(result.ok).toBe(true)

    const parent = (await runStreams(store)).get(result.runId) ?? []
    const completed = parent.find((event) => event.type === 'tool.call.completed')?.payload
    expect(completed).toMatchObject({
      spend: [
        { meter: 'search/query', quantity: 3 },
        { meter: 'maps/geocode', quantity: 1 },
      ],
    })
    // Non-model spend opens no sub-run.
    expect((await runStreams(store)).size).toBe(1)
  })

  it('keeps what was spent before the tool failed', async () => {
    const { store, result } = await turnWith((_args, context) => {
      context.meter.spend('search/query', 4)
      return Promise.reject(new Error('search timed out'))
    })
    expect(result.ok).toBe(true)

    const parent = (await runStreams(store)).get(result.runId) ?? []
    expect(parent.find((event) => event.type === 'tool.call.failed')?.payload).toMatchObject({
      code: 'tool-failed',
      spend: [{ meter: 'search/query', quantity: 4 }],
    })
  })

  it('leaves the field off a call that reported nothing', async () => {
    const { store, result } = await turnWith(() => Promise.resolve({ content: 'free' }))
    const parent = (await runStreams(store)).get(result.runId) ?? []
    const completed = parent.find((event) => event.type === 'tool.call.completed')?.payload
    expect(completed).toBeDefined()
    expect(completed).not.toHaveProperty('spend')
  })

  it('refuses a quantity that is not a count', async () => {
    const { store, result } = await turnWith((_args, context) => {
      context.meter.spend('search/query', Number.NaN)
      return Promise.resolve({ content: 'unreachable' })
    })
    const parent = (await runStreams(store)).get(result.runId) ?? []
    expect(parent.find((event) => event.type === 'tool.call.failed')?.payload).toMatchObject({
      code: 'tool-failed',
    })
  })
})
