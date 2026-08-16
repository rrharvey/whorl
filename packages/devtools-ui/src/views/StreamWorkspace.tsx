/**
 * The conversation screen: the recorded event stream on the left, and on the
 * right the world as it stood at the selected event.
 *
 * The stream is built here rather than inside the list, because both columns
 * read it — the list draws it, and the rail folds the part of it that ends at
 * the selection.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '@rharvey/whorl-devtools'
import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js'
import { partPreview } from '../components/ContentParts.jsx'
import type { RailView } from '../rail-views.js'
import { buildStream, type StreamNode } from '../stream.js'
import { EventDetail } from './EventDetail.jsx'
import { EventStream } from './EventStream.jsx'

export function StreamWorkspace(props: {
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
}) {
  const [choices, setChoices] = createSignal<ReadonlyMap<string, string>>(new Map())
  const [selected, setSelected] = createSignal<number | undefined>()
  // Held here rather than in the rail: the rail is rebuilt whenever the
  // selection moves, and a pin that forgot itself on every arrow key would
  // not be a pin.
  const [pinned, setPinned] = createSignal<RailView | undefined>()

  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  const reasons = createMemo(() => {
    const byNode = new Map<string, string[]>()
    for (const branch of props.tree.branches) {
      const listed = byNode.get(branch.fromNodeId)
      if (listed === undefined) byNode.set(branch.fromNodeId, [branch.reason])
      else listed.push(branch.reason)
    }
    return byNode
  })
  const previewOf = (node: StreamNode): string => {
    const found = nodeById().get(node.nodeId)
    return found === undefined ? '' : partPreview(found.parts)
  }

  const view = createMemo(() =>
    buildStream({
      nodes: props.tree.nodes,
      runs: props.timeline.runs,
      events: props.timeline.events,
      ...(props.tree.head === undefined ? {} : { head: props.tree.head }),
      choices: choices(),
      reasons: reasons(),
      previewOf,
    }),
  )

  /** The events of the path on screen, in order — what every fold runs over. */
  const pathEvents = createMemo(() =>
    view().items.flatMap((item) => (item.kind === 'event' ? [item.event] : [])),
  )

  const selectedEvent = createMemo(() => {
    const index = selected()
    return index === undefined ? undefined : pathEvents()[index]
  })

  const step = (by: number): void => {
    const events = pathEvents()
    if (events.length === 0) return
    const current = selected()
    const next = current === undefined ? (by > 0 ? 0 : events.length - 1) : current + by
    setSelected(Math.min(Math.max(next, 0), events.length - 1))
  }

  // Arrow keys walk the stream, so a reader can hold one fold open and scrub.
  const onKey = (keyboard: KeyboardEvent): void => {
    const target = keyboard.target
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
    if (keyboard.key === 'ArrowDown') step(1)
    else if (keyboard.key === 'ArrowUp') step(-1)
    else if (keyboard.key === 'Escape') setSelected(undefined)
    else return
    keyboard.preventDefault()
  }
  createEffect(() => {
    globalThis.addEventListener('keydown', onKey)
    onCleanup(() => globalThis.removeEventListener('keydown', onKey))
  })

  const select = (event: TimelineEvent, how: 'toggle' | 'select'): void => {
    const index = pathEvents().indexOf(event)
    setSelected((current) => (how === 'toggle' && current === index ? undefined : index))
  }

  // Choosing a different way forward rebuilds the path, so the old position
  // means nothing any more.
  const choose = (atNodeId: string, nodeId: string): void => {
    setChoices((current) => new Map(current).set(atNodeId, nodeId))
    setSelected(undefined)
  }

  return (
    <div class="convo-workspace">
      <div class="canvas">
        <EventStream
          tree={props.tree}
          timeline={props.timeline}
          view={view()}
          selected={selectedEvent()}
          onSelect={select}
          onChoose={choose}
        />
      </div>

      <aside class="rail">
        <Show
          when={selectedEvent()}
          keyed
          fallback={
            <section class="rail-section">
              <h2 class="micro-label">nothing selected</h2>
              <p class="rail-hint">
                Pick an event on the left, or press ↓, to see how things stood there.
              </p>
            </section>
          }
        >
          {(event) => (
            <EventDetail
              event={event}
              pinned={pinned()}
              onPin={(name) => setPinned(name)}
              onAuto={() => setPinned(undefined)}
              index={selected() ?? 0}
              events={pathEvents()}
              items={view().items}
              tree={props.tree}
              timeline={props.timeline}
            />
          )}
        </Show>
      </aside>
    </div>
  )
}
