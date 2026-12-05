/**
 * Calls that ran at the same time, as the trace and the tool panel show them:
 * the trace names how many ran together, and the panel names the calls a call
 * ran beside.
 */

import type { TimelineEvent } from '@rrharvey/whorl-devtools'
import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it } from 'vitest'
import type { ChatToolCall, Thing } from '../chat.js'
import { event, report, toolNode } from '../fixtures.test-support.js'
import { buildTrace } from '../trace.js'
import { RunTraceTable } from './RunTrace.jsx'
import { ToolPanel } from './ToolPanel.jsx'

const BATCH = { toolCallIds: ['call_1', 'call_2', 'call_3'], concurrency: 2 }

describe('a batch in the run trace', () => {
  it('names how many ran together on the first row only', () => {
    const trace = buildTrace(
      report('r1', 0, 100, [
        [
          toolNode('call_1', 'forecast', 10, 40, { batch: BATCH }),
          toolNode('call_2', 'forecast', 10, 30, { batch: BATCH }),
          toolNode('call_3', 'forecast', 30, 50, { batch: BATCH }),
          toolNode('call_4', 'save_note', 55, 60),
        ],
      ]),
    )
    const { container } = render(() => (
      <RunTraceTable trace={trace} selected={undefined} onInspect={() => undefined} />
    ))

    const chips = container.querySelectorAll('.trace-batch')
    expect([...chips].map((chip) => chip.textContent)).toStrictEqual(['3 together'])
    expect(chips[0]?.getAttribute('title')).toContain('At most 2 ran at once')
    expect(container.querySelectorAll('.trace-row.batched')).toHaveLength(3)
  })
})

describe('a batched call in the tool panel', () => {
  it('shows its place in the batch and opens the calls it ran beside', () => {
    const started: TimelineEvent = {
      ...event(2, 10, 'tool.call.started', { runId: 'r1', toolCallId: 'call_2' }),
      payload: { name: 'forecast', effectful: false, honorsIdempotencyKey: false, batch: BATCH },
    }
    const call: ChatToolCall<TimelineEvent> = {
      toolCallId: 'call_2',
      name: 'forecast',
      runId: 'r1',
      stepIndex: 0,
      status: 'completed',
      isError: false,
      durationMs: 20,
      events: [started],
      index: 0,
    }
    const opened: Thing[] = []
    const view = render(() => (
      <ToolPanel
        conversationId="conv_1"
        call={call}
        runLabel="run 1"
        hostRecords={[]}
        tab="timing"
        onTab={() => undefined}
        frame={{ maximized: false, onMaximize: () => undefined, onClose: () => undefined }}
        onInspect={(thing) => opened.push(thing)}
        onShowEvents={() => undefined}
        onOpenRecord={() => undefined}
      />
    ))

    expect(view.container.textContent).toContain('2 of 3')
    expect(view.container.textContent).toContain('ran alongside · at most 2 at once')
    fireEvent.click(view.getByText('call_3'))
    expect(opened).toStrictEqual([{ kind: 'tool', toolCallId: 'call_3' }])
  })
})
