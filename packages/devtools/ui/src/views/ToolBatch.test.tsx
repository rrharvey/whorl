/**
 * Calls that ran at the same time, as the inspector shows them. Their bars
 * overlap in the outline, and a call's details name the calls it ran beside.
 */

import type { TimelineEvent } from '../../../dist/advanced.js'
import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it } from 'vitest'
import type { ChatToolCall, Thing } from '../chat.js'
import { event } from '../fixtures.test-support.js'
import { ToolDetails } from './ToolPanel.jsx'

const BATCH = { toolCallIds: ['call_1', 'call_2', 'call_3'], concurrency: 2 }

describe("a batched call's details", () => {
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
      <ToolDetails
        conversationId="conv_1"
        call={call}
        events={[started]}
        onInspect={(thing) => opened.push(thing)}
        onShowEvents={() => undefined}
      />
    ))

    expect(view.container.textContent).toContain('Call 2 of 3')
    expect(view.container.textContent).toContain('ran beside other calls · at most 2 at once')
    fireEvent.click(view.getByText('call_3'))
    expect(opened).toStrictEqual([{ kind: 'tool', toolCallId: 'call_3' }])
  })
})
