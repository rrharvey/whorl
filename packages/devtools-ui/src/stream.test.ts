import { describe, expect, it } from 'vitest'
import { buildStream, type StreamEvent, type StreamNode, type StreamRun } from './stream.js'

// A conversation that forks at 'a2': the original line carries on with 'u3',
// and an edit branch starts at 'e3' four minutes later.
const nodes: StreamNode[] = [
  { nodeId: 'u1', role: 'user', ts: 100 },
  { nodeId: 'a2', parentNodeId: 'u1', role: 'assistant', ts: 200 },
  { nodeId: 'u3', parentNodeId: 'a2', role: 'user', ts: 300 },
  { nodeId: 'a4', parentNodeId: 'u3', role: 'assistant', ts: 400 },
  { nodeId: 'e3', parentNodeId: 'a2', role: 'user', ts: 500 },
  { nodeId: 'e4', parentNodeId: 'e3', role: 'assistant', ts: 600, interrupted: true },
]

const runs: StreamRun[] = [
  { runId: 'run-1', outcome: 'completed', headNodeId: 'u1' },
  { runId: 'run-2', outcome: 'completed', headNodeId: 'u3' },
  { runId: 'run-3', outcome: 'failed', headNodeId: 'e3' },
]

const events: StreamEvent[] = [
  { seq: 1, ts: 100, type: 'message.appended', nodeId: 'u1', payload: {} },
  { seq: 1, ts: 110, type: 'run.started', runId: 'run-1', payload: {} },
  { seq: 2, ts: 190, type: 'run.completed', runId: 'run-1', payload: {} },
  { seq: 2, ts: 200, type: 'message.appended', nodeId: 'a2', payload: {} },
  { seq: 3, ts: 300, type: 'message.appended', nodeId: 'u3', payload: {} },
  { seq: 1, ts: 310, type: 'run.started', runId: 'run-2', payload: {} },
  { seq: 4, ts: 400, type: 'message.appended', nodeId: 'a4', payload: {} },
  { seq: 5, ts: 490, type: 'branch.created', nodeId: 'a2', payload: {} },
  { seq: 6, ts: 500, type: 'message.appended', nodeId: 'e3', payload: {} },
  { seq: 1, ts: 510, type: 'run.started', runId: 'run-3', payload: {} },
  { seq: 7, ts: 600, type: 'message.appended', nodeId: 'e4', payload: {} },
]

const reasons = new Map([['a2', ['edit']]])

function types(items: ReturnType<typeof buildStream>['items']): string[] {
  return items.map((item) => (item.kind === 'event' ? item.event.type : 'FORK'))
}

describe('buildStream', () => {
  it('follows the line the head stands on, and stops at the fork to offer both ways', () => {
    const view = buildStream({ nodes, runs, events, head: 'e4', reasons })
    expect(view.path.map((node) => node.nodeId)).toEqual(['u1', 'a2', 'e3', 'e4'])

    // Events up to the fork, the chooser, then the chosen side — and nothing
    // from the side not taken.
    expect(types(view.items)).toEqual([
      'message.appended', // u1
      'run.started',
      'run.completed',
      'message.appended', // a2
      'branch.created',
      'FORK',
      'message.appended', // e3
      'run.started',
      'message.appended', // e4
    ])
  })

  it('describes each way forward: why it exists, how big it is, what went wrong', () => {
    const view = buildStream({ nodes, runs, events, head: 'e4', reasons })
    const fork = view.items.find((item) => item.kind === 'fork')
    expect(fork?.kind === 'fork' && fork.atNodeId).toBe('a2')
    const options = fork?.kind === 'fork' ? fork.options : []

    expect(options.map((option) => option.nodeId)).toEqual(['u3', 'e3'])
    expect(options[0]?.reason).toBeUndefined() // the original line was never branched
    expect(options[0]).toMatchObject({
      live: false,
      chosen: false,
      messages: 2,
      runs: 1,
      troubled: 0,
      interrupted: false,
      startedAt: 300,
    })
    expect(options[1]).toMatchObject({
      reason: 'edit',
      live: true,
      chosen: true,
      messages: 2,
      runs: 1,
      troubled: 1, // run-3 failed
      interrupted: true,
    })
  })

  it('a choice sends the stream down the other side', () => {
    const view = buildStream({
      nodes,
      runs,
      events,
      head: 'e4',
      reasons,
      choices: new Map([['a2', 'u3']]),
    })
    expect(view.path.map((node) => node.nodeId)).toEqual(['u1', 'a2', 'u3', 'a4'])
    const nodeIds = view.items.flatMap((item) =>
      item.kind === 'event' && item.event.nodeId !== undefined ? [item.event.nodeId] : [],
    )
    expect(nodeIds).not.toContain('e3')
    const fork = view.items.find((item) => item.kind === 'fork')
    expect(fork?.kind === 'fork' && fork.options.map((option) => option.chosen)).toEqual([
      true,
      false,
    ])
  })

  it('points at the first message that differs when both sides open the same way', () => {
    const same: StreamNode[] = [
      { nodeId: 'u1', role: 'user', ts: 100 },
      { nodeId: 'r1', parentNodeId: 'u1', role: 'user', ts: 200 },
      { nodeId: 'r1a', parentNodeId: 'r1', role: 'assistant', ts: 250 },
      { nodeId: 'r2', parentNodeId: 'u1', role: 'user', ts: 300 },
      { nodeId: 'r2a', parentNodeId: 'r2', role: 'assistant', ts: 350 },
    ]
    const view = buildStream({
      nodes: same,
      runs: [],
      events: [],
      head: 'r2a',
      previewOf: (node) => (node.role === 'user' ? 'same ask' : node.nodeId),
    })
    const fork = view.items.find((item) => item.kind === 'fork')
    expect(fork?.kind === 'fork' && fork.options.map((option) => option.showsNodeId)).toEqual([
      'r1a',
      'r2a',
    ])
  })

  it('a conversation with no fork is just its events, in order', () => {
    const linear = nodes.slice(0, 4)
    const view = buildStream({ nodes: linear, runs, events: events.slice(0, 7), head: 'a4' })
    expect(types(view.items)).not.toContain('FORK')
    expect(view.path.map((node) => node.nodeId)).toEqual(['u1', 'a2', 'u3', 'a4'])
  })

  it('has nothing to show for an empty conversation', () => {
    expect(buildStream({ nodes: [], runs: [], events: [] })).toEqual({ items: [], path: [] })
  })
})
