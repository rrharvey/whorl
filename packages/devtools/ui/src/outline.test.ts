/**
 * The inspector's outline, built from run reports: which rows a run holds and
 * in what order, the ids that name them, and the walks the screen makes over
 * them.
 */

import { describe, expect, it } from 'vitest'
import { modelNode, report, toolNode } from './fixtures.test-support.js'
import {
  buildOutline,
  currentRowId,
  openAllUnder,
  pathTo,
  rowOfThing,
  thingOfRow,
  visibleRows,
  type OutlineNode,
} from './outline.js'

const ids = (nodes: readonly OutlineNode[]): readonly string[] => nodes.map((node) => node.id)

// Run 1 asks for a tool in step 0, and that tool starts run 2 beneath it.
const beneath = report('r2', 30, 60, [[modelNode(32, 50)]], { runKind: 'delegate' })
const top = report('r1', 0, 100, [
  [
    modelNode(0, 20, { stopReason: 'tool-use' }),
    toolNode('t 1', 'delegate', 20, 70, {
      children: [{ kind: 'sub-run', report: beneath }],
    }),
  ],
  [modelNode(70, 100)],
])

const outline = buildOutline({
  conversation: true,
  runs: [
    { runId: 'r1', report: top, steps: [], toolCallIds: [] },
    // The chat lists a run beneath as well. It stays under the call that started it.
    { runId: 'r2', report: beneath, steps: [], toolCallIds: [] },
    // A run with no report yet is drawn from what the chat saw.
    { runId: 'r3', steps: [{ stepIndex: 0 }], toolCallIds: ['t9'] },
  ],
})

describe('the outline of a conversation', () => {
  it('puts the conversation first, then each run once, in the order given', () => {
    expect(ids(outline.roots)).toStrictEqual(['conversation', 'run:r1', 'run:r3'])
  })

  it("lists a run's steps and tool calls in time order, then the lines about the whole run", () => {
    const run = outline.byId.get('run:r1')
    expect(ids(run?.children ?? [])).toStrictEqual([
      'call:r1:0',
      'tool:t%201',
      'call:r1:1',
      'run:r1/facts',
      'run:r1/time',
      'run:r1/cost',
    ])
  })

  it('gives a model call its parts, and a tool call its details and the run it started', () => {
    expect(ids(outline.byId.get('call:r1:0')?.children ?? [])).toStrictEqual([
      'call:r1:0/request',
      'call:r1:0/response',
      'call:r1:0/usage',
    ])
    // Only the conversation's first request has none before it to compare with.
    expect(ids(outline.byId.get('call:r3:0')?.children ?? [])).toContain('call:r3:0/diff')
    expect(ids(outline.byId.get('tool:t%201')?.children ?? [])).toStrictEqual([
      'tool:t%201/details',
      'run:r2',
    ])
    const sub = outline.byId.get('run:r2')
    expect(sub?.depth).toBe(2)
    expect(ids(sub?.children ?? []).slice(0, 2)).toStrictEqual(['call:r2:0', 'run:r2/facts'])
  })

  it('draws a run with no report from the steps and tool calls the chat saw', () => {
    const run = outline.byId.get('run:r3')
    expect(run?.kind === 'run' ? run.row : 'not a run').toBeUndefined()
    expect(ids(run?.children ?? []).slice(0, 2)).toStrictEqual(['call:r3:0', 'tool:t9'])
  })

  it('opens a "waiting on" row only for a run that is waiting', () => {
    const waiting = buildOutline({
      conversation: false,
      runs: [
        {
          runId: 'r1',
          report: report('r1', 0, undefined, [], { waitingOnToolCallId: 't1' }),
          steps: [],
          toolCallIds: [],
        },
      ],
    })
    expect(waiting.byId.has('run:r1/waiting')).toBe(true)
    expect(outline.byId.has('run:r1/waiting')).toBe(false)
  })
})

describe('walking the outline', () => {
  it('finds the path from the top down to a row', () => {
    expect(pathTo(outline, 'call:r2:0/usage')).toStrictEqual([
      'run:r1',
      'tool:t%201',
      'run:r2',
      'call:r2:0',
      'call:r2:0/usage',
    ])
    expect(pathTo(outline, 'run:nowhere')).toStrictEqual([])
  })

  it('lists only the rows whose parents are all open', () => {
    const shown = visibleRows(outline, new Set(['run:r1', 'call:r2:0']))
    // call:r2:0 is open, but run:r2 above it is shut, so it does not show.
    expect(ids(shown)).toContain('tool:t%201')
    expect(ids(shown)).not.toContain('call:r2:0')
    expect(ids(shown)).not.toContain('tool:t%201/details')
  })

  it('opens every row under one, the row itself included', () => {
    const all = openAllUnder(outline, 'tool:t%201')
    expect(all[0]).toBe('tool:t%201')
    expect(all).toContain('run:r2/cost')
    expect(all).toContain('call:r2:0/diff')
    expect(all).not.toContain('call:r1:1')
  })

  it('names a row from what the chat points at, and back', () => {
    expect(rowOfThing({ kind: 'run', runId: 'r1' })).toBe('run:r1')
    expect(rowOfThing({ kind: 'call', runId: 'r1', stepIndex: 1, section: 'response' })).toBe(
      'call:r1:1/response',
    )
    expect(rowOfThing({ kind: 'message', nodeId: 'n1' })).toBeUndefined()
    // A section row marks the call that holds it in the chat.
    expect(thingOfRow(outline, 'tool:t%201/details')).toStrictEqual({
      kind: 'tool',
      toolCallId: 't 1',
    })
    expect(thingOfRow(outline, 'run:r2/time')).toStrictEqual({ kind: 'run', runId: 'r2' })
  })
})

describe('a row named by an older link', () => {
  it.each([
    ['call:r1:0/timing', 'call:r1:0/usage'],
    ['before:r1:0', 'call:r1:0'],
    ['tool:t1/input', 'tool:t1'],
    ['tool:t1/output', 'tool:t1'],
    ['tool:t1/timing', 'tool:t1/details'],
    ['run:r1/deviations', 'run:r1'],
    ['run:r1/check', 'run:r1'],
    ['run:r1/scores', 'run:r1'],
    ['run:r1/try', 'run:r1'],
    ['run:r1/about', 'run:r1/facts'],
  ])('opens %s at %s', (old, now) => {
    expect(currentRowId(old)).toBe(now)
  })

  it('leaves a row that still exists alone', () => {
    for (const id of ['conversation', 'run:r1/cost', 'call:r1:0/diff', 'tool:t1']) {
      expect(currentRowId(id)).toBe(id)
    }
  })
})
