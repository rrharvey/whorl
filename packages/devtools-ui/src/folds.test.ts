import type { ConversationTreeView } from '@rrharvey/whorl-devtools'
import { describe, expect, it } from 'vitest'
import {
  callUpTo,
  contextUpTo,
  openUpTo,
  positionUpTo,
  spendUpTo,
  toolCallContextUpTo,
  toolDetail,
  type FoldEvent,
} from './folds.js'

type Node = ConversationTreeView['nodes'][number]

const node = (nodeId: string, role: Node['role'], parentNodeId?: string): Node => ({
  nodeId,
  role,
  parts: [],
  interrupted: false,
  onPath: true,
  ...(parentNodeId === undefined ? {} : { parentNodeId }),
})

const event = (
  seq: number,
  type: string,
  extra: Partial<FoldEvent> = {},
  payload: unknown = {},
): FoldEvent => ({ ts: seq * 100, type, payload, ...extra })

const usage = (inputTokens: number, outputTokens: number) => ({
  usage: { normalized: { inputTokens, outputTokens } },
})

describe('spendUpTo', () => {
  const events = [
    event(1, 'message.appended', { nodeId: 'n1' }),
    event(2, 'run.started', { runId: 'r1' }),
    event(3, 'model.request.started', { runId: 'r1' }),
    event(4, 'model.response.completed', { runId: 'r1' }, usage(1000, 50)),
    event(5, 'message.appended', { nodeId: 'n2', causedByRunId: 'r1' }),
    event(6, 'run.started', { runId: 'r2' }),
    event(7, 'model.request.started', { runId: 'r2' }),
    event(8, 'model.response.completed', { runId: 'r2' }, usage(2000, 80)),
  ]

  it('counts only up to the selected event', () => {
    expect(spendUpTo(events, 3).conversation).toMatchObject({
      inputTokens: 1000,
      outputTokens: 50,
      modelCalls: 1,
      messages: 1,
    })
  })

  it('separates the run from the path', () => {
    const spend = spendUpTo(events, 7)
    expect(spend.conversation).toMatchObject({ inputTokens: 3000, modelCalls: 2, messages: 2 })
    expect(spend.run).toMatchObject({ inputTokens: 2000, modelCalls: 1, messages: 0 })
    expect(spend.runId).toBe('r2')
  })

  it('times the model calls, and averages how long the first token took', () => {
    const timed = [
      event(1, 'model.request.started', { runId: 'r1' }),
      // Sent at 100 (400 back, less the 300 it took), first piece at 260.
      event(
        4,
        'model.response.completed',
        { runId: 'r1', durationMs: 300 },
        { firstTokenAt: 260, ...usage(10, 5) },
      ),
      event(5, 'model.request.started', { runId: 'r1' }),
      event(
        9,
        'model.response.completed',
        { runId: 'r1', durationMs: 100 },
        { firstTokenAt: 840, ...usage(10, 5) },
      ),
    ]
    expect(spendUpTo(timed, 3).conversation).toMatchObject({
      modelCalls: 2,
      modelMs: 400,
      slowestModelMs: 300,
      // 160ms on the first call, 40ms on the second.
      firstTokenMs: 100,
      elapsedMs: 800,
    })
  })

  it('says nothing about the first token when no call recorded one', () => {
    expect(spendUpTo(events, 7).conversation.firstTokenMs).toBeUndefined()
  })

  it('adds up the time tools spent running', () => {
    const tools = [
      event(1, 'tool.call.started', { runId: 'r1', toolCallId: 'tc1' }),
      event(2, 'tool.call.completed', { runId: 'r1', toolCallId: 'tc1' }, { durationMs: 580 }),
    ]
    expect(spendUpTo(tools, 1).conversation).toMatchObject({
      toolCalls: 1,
      toolMs: 580,
      slowestToolMs: 580,
    })
  })

  it('has no run half when the event belongs to none', () => {
    expect(spendUpTo(events, 0).run).toBeUndefined()
  })
})

describe('callUpTo', () => {
  const call = [
    event(1, 'step.started', { runId: 'r1', stepIndex: 0 }),
    event(2, 'model.request.started', { runId: 'r1', stepIndex: 0 }, { model: 'fake-model' }),
    // Sent at 200, first piece at 340, last at 390, back at 500.
    event(
      5,
      'model.response.completed',
      { runId: 'r1', stepIndex: 0, durationMs: 300 },
      {
        firstTokenAt: 340,
        lastTokenAt: 390,
        stopReason: 'tool-use',
        deltaCount: 3,
        ...usage(1200, 75),
      },
    ),
    event(6, 'tool.call.requested', { runId: 'r1', stepIndex: 0, toolCallId: 'tc1' }),
    event(7, 'step.started', { runId: 'r1', stepIndex: 1 }),
  ]

  it('times the one call, not the run around it', () => {
    expect(callUpTo(call, 2)).toEqual({
      model: 'fake-model',
      tookMs: 300,
      firstTokenMs: 140,
      streamedMs: 50,
      inputTokens: 1200,
      outputTokens: 75,
      stopReason: 'tool-use',
      pieces: 3,
      failed: false,
      isSelected: true,
    })
  })

  it('finds the call for an event in the same step', () => {
    // The tool request that the answer asked for, and the step that opened it.
    expect(callUpTo(call, 3)?.tookMs).toBe(300)
    expect(callUpTo(call, 3)?.isSelected).toBe(false)
    expect(callUpTo(call, 0)?.tookMs).toBe(300)
  })

  it('has nothing to say for a step whose call has not happened', () => {
    expect(callUpTo(call, 4)).toBeUndefined()
    expect(callUpTo([event(1, 'message.appended', { nodeId: 'n1' })], 0)).toBeUndefined()
  })
})

describe('openUpTo', () => {
  const events = [
    event(1, 'run.started', { runId: 'r1' }),
    event(2, 'tool.call.requested', { runId: 'r1', toolCallId: 'tc1', name: 'weather' }),
    event(3, 'tool.call.started', { runId: 'r1', toolCallId: 'tc1', name: 'weather' }),
    event(4, 'tool.call.completed', { runId: 'r1', toolCallId: 'tc1', name: 'weather' }),
    event(5, 'run.completed', { runId: 'r1' }),
  ]

  it('lists what had started and not finished, with how long it had waited', () => {
    const open = openUpTo(events, 2)
    expect(open).toEqual([
      { kind: 'tool call', name: 'weather', runId: 'r1', waitingMs: 100 },
      { kind: 'run', name: 'r1', runId: 'r1', waitingMs: 200 },
    ])
  })

  it('is empty once everything has finished', () => {
    expect(openUpTo(events, 4)).toEqual([])
  })
})

describe('contextUpTo', () => {
  const nodes = [node('n1', 'user'), node('n2', 'assistant', 'n1'), node('n3', 'user', 'n2')]
  const events = [
    event(1, 'message.appended', { nodeId: 'n1' }),
    event(
      2,
      'context.assembled',
      { runId: 'r1' },
      { model: 'fake-model', systemPrompt: { value: 'be terse' } },
    ),
    event(3, 'message.appended', { nodeId: 'n2', causedByRunId: 'r1' }),
    event(4, 'message.appended', { nodeId: 'n3' }),
  ]

  it('walks the messages the model would have been handed, in order', () => {
    const context = contextUpTo(events, 2, nodes)
    expect(context.messages.map((message) => message.nodeId)).toEqual(['n1', 'n2'])
    expect(context.systemPrompt).toBe('be terse')
    expect(context.model).toBe('fake-model')
  })

  it('keeps the last prompt a step stated when a later step only pointed at it', () => {
    const pointed = [
      ...events,
      event(5, 'context.assembled', { runId: 'r2' }, { systemPrompt: { seq: 2 } }),
    ]
    expect(contextUpTo(pointed, 4, nodes).systemPrompt).toBe('be terse')
  })

  it('is empty before any message was appended', () => {
    expect(contextUpTo([event(1, 'run.started', { runId: 'r1' })], 0, nodes).messages).toEqual([])
  })
})

const request = (data: string) => ({
  providerId: 'anthropic',
  model: 'claude-haiku-5-5',
  renderedBytes: data.length,
  request: { kind: 'inline', mediaType: 'application/json', bytes: data.length, data, tags: [] },
})

describe('toolCallContextUpTo', () => {
  const events = [
    event(1, 'run.started', { runId: 'r1' }, { runKind: 'conversation' }),
    event(2, 'context.assembled', { runId: 'r1' }, { model: 'claude-haiku-5-5' }),
    event(3, 'model.request.started', { runId: 'r1' }, { model: 'claude-haiku-5-5' }),
    event(4, 'run.started', { runId: 'r2' }, { runKind: 'conversation' }),
    event(5, 'model.request.started', { runId: 'r2' }, request('{"system":"Judge","n":1}')),
    event(6, 'model.response.completed', { runId: 'r2' }),
  ]

  it("gives what a tool's call sent once the request is written", () => {
    expect(toolCallContextUpTo(events, 5)).toStrictEqual({
      origin: 'tool',
      model: 'claude-haiku-5-5',
      providerId: 'anthropic',
      request: { kind: 'text', mediaType: 'application/json', text: '{"system":"Judge","n":1}' },
    })
  })

  it('has no request before it is written, and still says whose call it is', () => {
    expect(toolCallContextUpTo(events, 3)).toStrictEqual({ origin: 'tool' })
  })

  it('is absent for a run that reads the conversation', () => {
    expect(toolCallContextUpTo(events, 2)).toBeUndefined()
  })

  it('says a call made outside any turn is one, by the kind its run started with', () => {
    const standalone = [
      event(1, 'run.started', { runId: 'r4' }, { runKind: 'call' }),
      event(2, 'model.request.started', { runId: 'r4' }, request('{"n":1}')),
    ]
    expect(toolCallContextUpTo(standalone, 1)).toMatchObject({ origin: 'call' })
  })

  it('points at the blob when the request was too big to sit in the event', () => {
    const big = [
      event(1, 'run.started', { runId: 'r5' }, { runKind: 'call' }),
      event(
        2,
        'model.request.started',
        { runId: 'r5' },
        {
          model: 'm',
          request: {
            kind: 'ref',
            mediaType: 'application/json',
            bytes: 900_000,
            uri: 'blob:sha256:abc',
            hash: 'sha256:abc',
            tags: ['internal'],
          },
        },
      ),
    ]
    expect(toolCallContextUpTo(big, 1)?.request).toStrictEqual({
      kind: 'blob',
      mediaType: 'application/json',
      uri: 'blob:sha256:abc',
      bytes: 900_000,
    })
  })

  it('has no request for a call written before requests were kept', () => {
    const old = [
      event(1, 'run.started', { runId: 'r3' }, { runKind: 'conversation' }),
      event(2, 'model.request.started', { runId: 'r3' }, { model: 'm', renderedBytes: 9 }),
    ]
    expect(toolCallContextUpTo(old, 1)).toStrictEqual({ origin: 'tool', model: 'm' })
  })

  it('is absent for an event outside every run', () => {
    expect(toolCallContextUpTo([event(1, 'message.appended', { nodeId: 'n1' })], 0)).toBeUndefined()
  })

  it("gives the purpose a call named, and the response in its request's step", () => {
    const reply = (data: string) => ({
      response: { kind: 'inline', mediaType: 'application/json', bytes: 2, data, tags: [] },
    })
    const ask = (n: number) => ({ ...request(`{"n":${n}}`), purpose: 'fit-score' })
    const calls = [
      event(1, 'run.started', { runId: 'r6' }, { runKind: 'conversation' }),
      event(2, 'model.request.started', { runId: 'r6', stepIndex: 0 }, ask(1)),
      event(3, 'model.response.completed', { runId: 'r6', stepIndex: 0 }, reply('{"a":1}')),
      event(4, 'model.request.started', { runId: 'r6', stepIndex: 1 }, ask(2)),
      event(5, 'model.response.completed', { runId: 'r6', stepIndex: 1 }, reply('{"a":2}')),
    ]
    expect(toolCallContextUpTo(calls, 2)).toMatchObject({
      purpose: 'fit-score',
      request: { kind: 'text', text: '{"n":1}' },
      response: { kind: 'text', mediaType: 'application/json', text: '{"a":1}' },
    })
    // The second request is selected and has no answer yet. The first step's
    // answer is not shown under it.
    const asked = toolCallContextUpTo(calls, 3)
    expect(asked?.request).toMatchObject({ text: '{"n":2}' })
    expect(asked).not.toHaveProperty('response')
    expect(toolCallContextUpTo(calls, 4)?.response).toMatchObject({ text: '{"a":2}' })
  })
})

describe('toolDetail', () => {
  it('gives the detail a tool kept on its completion', () => {
    const completed = event(
      1,
      'tool.call.completed',
      { runId: 'r1' },
      {
        name: 'suggest',
        detail: {
          kind: 'inline',
          mediaType: 'application/json',
          bytes: 7,
          data: '{"v":1}',
          tags: ['internal'],
        },
      },
    )
    expect(toolDetail(completed)).toStrictEqual({
      kind: 'text',
      mediaType: 'application/json',
      text: '{"v":1}',
    })
  })

  it('points at the blob when the detail was too big to sit in the event', () => {
    const completed = event(
      1,
      'tool.call.completed',
      { runId: 'r1' },
      {
        detail: {
          kind: 'ref',
          mediaType: 'application/json',
          bytes: 90_000,
          uri: 'blob:sha256:def',
          hash: 'sha256:def',
          tags: ['internal'],
        },
      },
    )
    expect(toolDetail(completed)).toStrictEqual({
      kind: 'blob',
      mediaType: 'application/json',
      uri: 'blob:sha256:def',
      bytes: 90_000,
    })
  })

  it('is absent from a completion with none, and from any other event', () => {
    expect(toolDetail(event(1, 'tool.call.completed', {}, { name: 'clock' }))).toBeUndefined()
    expect(toolDetail(event(1, 'tool.call.started', {}, { detail: {} }))).toBeUndefined()
  })
})

describe('positionUpTo', () => {
  const nodes = [node('n1', 'user'), node('n2', 'assistant', 'n1')]
  const events = [
    event(1, 'message.appended', { nodeId: 'n1' }),
    event(2, 'message.appended', { nodeId: 'n2' }),
  ]

  it('says how far along the path the event sits', () => {
    expect(positionUpTo(events, 0, nodes, 'edit', 2)).toEqual({
      branchReason: 'edit',
      headNodeId: 'n1',
      messagesSoFar: 1,
      messagesOnPath: 2,
      forksAhead: 2,
    })
  })
})
