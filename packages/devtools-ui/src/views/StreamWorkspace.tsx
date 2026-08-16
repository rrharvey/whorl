/**
 * The conversation screen: the recorded event stream on the left, and on the
 * right everything the selected event holds.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '@rharvey/whorl-devtools'
import { createSignal, Show, type JSX } from 'solid-js'
import { EventDetail } from './EventDetail.jsx'
import { EventStream } from './EventStream.jsx'

export function StreamWorkspace(props: {
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly children?: JSX.Element
}) {
  const [selected, setSelected] = createSignal<TimelineEvent | undefined>()

  return (
    <div class="convo-workspace">
      <div class="canvas">
        <EventStream
          tree={props.tree}
          timeline={props.timeline}
          selected={selected()}
          onSelect={(event) =>
            setSelected((current) =>
              current !== undefined && current.seq === event.seq && current.runId === event.runId
                ? undefined
                : event,
            )
          }
        />
      </div>

      <aside class="rail">
        <Show
          when={selected()}
          keyed
          fallback={
            <section class="rail-section">
              <h2 class="micro-label">nothing selected</h2>
              <p class="rail-hint">Pick an event on the left to read what it recorded.</p>
            </section>
          }
        >
          {(event) => <EventDetail event={event} tree={props.tree} timeline={props.timeline} />}
        </Show>
        {props.children}
      </aside>
    </div>
  )
}
