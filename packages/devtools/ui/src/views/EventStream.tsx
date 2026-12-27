/**
 * The conversation as it was recorded: one row per event, in the order they
 * happened. Where the tree splits, the stream stops and offers each way
 * forward with enough detail to choose between them.
 *
 * Event text comes from the log — it reaches the DOM as text nodes only,
 * never through `innerHTML`.
 */

import type { HostRecord } from '../../../dist/index.js'
import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '../../../dist/advanced.js'
import { IconChevronRight, IconPlayerPlay } from '@tabler/icons-solidjs'
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import { optionStats } from '../branch.js'
import { Badge } from '../components/Badge.jsx'
import { nodePreview } from '../components/ContentParts.jsx'
import { Notice } from '../components/Notice.jsx'
import { describeEvent, formatGap } from '../event-detail.js'
import { markSpine, type SpineMark } from '../spine.js'
import { formatCost, formatMs } from '../format.js'
import type { StreamNode, StreamView } from '../stream.js'
import { tookMs } from '../host-rows.js'

/**
 * How long a gap has to be before the stream says so. Under a second reads as
 * one thing following another; past it, the reader was waiting.
 */
const QUIET_MS = 1000

/** Enough to tell one event from another: its stream and its place in it. */
export interface EventRef {
  readonly seq: number
  readonly runId?: string | undefined
}

export function sameEvent(a: EventRef | undefined, b: EventRef | undefined): boolean {
  return a !== undefined && b !== undefined && a.seq === b.seq && a.runId === b.runId
}

/** What each lane of one row draws: its own piece, the runs around it carried through. */
function lanes(one: SpineMark): SpineMark['shape'][] {
  return Array.from({ length: (one.lane ?? 0) + 1 }, (_, lane) =>
    lane === (one.lane ?? 0) ? one.shape : one.through?.includes(lane) ? 'mid' : 'none',
  )
}

/**
 * The lanes of an outside call's row, drawn under the event it sits beneath.
 * The record is part of that event's run, so the run's line carries straight
 * through it. Where the event ended the run, there is no line left to carry.
 */
function carried(under: SpineMark): SpineMark['shape'][] {
  return lanes(under).map((shape) =>
    shape === 'open' || shape === 'mid' || shape === 'tick' ? 'mid' : 'none',
  )
}

/** One line for an outside call's row: its label, then how it came out and what it cost. */
function recordLine(record: HostRecord): string {
  const parts = [record.label]
  if (record.outcome === 'failed' || record.outcome === 'running') parts.push(record.outcome)
  if (record.costUsd !== undefined) {
    parts.push(formatCost({ currency: 'USD', amount: record.costUsd }))
  }
  return parts.join(' · ')
}

export function EventStream(props: {
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly view: StreamView<TimelineEvent>
  readonly selected: EventRef | undefined
  /** The way forward the cursor stands on, when it is inside a split. */
  readonly option: { readonly atNodeId: string; readonly nodeId: string } | undefined
  /**
   * Whether a lens is looking for this row. A dimmed row keeps its place and
   * still takes a click — only the arrow keys pass over it.
   */
  readonly lit: (event: TimelineEvent) => boolean
  /**
   * `toggle` is what a click means — clicking the selected row again closes
   * it. A key that means "open this" never closes it, so it sends `select`.
   */
  readonly onSelect: (event: TimelineEvent, how: 'toggle' | 'select') => void
  readonly onChoose: (atNodeId: string, nodeId: string) => void
  /**
   * The outside calls to draw under each row, keyed by the row's index in
   * `view.items`. A record is not an event: it never takes the cursor, and
   * only a click selects it.
   */
  readonly hostRecords: ReadonlyMap<number, readonly HostRecord[]>
  readonly selectedRecord: string | undefined
  readonly onSelectRecord: (record: HostRecord) => void
}) {
  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  const runById = createMemo(
    () => new Map(props.timeline.runs.map((run) => [String(run.runId), run] as const)),
  )
  const previewOf = (node: StreamNode): string => {
    const found = nodeById().get(node.nodeId)
    return found === undefined ? '' : nodePreview(found)
  }

  // The line down the left, worked out once for the whole list: a fork chooser
  // is not an event, so it breaks the run it sits between.
  const marks = createMemo(() =>
    markSpine(
      props.view.items.map((item) =>
        item.kind === 'event'
          ? {
              type: item.event.type,
              runId: item.event.runId ?? item.event.causedByRunId,
              stepIndex: item.event.stepIndex,
            }
          : undefined,
      ),
      runById(),
    ),
  )

  const mark = (index: number): SpineMark => marks()[index] ?? { shape: 'none' }

  // How many lanes the line needs: one, and one more for each level a run sits
  // inside another. Every row gets the same width, so the columns stay in line.
  const laneCount = createMemo(() => 1 + Math.max(0, ...marks().map((one) => one.lane ?? 0)))

  // How long the stream went quiet before a row, where that is worth saying.
  // A row that already reports how long it took is left alone: a model
  // response's gap from its request is its duration, and the last column is
  // showing it, so a marker here would only say the same thing twice.
  const quietBefore = (index: number): number | undefined => {
    const item = props.view.items[index]
    if (item?.kind !== 'event' || item.event.durationMs !== undefined) return undefined
    const before = props.view.items[index - 1]
    if (before?.kind !== 'event') return undefined
    const quiet = item.event.ts - before.event.ts
    return quiet >= QUIET_MS ? quiet : undefined
  }

  // The arrow keys move the selection, so focus has to move with it: the
  // browser draws its ring around whatever holds focus, and a ring left behind
  // on the last row clicked would point at the wrong one. Focusing the row
  // also brings it on screen, so nothing else has to scroll it.
  const [list, setList] = createSignal<HTMLDivElement>()
  const atOption = (atNodeId: string, nodeId: string): boolean =>
    props.option?.atNodeId === atNodeId && props.option.nodeId === nodeId
  createEffect(() => {
    if (
      props.selected === undefined &&
      props.option === undefined &&
      props.selectedRecord === undefined
    ) {
      // Nothing is selected, so nothing should be ringed either.
      const held = document.activeElement
      if (held instanceof HTMLElement && held.closest('.stream') !== null) held.blur()
      return
    }
    const row = list()?.querySelector('.ev.selected, .fork-option.at-cursor')
    if (!(row instanceof HTMLElement)) return
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
  })

  /** What a message event says, beyond its type: who spoke and what they said. */
  const messageLine = (event: TimelineEvent): string => {
    const node = event.nodeId === undefined ? undefined : nodeById().get(event.nodeId)
    if (node === undefined) return describeEvent(event.type, event.payload)
    return `${node.role} · ${nodePreview(node)}`
  }

  return (
    <div class="stream" ref={setList} style={{ '--ev-spine': `${laneCount() * 12}px` }}>
      {/* Stays at the top of the column while the rows scroll under it. */}
      <header class="stream-head ev-cols micro-label">
        {/* The marks below name themselves; a heading over them would only
            repeat what each one already says. The cell stays so the columns
            still line up. */}
        <span class="ev-label" />
        <span />
        <span>event</span>
        <span>information</span>
        <span class="ev-dur">took</span>
      </header>
      <Show
        when={props.timeline.events.length > 0}
        fallback={<Notice>Nothing has been recorded in this conversation yet.</Notice>}
      >
        <For each={props.view.items}>
          {(item, index) => (
            <Switch>
              <Match when={item.kind === 'event' ? item.event : undefined} keyed>
                {(event) => (
                  <>
                    <Show when={quietBefore(index())} keyed>
                      {(quiet) => <p class="ev-quiet">{formatGap(quiet)}</p>}
                    </Show>
                    <button
                      type="button"
                      class="ev"
                      classList={{
                        selected: sameEvent(props.selected, event),
                        'ev-conv': event.runId === undefined && event.causedByRunId === undefined,
                        'ev-dimmed': !props.lit(event),
                      }}
                      /* One stop for the whole list: Tab reaches the row in hand,
                         and the arrow keys take it from there. */
                      tabindex={rowTab(
                        sameEvent(props.selected, event),
                        props.selected !== undefined || props.option !== undefined,
                        index(),
                      )}
                      onClick={() => props.onSelect(event, 'toggle')}
                      onKeyDown={(keyboard) => {
                        if (keyboard.key !== 'Enter' && keyboard.key !== ' ') return
                        // Stops the button turning the key into a click as well.
                        keyboard.preventDefault()
                        props.onSelect(event, 'select')
                      }}
                    >
                      <span class="ev-label mono">
                        {/* A run opens with a play mark and its number; each step
                            of it opens with a chevron, smaller, since a step is
                            the lesser of the two. Rows that begin nothing stay
                            empty, so the marks are the only thing the eye
                            catches running down the column. */}
                        <Show when={mark(index()).opens} keyed>
                          {(opens) => (
                            <span class="ev-opens" data-kind={opens.kind} title={opens.words}>
                              <Show
                                when={opens.kind === 'run'}
                                fallback={<IconChevronRight size={16} strokeWidth={2} />}
                              >
                                <IconPlayerPlay size={18} strokeWidth={1.7} />
                              </Show>
                              {opens.mark}
                            </span>
                          )}
                        </Show>
                      </span>
                      <span class="ev-spine">
                        <For each={lanes(mark(index()))}>
                          {(shape) => <span class="ev-lane" data-shape={shape} />}
                        </For>
                      </span>
                      <span class="ev-type mono">{event.type}</span>
                      <span class="ev-detail">
                        {event.type === 'message.appended'
                          ? messageLine(event)
                          : describeEvent(event.type, event.payload)}
                      </span>
                      <span class="ev-dur mono">
                        {event.durationMs === undefined ? '' : formatMs(event.durationMs)}
                      </span>
                    </button>
                    <For each={props.hostRecords.get(index())}>
                      {(record) => (
                        <button
                          type="button"
                          class="ev ev-host"
                          classList={{ selected: props.selectedRecord === record.id }}
                          // Only a click reaches a record. The arrow keys walk
                          // the events, and Tab stops on the row in hand.
                          tabindex={-1}
                          title="An outside call. Your code recorded it, and Whorl did not make it."
                          onClick={() => props.onSelectRecord(record)}
                        >
                          <span class="ev-label" />
                          <span class="ev-spine">
                            <For each={carried(mark(index()))}>
                              {(shape) => <span class="ev-lane" data-shape={shape} />}
                            </For>
                          </span>
                          <span class="ev-type mono">{record.kind}</span>
                          <span class="ev-detail">{recordLine(record)}</span>
                          <span class="ev-dur mono">
                            {tookMs(record) === undefined ? '' : formatMs(tookMs(record))}
                          </span>
                        </button>
                      )}
                    </For>
                  </>
                )}
              </Match>
              <Match when={item.kind === 'fork' ? item : undefined} keyed>
                {(fork) => (
                  <div class="fork">
                    <p class="fork-head micro-label">
                      the conversation splits here — {fork.options.length} ways on
                    </p>
                    <For each={fork.options}>
                      {(option) => (
                        <button
                          type="button"
                          class="fork-option"
                          classList={{
                            chosen: option.chosen,
                            'at-cursor': atOption(fork.atNodeId, option.nodeId),
                          }}
                          tabindex={atOption(fork.atNodeId, option.nodeId) ? 0 : -1}
                          onClick={() => props.onChoose(fork.atNodeId, option.nodeId)}
                        >
                          <span class="opt-mark">{option.chosen ? '●' : '○'}</span>
                          <span class="opt-reason mono">{option.reason ?? 'original'}</span>
                          <Show when={option.live}>
                            <Badge kind="head">live</Badge>
                          </Show>
                          <span class="opt-preview">
                            {previewOf({ nodeId: option.showsNodeId, role: '' })}
                          </span>
                          <span class="opt-stats dim mono">
                            {optionStats(option, nodeById().get(fork.atNodeId)?.ts)}
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                )}
              </Match>
            </Switch>
          )}
        </For>
      </Show>
    </div>
  )
}

/**
 * The row the cursor stands on is the list's only tab stop, so Tab reaches the
 * row in hand and the arrow keys take it from there. The first row stands in
 * while the cursor is nowhere.
 */
function rowTab(atCursor: boolean, cursorSomewhere: boolean, index: number): number {
  if (atCursor) return 0
  return !cursorSomewhere && index === 0 ? 0 : -1
}
