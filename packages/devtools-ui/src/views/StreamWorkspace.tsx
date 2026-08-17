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
import { createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch } from 'solid-js'
import { Badge } from '../components/Badge.jsx'
import { partPreview } from '../components/ContentParts.jsx'
import { LensBar } from '../components/LensBar.jsx'
import { cursorStops, stepCursor, type Cursor } from '../cursor.js'
import { lensCounts, lensTest, type LensId } from '../lenses.js'
import type { RailView } from '../rail-views.js'
import { buildStream, type StreamNode } from '../stream.js'
import { BranchDetail } from './BranchDetail.jsx'
import { EventDetail } from './EventDetail.jsx'
import { EventStream } from './EventStream.jsx'

export function StreamWorkspace(props: {
  readonly conversationId: string
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
}) {
  const [choices, setChoices] = createSignal<ReadonlyMap<string, string>>(new Map())
  const [cursor, setCursor] = createSignal<Cursor | undefined>()
  // Both held here rather than in the rail: the rail is rebuilt whenever the
  // cursor moves, and a pin that forgot itself on every arrow key would not be
  // a pin. `showing` is the tab clicked by hand, which lasts only until the
  // cursor moves on; `pinned` outlasts it.
  const [pinned, setPinned] = createSignal<RailView | undefined>()
  const [showing, setShowing] = createSignal<RailView | undefined>()
  // Which lenses are lit, and whether they light one row per thing or the
  // whole family. Nothing lit means every row is.
  const [lenses, setLenses] = createSignal<ReadonlySet<LensId>>(new Set())
  const [wide, setWide] = createSignal(false)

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

  const lit = createMemo(() => lensTest(lenses(), wide()))
  const counts = createMemo(() =>
    lensCounts(
      pathEvents().map((event) => event.type),
      wide(),
    ),
  )

  const toggleLens = (id: LensId): void => {
    setLenses((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      // With no lens on there is nothing to widen, so the setting goes with
      // the last lens rather than waiting to surprise the next one.
      if (next.size === 0) setWide(false)
      return next
    })
  }

  /** Every place the cursor can stand: each event, and each way forward. */
  const stops = createMemo(() => cursorStops(view().items, lit()))

  const eventIndex = (): number => {
    const at = cursor()
    return at?.kind === 'event' ? at.eventIndex : 0
  }

  const selectedEvent = createMemo(() => {
    const at = cursor()
    return at?.kind === 'event' ? pathEvents()[at.eventIndex] : undefined
  })

  const optionAt = createMemo(() => {
    const at = cursor()
    return at?.kind === 'option' ? { atNodeId: at.atNodeId, nodeId: at.nodeId } : undefined
  })

  /** The way forward the cursor stands on, with the split it belongs to. */
  const selectedOption = createMemo(() => {
    const at = cursor()
    if (at?.kind !== 'option') return undefined
    for (const item of view().items) {
      if (item.kind !== 'fork' || item.atNodeId !== at.atNodeId) continue
      const option = item.options.find((each) => each.nodeId === at.nodeId)
      if (option !== undefined) return { atNodeId: at.atNodeId, option, options: item.options }
    }
    return undefined
  })

  // The cursor moving is what ends a tab picked by hand: the next event opens
  // on whatever it opens on.
  const moveTo = (next: Cursor | undefined): void => {
    setCursor(next)
    setShowing(undefined)
  }

  // Arrow keys walk the stream, so a reader can hold one fold open and scrub.
  const onKey = (keyboard: KeyboardEvent): void => {
    const target = keyboard.target
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
    if (keyboard.key === 'ArrowDown') moveTo(stepCursor(stops(), cursor(), 1))
    else if (keyboard.key === 'ArrowUp') moveTo(stepCursor(stops(), cursor(), -1))
    else if (keyboard.key === 'Escape') moveTo(undefined)
    else return
    keyboard.preventDefault()
  }
  createEffect(() => {
    globalThis.addEventListener('keydown', onKey)
    onCleanup(() => globalThis.removeEventListener('keydown', onKey))
  })

  const select = (event: TimelineEvent, how: 'toggle' | 'select'): void => {
    const clicked = pathEvents().indexOf(event)
    const at = cursor()
    const closing = how === 'toggle' && at?.kind === 'event' && at.eventIndex === clicked
    moveTo(closing ? undefined : { kind: 'event', eventIndex: clicked })
  }

  // Choosing a different way forward rebuilds the path, so any place further
  // down means nothing any more. The cursor stays on the choice itself, which
  // is now the way being followed, so the next arrow key carries on into it.
  const choose = (atNodeId: string, nodeId: string): void => {
    setChoices((current) => new Map(current).set(atNodeId, nodeId))
    moveTo({ kind: 'option', atNodeId, nodeId })
  }

  return (
    <>
      <header class="page-header">
        <div class="page-title">
          <h1 class="mono">{props.conversationId}</h1>
          <Show when={props.tree.deleted}>
            <Badge kind="error">deleted</Badge>
          </Show>
        </div>
        <LensBar
          on={lenses()}
          wide={wide()}
          counts={counts()}
          onToggle={toggleLens}
          onWide={setWide}
        />
      </header>

      <div class="convo-workspace">
        <div class="canvas">
          <EventStream
            tree={props.tree}
            timeline={props.timeline}
            view={view()}
            selected={selectedEvent()}
            option={optionAt()}
            lit={lit()}
            onSelect={select}
            onChoose={choose}
          />
        </div>

        <aside class="rail">
          <Switch
            fallback={
              <section class="rail-section">
                <h2 class="micro-label">nothing selected</h2>
                <p class="rail-hint">
                  Pick an event on the left, or press ↓, to see how things stood there.
                </p>
              </section>
            }
          >
            <Match when={selectedEvent()} keyed>
              {(event) => (
                <EventDetail
                  event={event}
                  pinned={pinned()}
                  showing={showing()}
                  onShow={(name) => setShowing(name)}
                  onPin={(name) => setPinned(name)}
                  onUnpin={() => setPinned(undefined)}
                  index={eventIndex()}
                  events={pathEvents()}
                  items={view().items}
                  tree={props.tree}
                  timeline={props.timeline}
                />
              )}
            </Match>
            <Match when={selectedOption()} keyed>
              {(at) => (
                <BranchDetail
                  atNodeId={at.atNodeId}
                  option={at.option}
                  options={at.options}
                  tree={props.tree}
                  onChoose={choose}
                />
              )}
            </Match>
          </Switch>
        </aside>
      </div>
    </>
  )
}
