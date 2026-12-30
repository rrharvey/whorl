import type { ClientEvent } from '../client/index.js'
import { conversationId, runId, stepId, toolCallId } from '../events/index.js'
import { eventId } from '../events/ids.js'
import { describe, expect, it } from 'vitest'
import { applyClientEvent as applyToTree, EMPTY_TREE } from './fold.js'
import {
  applyClientEvent,
  EMPTY_RECONCILED,
  reconcileAgainstTree,
  resetOnReconnect,
} from './reconcile.js'

const CONVO = conversationId('conv_1')
const RUN = runId('run_1')
const STEP = stepId('step_1')
const CALL = toolCallId('call_1')

let counter = 0
function fresh(): string {
  counter += 1
  return `id_${counter}`
}

function delta(anchorId: string, index: number, text: string): ClientEvent {
  return {
    id: eventId(fresh()),
    type: 'model.output.delta',
    durability: 'transient',
    ts: 0,
    conversationId: CONVO,
    runId: RUN,
    stepId: STEP,
    payload: { anchorId, deltaIndex: index, text },
  }
}

function responseCompleted(): ClientEvent {
  return {
    id: eventId(fresh()),
    type: 'model.response.completed',
    durability: 'durable',
    ts: 0,
    conversationId: CONVO,
    runId: RUN,
    stepId: STEP,
    seq: counter,
    payload: {},
  }
}

function toolEvent(type: string, payload: unknown = {}): ClientEvent {
  return {
    id: eventId(fresh()),
    type,
    durability: 'durable',
    ts: 0,
    conversationId: CONVO,
    runId: RUN,
    toolCallId: CALL,
    seq: counter,
    payload,
  }
}

describe('applyClientEvent (deltas)', () => {
  it('accumulates deltas in order under one anchor', () => {
    let state = EMPTY_RECONCILED
    state = applyClientEvent(state, delta('anchor_1', 0, 'Hel'))
    state = applyClientEvent(state, delta('anchor_1', 1, 'lo'))
    const progress = state.deltas.get(eventId('anchor_1'))
    expect(progress?.text).toBe('Hello')
    expect(progress?.lastIndex).toBe(1)
  })

  it('tolerates a gap in deltaIndex', () => {
    let state = EMPTY_RECONCILED
    state = applyClientEvent(state, delta('anchor_1', 0, 'A'))
    state = applyClientEvent(state, delta('anchor_1', 3, 'B'))
    expect(state.deltas.get(eventId('anchor_1'))?.text).toBe('AB')
  })

  it('clears deltas for the same run+step once the model response lands', () => {
    let state = EMPTY_RECONCILED
    state = applyClientEvent(state, delta('anchor_1', 0, 'hi'))
    expect(state.deltas.size).toBe(1)
    state = applyClientEvent(state, responseCompleted())
    expect(state.deltas.size).toBe(0)
  })

  it('ignores a malformed delta payload without throwing', () => {
    const bogus: ClientEvent = {
      id: eventId(fresh()),
      type: 'model.output.delta',
      durability: 'transient',
      ts: 0,
      conversationId: CONVO,
      runId: RUN,
      payload: { nope: true },
    }
    expect(() => applyClientEvent(EMPTY_RECONCILED, bogus)).not.toThrow()
    expect(applyClientEvent(EMPTY_RECONCILED, bogus)).toBe(EMPTY_RECONCILED)
  })
})

describe('applyClientEvent (tool calls)', () => {
  it('walks a tool call through its status lifecycle', () => {
    let state = EMPTY_RECONCILED
    state = applyClientEvent(state, toolEvent('tool.call.requested', { name: 'approve' }))
    expect(state.toolCalls.get(CALL)?.status).toBe('requested')
    expect(state.toolCalls.get(CALL)?.name).toBe('approve')

    state = applyClientEvent(state, toolEvent('tool.call.started'))
    expect(state.toolCalls.get(CALL)?.status).toBe('started')
    // name survives from the requested event, even though `started` doesn't repeat it
    expect(state.toolCalls.get(CALL)?.name).toBe('approve')

    state = applyClientEvent(state, toolEvent('tool.call.completed'))
    expect(state.toolCalls.get(CALL)?.status).toBe('completed')
  })

  it('ignores a tool event with no toolCallId', () => {
    const event: ClientEvent = {
      id: eventId(fresh()),
      type: 'tool.call.started',
      durability: 'durable',
      ts: 0,
      conversationId: CONVO,
      runId: RUN,
      seq: counter,
      payload: {},
    }
    expect(applyClientEvent(EMPTY_RECONCILED, event)).toBe(EMPTY_RECONCILED)
  })
})

function progressEvent(payload: unknown): ClientEvent {
  return {
    id: eventId(fresh()),
    type: 'run.progress',
    durability: 'transient',
    ts: 0,
    conversationId: CONVO,
    runId: RUN,
    stepId: STEP,
    toolCallId: CALL,
    payload,
  }
}

describe('applyClientEvent (tool progress)', () => {
  it('keeps the latest progress beside the call, through later status changes', () => {
    let state = EMPTY_RECONCILED
    state = applyClientEvent(state, toolEvent('tool.call.requested', { name: 'search' }))
    state = applyClientEvent(state, toolEvent('tool.call.started'))
    state = applyClientEvent(state, progressEvent({ index: 0, data: 'searching' }))
    state = applyClientEvent(state, progressEvent({ index: 1, data: { done: 2 } }))
    state = applyClientEvent(state, toolEvent('tool.call.completed'))
    expect(state.toolCalls.get(CALL)).toStrictEqual({
      toolCallId: CALL,
      runId: RUN,
      name: 'search',
      status: 'completed',
      progress: { done: 2 },
    })
  })

  it('adds the call when progress arrives before the call’s own events', () => {
    const state = applyClientEvent(EMPTY_RECONCILED, progressEvent({ index: 0, data: null }))
    expect(state.toolCalls.get(CALL)).toStrictEqual({
      toolCallId: CALL,
      runId: RUN,
      status: 'started',
      progress: null,
    })
  })

  it('moves an approved call to started, and leaves a completed one completed', () => {
    const late = progressEvent({ index: 0, data: 'reading' })
    const approved = applyClientEvent(EMPTY_RECONCILED, toolEvent('tool.call.authorized'))
    expect(applyClientEvent(approved, late).toolCalls.get(CALL)?.status).toBe('started')
    const completed = applyClientEvent(EMPTY_RECONCILED, toolEvent('tool.call.completed'))
    expect(applyClientEvent(completed, late).toolCalls.get(CALL)?.status).toBe('completed')
  })

  it('ignores a payload with no data', () => {
    expect(applyClientEvent(EMPTY_RECONCILED, progressEvent({ index: 0 }))).toBe(EMPTY_RECONCILED)
    expect(applyClientEvent(EMPTY_RECONCILED, progressEvent('half'))).toBe(EMPTY_RECONCILED)
  })

  it('a new connection keeps the watched run’s call with its progress', () => {
    const state = applyClientEvent(EMPTY_RECONCILED, progressEvent({ index: 0, data: 'searching' }))
    expect([...resetOnReconnect(state, RUN).toolCalls.values()]).toStrictEqual([
      { toolCallId: CALL, runId: RUN, status: 'started', progress: 'searching' },
    ])
    expect(resetOnReconnect(state, undefined).toolCalls.size).toBe(0)
  })
})

describe('applyClientEvent (progress outside a tool call)', () => {
  // Sent by a hook, a reply check or a resolver, so it names no call.
  const said = (data: unknown): ClientEvent => {
    const { toolCallId: _none, ...event } = progressEvent({ index: 0, data })
    return event
  }
  const loading = applyClientEvent(EMPTY_RECONCILED, said('loading'))
  const { seq: _seq, ...unrelated } = toolEvent('tool.call.started')
  const event = (type: string, over: Partial<ClientEvent> = {}): ClientEvent => {
    const { toolCallId: _none, ...rest } = unrelated
    return { ...rest, type, payload: {}, ...over }
  }
  const text = { anchorId: 'evt_a', deltaIndex: 0, text: 'The' }

  it('keeps the latest beside the run and makes no call pending', () => {
    expect(loading.toolCalls.size).toBe(0)
    expect(loading.progress).toStrictEqual({ runId: RUN, data: 'loading' })
    expect(applyClientEvent(loading, said(null)).progress).toStrictEqual({ runId: RUN, data: null })
  })

  it.each([
    ['answer text', event('model.output.delta', { payload: text })],
    ['the assistant’s message', event('message.appended', { payload: { role: 'assistant' } })],
    ['a pause', event('run.paused')],
    ['the run completing', event('run.completed')],
    ['the run failing', event('run.failed')],
    ['the run being cancelled', event('run.cancelled')],
  ])('goes when %s arrives', (_what, next) => {
    expect(applyClientEvent(loading, next)).not.toHaveProperty('progress')
  })

  it.each([
    ['another message', event('message.appended', { payload: { role: 'tool' } })],
    ['a tool call starting', toolEvent('tool.call.started')],
    ['a tool’s progress', progressEvent({ index: 1, data: 'reading' })],
    ['another run ending', event('run.completed', { runId: runId('run_other') })],
    [
      'another run’s text',
      event('model.output.delta', { runId: runId('run_other'), payload: text }),
    ],
  ])('stays through %s', (_what, next) => {
    expect(applyClientEvent(loading, next).progress?.data).toBe('loading')
  })

  it('stays on a new connection that watches the same run, and goes on any other', () => {
    expect(resetOnReconnect(loading, RUN).progress?.data).toBe('loading')
    expect(resetOnReconnect(loading, 'run_other')).not.toHaveProperty('progress')
    expect(resetOnReconnect(loading, undefined)).not.toHaveProperty('progress')
  })
})

describe('reconcileAgainstTree', () => {
  it('drops a tool call once a tool-role message with a matching toolCallId lands', () => {
    let state = applyClientEvent(
      EMPTY_RECONCILED,
      toolEvent('tool.call.requested', { name: 'approve' }),
    )
    expect(state.toolCalls.size).toBe(1)

    let tree = EMPTY_TREE
    tree = applyToTree(tree, {
      id: eventId(fresh()),
      type: 'message.appended',
      durability: 'durable',
      ts: 0,
      conversationId: CONVO,
      seq: counter,
      payload: { nodeId: 'n1', role: 'tool', toolCallId: CALL, parts: [] },
    })

    state = reconcileAgainstTree(state, tree)
    expect(state.toolCalls.size).toBe(0)
  })

  it('the requesting assistant message refreshes the call but does not resolve it', () => {
    // This is the client-side-tool-pause case: the assistant message naming
    // the call lands well before its outcome, and it must stay pending —
    // that's exactly when a "waiting on you" UI needs to show it.
    let state = applyClientEvent(
      EMPTY_RECONCILED,
      toolEvent('tool.call.requested', { name: 'approve' }),
    )

    let tree = EMPTY_TREE
    tree = applyToTree(tree, {
      id: eventId(fresh()),
      type: 'message.appended',
      durability: 'durable',
      ts: 0,
      conversationId: CONVO,
      seq: counter,
      payload: {
        nodeId: 'n1',
        role: 'assistant',
        parts: [],
        toolCalls: [
          { toolCallId: CALL, name: 'approve', arguments: { kind: 'inline', data: '{}' } },
        ],
      },
    })

    state = reconcileAgainstTree(state, tree)
    expect(state.toolCalls.size).toBe(1)
    expect(state.toolCalls.get(CALL)?.arguments).toEqual({ kind: 'inline', data: '{}' })

    // Only the tool-role outcome message actually resolves it.
    tree = applyToTree(tree, {
      id: eventId(fresh()),
      type: 'message.appended',
      durability: 'durable',
      ts: 0,
      conversationId: CONVO,
      seq: counter,
      payload: { nodeId: 'n2', parentNodeId: 'n1', role: 'tool', toolCallId: CALL, parts: [] },
    })
    state = reconcileAgainstTree(state, tree)
    expect(state.toolCalls.size).toBe(0)
  })

  it('drops a denied call immediately, with no tree involved', () => {
    let state = applyClientEvent(
      EMPTY_RECONCILED,
      toolEvent('tool.call.requested', { name: 'approve' }),
    )
    expect(state.toolCalls.size).toBe(1)
    state = applyClientEvent(state, toolEvent('tool.call.denied'))
    expect(state.toolCalls.size).toBe(0)
  })

  it('leaves a pending tool call alone when nothing in the tree resolves it', () => {
    const state = applyClientEvent(
      EMPTY_RECONCILED,
      toolEvent('tool.call.requested', { name: 'approve' }),
    )
    const result = reconcileAgainstTree(state, EMPTY_TREE)
    expect(result.toolCalls.size).toBe(1)
    expect(result).toBe(state)
  })

  it('is a no-op when nothing changes', () => {
    const state = EMPTY_RECONCILED
    expect(reconcileAgainstTree(state, EMPTY_TREE)).toBe(state)
  })
})
