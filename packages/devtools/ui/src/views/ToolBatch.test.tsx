/**
 * Calls that ran at the same time, as the inspector shows them: each row of
 * a batch says its place in it, and a call's Timing names the calls it ran
 * beside.
 */

import type { TimelineEvent } from '../../../dist/advanced.js'
import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it } from 'vitest'
import type { ChatToolCall, Thing } from '../chat.js'
import { event, report, toolNode } from '../fixtures.test-support.js'
import { buildOutline } from '../outline.js'
import { Outline, type OutlineEnv } from './Outline.jsx'
import { ToolSectionBody } from './ToolPanel.jsx'

const BATCH = { toolCallIds: ['call_1', 'call_2', 'call_3'], concurrency: 2 }

describe('a batch in the outline', () => {
  it('gives each row of the batch its place in it', () => {
    const outline = buildOutline({
      conversation: false,
      runs: [
        {
          runId: 'r1',
          steps: [],
          toolCallIds: [],
          report: report('r1', 0, 100, [
            [
              toolNode('call_1', 'forecast', 10, 40, { batch: BATCH }),
              toolNode('call_2', 'forecast', 10, 30, { batch: BATCH }),
              toolNode('call_3', 'forecast', 30, 50, { batch: BATCH }),
              toolNode('call_4', 'save_note', 55, 60),
            ],
          ]),
        },
      ],
    })
    // Only the rows the test reads are given: the outline asks for nothing else
    // while every row is shut.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in with only the fields shut rows read
    const env = {
      timeline: { runs: [], reports: [] },
      chat: [],
      events: [],
    } as unknown as OutlineEnv
    const { container } = render(() => (
      <Outline
        outline={outline}
        open={new Set(['run:r1'])}
        focus={undefined}
        flash={undefined}
        env={env}
        maximized={false}
        onToggle={() => undefined}
        onFocus={() => undefined}
        onSetOpen={() => undefined}
        onCollapseAll={() => undefined}
        onMaximize={() => undefined}
      />
    ))

    const chips = [...container.querySelectorAll<HTMLElement>('.trace-batch')]
    expect(chips.map((chip) => chip.textContent)).toStrictEqual(['1/3', '2/3', '3/3'])
    expect(chips[0]?.getAttribute('title')).toContain('At most 2 ran at once')
  })
})

describe("a batched call's sections", () => {
  it('says its place in the batch and opens the calls it ran beside', () => {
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
      <>
        <ToolSectionBody
          section="output"
          conversationId="conv_1"
          call={call}
          events={[started]}
          hostRecords={[]}
          onInspect={(thing) => opened.push(thing)}
          onOpenRecord={() => undefined}
        />
        <ToolSectionBody
          section="timing"
          conversationId="conv_1"
          call={call}
          events={[started]}
          hostRecords={[]}
          onInspect={(thing) => opened.push(thing)}
          onOpenRecord={() => undefined}
        />
      </>
    ))

    expect(view.container.textContent).toContain('2 of 3')
    expect(view.container.textContent).toContain('ran alongside · at most 2 at once')
    fireEvent.click(view.getByText('call_3'))
    expect(opened).toStrictEqual([{ kind: 'tool', toolCallId: 'call_3' }])
  })
})
