/**
 * The rail for a host record: what the host kept of one piece of a tool's
 * work, such as a paid call the tool made.
 *
 * A record is not an event, so none of the event tabs apply. Nothing folds up
 * to it. This shows the record as the host gave it: its label, its outcome and
 * cost, the facts the host chose, and the payload as JSON.
 *
 * Everything here is the host's content and reaches the DOM as text nodes only.
 */

import type { HostRecord, TimelineRun } from '../../../dist/index.js'
import type { TimelineEvent } from '../../../dist/advanced.js'
import { For, Show } from 'solid-js'
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { clockTime } from '../event-detail.js'
import { formatCost, formatMs } from '../format.js'
import { tookMs } from '../host-rows.js'

export function HostRecordDetail(props: {
  readonly record: HostRecord
  readonly runs: readonly TimelineRun[]
  readonly events: readonly TimelineEvent[]
}) {
  const run = () => props.runs.find((each) => String(each.runId) === String(props.record.runId))

  // The tool the record was made in, named off that call's own request.
  const toolName = () =>
    props.record.toolCallId === undefined
      ? undefined
      : props.events.find(
          (event) =>
            event.type === 'tool.call.requested' && event.toolCallId === props.record.toolCallId,
        )?.name

  const hint = () => {
    const parts = [
      run() === undefined ? String(props.record.runId) : `run ${run()?.sequence}`,
      clockTime(props.record.ts),
    ]
    const took = tookMs(props.record)
    if (took !== undefined) parts.push(`took ${formatMs(took)}`)
    return parts.join(' · ')
  }

  return (
    <section class="rail-section">
      <p class="detail-type mono">host record · {props.record.kind}</p>
      <p class="rail-hint mono">{hint()}</p>
      <p class="view-scope micro-label">
        What the host recorded of this work. The host keeps it, so no event tab applies.
      </p>

      <div class="fact">
        <span class="fact-label micro-label">what</span>
        <span class="fact-value">{props.record.label}</span>
      </div>
      <Show when={props.record.toolCallId} keyed>
        {(callId) => (
          <div class="fact">
            <span class="fact-label micro-label">made in</span>
            <span class="fact-value mono">
              {toolName() ?? 'a tool call'} · {callId}
            </span>
          </div>
        )}
      </Show>
      <Show when={props.record.outcome} keyed>
        {(outcome) => (
          <div class="fact">
            <span class="fact-label micro-label">how it came out</span>
            <span class="fact-value">
              <Badge kind={outcome === 'running' ? 'muted' : outcomeKind(outcome)}>{outcome}</Badge>
            </span>
          </div>
        )}
      </Show>
      <Show when={props.record.costUsd !== undefined}>
        <div class="fact">
          <span class="fact-label micro-label">money</span>
          <span class="fact-value mono">
            {formatCost({ currency: 'USD', amount: props.record.costUsd ?? 0 })}
          </span>
        </div>
      </Show>
      <For each={Object.entries(props.record.facts ?? {})}>
        {([label, value]) => (
          <div class="fact">
            <span class="fact-label micro-label">{label}</span>
            <span class="fact-value">{String(value)}</span>
          </div>
        )}
      </For>
      <Show when={props.record.payload !== undefined}>
        <JsonView value={props.record.payload} />
      </Show>
    </section>
  )
}
