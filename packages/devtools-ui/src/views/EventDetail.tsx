/**
 * Everything one recorded event says, and nothing wider than that event.
 *
 * Ids in a payload are resolved to the message they name, since an id tells a
 * reader nothing. Facts and message text are log content — they reach the DOM
 * as text nodes only, never through `innerHTML`.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '@rharvey/whorl-devtools'
import { createMemo, For, Show } from 'solid-js'
import { ContentParts, partPreview } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { clockTime, eventFacts, eventOwner } from '../event-detail.js'
import { formatMs } from '../format.js'

export function EventDetail(props: {
  readonly event: TimelineEvent
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
}) {
  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  // What a node id means to a reader: who spoke, and the start of what they said.
  const nodeLabel = (nodeId: string): string | undefined => {
    const node = nodeById().get(nodeId)
    return node === undefined ? undefined : `${node.role} · ${partPreview(node.parts)}`
  }

  const facts = createMemo(() => eventFacts(props.event.type, props.event.payload, nodeLabel))
  // A `message.appended` payload is the message itself, so its body belongs here.
  const message = createMemo(() =>
    props.event.type === 'message.appended' && props.event.nodeId !== undefined
      ? nodeById().get(props.event.nodeId)
      : undefined,
  )

  const runById = createMemo(
    () => new Map(props.timeline.runs.map((run) => [String(run.runId), run] as const)),
  )

  const scope = createMemo(() => {
    const parts = [eventOwner(props.event, runById()), clockTime(props.event.ts)]
    if (props.event.durationMs !== undefined) parts.push(`took ${formatMs(props.event.durationMs)}`)
    return parts.join(' · ')
  })

  return (
    <section class="rail-section">
      <h2 class="micro-label">this event</h2>
      <p class="detail-type mono">{props.event.type}</p>
      <p class="rail-hint mono">{scope()}</p>

      <Show when={facts().length > 0}>
        <ul class="facts">
          <For each={facts()}>
            {(fact) => (
              <li class="fact">
                <span class="fact-label micro-label">{fact.label}</span>
                <span class="fact-value">{fact.value}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Show when={message()} keyed>
        {(node) => <ContentParts parts={node.parts} />}
      </Show>

      <JsonView value={props.event.payload} />
    </section>
  )
}
