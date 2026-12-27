import type { ConversationTreeView } from '../../dist/advanced.js'
import { describe, expect, it } from 'vitest'
import { contextUpTo, positionUpTo, type FoldEvent } from './folds.js'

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

  it('keeps the tools a step offered, and the last list when a later step only pointed at it', () => {
    const forecast = {
      name: 'forecast',
      description: 'The forecast for a city.',
      inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
    }
    const offered = [
      event(1, 'message.appended', { nodeId: 'n1' }),
      event(
        2,
        'context.assembled',
        { runId: 'r1', stepIndex: 0 },
        { tools: { value: [forecast] } },
      ),
      event(3, 'context.assembled', { runId: 'r1', stepIndex: 1 }, { tools: { seq: 2 } }),
    ]
    expect(contextUpTo(offered, 0, nodes).tools).toBeUndefined()
    expect(contextUpTo(offered, 1, nodes).tools).toEqual([forecast])
    expect(contextUpTo(offered, 2, nodes).tools).toEqual([forecast])
  })

  it('keeps `strict` on a tool the record states as strict, and only then', () => {
    const forecast = {
      name: 'forecast',
      description: 'The forecast for a city.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }
    const stated = [
      event(1, 'message.appended', { nodeId: 'n1' }),
      event(
        2,
        'context.assembled',
        { runId: 'r1', stepIndex: 0 },
        {
          tools: {
            value: [
              { ...forecast, strict: true },
              { ...forecast, name: 'loose' },
            ],
          },
        },
      ),
    ]
    expect(contextUpTo(stated, 1, nodes).tools).toStrictEqual([
      { ...forecast, strict: true },
      { ...forecast, name: 'loose' },
    ])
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
