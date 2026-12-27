/**
 * The side panel for one event: what happened in a sentence, where it belongs,
 * and the record itself, exactly as the log holds it. The hover on a field's
 * name says what the field means.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '../../../dist/advanced.js'
import { createMemo, For, Show } from 'solid-js'
import { textsOf, type Thing } from '../chat.js'
import { ContentParts } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { clockTime, eventOwner, eventSentence, fieldHint } from '../event-detail.js'
import { formatExactMs, formatTook } from '../format.js'
import { runOf } from '../stream-layout.js'
import { messageLine } from './EventStream.jsx'
import { Fold } from './pieces.jsx'

export function EventDetail(props: {
  readonly event: TimelineEvent
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  /** Start a reply that forks from this event's message. */
  readonly onReplyHere: (nodeId: string) => void
  /** Open the inspector on the thing this event belongs to. */
  readonly onInspect: (thing: Thing) => void
}) {
  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  const runById = createMemo(
    () => new Map(props.timeline.runs.map((run) => [String(run.runId), run] as const)),
  )
  /** The message a `message.appended` created. A `branch.created` names a node too, but it is not its own. */
  const message = createMemo(() =>
    props.event.type === 'message.appended' && props.event.nodeId !== undefined
      ? nodeById().get(props.event.nodeId)
      : undefined,
  )
  const nodeLabel = (nodeId: string): string | undefined => {
    const node = nodeById().get(nodeId)
    return node === undefined ? undefined : messageLine(node)
  }
  const envelope = createMemo(() => ({ id: props.event.id, ...props.event.envelope }))

  return (
    <section class="rail-section event-panel">
      <h2 class="event-name mono">{props.event.type}</h2>
      <Show when={eventSentence(props.event.type, props.event.payload)} keyed>
        {(sentence) => <p class="event-says">{sentence}</p>}
      </Show>
      <p class="event-where">
        {eventOwner(props.event, runById())} · {clockTime(props.event.ts)} UTC
        <Show when={props.event.durationMs !== undefined}>
          <span title={formatExactMs(props.event.durationMs)}>
            {' '}
            · took {formatTook(props.event.durationMs ?? 0)}
          </span>
        </Show>
      </p>

      <div class="event-links">
        <Show when={props.event.toolCallId} keyed>
          {(toolCallId) => (
            <button
              type="button"
              class="link-button"
              onClick={() => props.onInspect({ kind: 'tool', toolCallId })}
            >
              open the tool call
            </button>
          )}
        </Show>
        <Show when={runOf(props.event)} keyed>
          {(runId) => (
            <>
              <Show when={props.event.runId !== undefined && props.event.stepIndex !== undefined}>
                <button
                  type="button"
                  class="link-button"
                  onClick={() =>
                    props.onInspect({ kind: 'call', runId, stepIndex: props.event.stepIndex ?? 0 })
                  }
                >
                  open the model call
                </button>
              </Show>
              <button
                type="button"
                class="link-button"
                onClick={() => props.onInspect({ kind: 'run', runId })}
              >
                open run {runById().get(runId)?.sequence ?? runId}
              </button>
            </>
          )}
        </Show>
        <Show when={message()} keyed>
          {(node) => (
            <button
              type="button"
              class="link-button"
              title="Write a reply that starts a new line of the conversation from this message."
              onClick={() => props.onReplyHere(node.nodeId)}
            >
              reply here
            </button>
          )}
        </Show>
      </div>

      <Show when={message()} keyed>
        {(node) => (
          // Plain text reads as text. A file or a part kept elsewhere needs its own drawing.
          <Show when={textsOf(node)} keyed fallback={<ContentParts parts={node.parts} />}>
            {(texts) => <For each={texts}>{(words) => <p class="event-text">{words}</p>}</For>}
          </Show>
        )}
      </Show>
      <JsonView
        value={props.event.payload}
        label="what was recorded"
        hint={(path, value) => fieldHint(props.event.type, path, value, nodeLabel)}
      />
      <Fold title="id, trace and who caused it: the fields every event has">
        <JsonView value={envelope()} label="envelope" />
      </Fold>
    </section>
  )
}
