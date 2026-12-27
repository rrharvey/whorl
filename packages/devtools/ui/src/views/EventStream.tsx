/**
 * The conversation as it was recorded: one row per event, in the order they
 * happened, under a heading for each run and each step. Where the tree splits,
 * the stream stops and offers each way forward with enough detail to choose
 * between them.
 *
 * Event text comes from the log. It reaches the DOM as text nodes only, never
 * through `innerHTML`.
 */

import type { HostRecord, TimelineRun } from '../../../dist/index.js'
import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '../../../dist/advanced.js'
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import { optionStats } from '../branch.js'
import { Badge } from '../components/Badge.jsx'
import { nodePreview } from '../components/ContentParts.jsx'
import { Notice } from '../components/Notice.jsx'
import { describeEvent } from '../event-detail.js'
import { formatExactMs, formatInt, formatMoney, formatTook } from '../format.js'
import { tookMs } from '../host-rows.js'
import { type RowLayout, runOf, type Wait } from '../stream-layout.js'
import type { StreamNode, StreamView } from '../stream.js'

/** Enough to tell one event from another: its stream and its place in it. */
export interface EventRef {
  readonly seq: number
  readonly runId?: string | undefined
}

export function sameEvent(a: EventRef | undefined, b: EventRef | undefined): boolean {
  return a !== undefined && b !== undefined && a.seq === b.seq && a.runId === b.runId
}

/** One line for an outside call's row: its label, then how it came out and what it cost. */
function recordLine(record: HostRecord): string {
  const parts = [record.label]
  if (record.outcome === 'failed' || record.outcome === 'running') parts.push(record.outcome)
  if (record.costUsd !== undefined) {
    parts.push(formatMoney(record.costUsd, 'USD'))
  }
  return parts.join(' · ')
}

/** Which color a row's square takes, from the first word of its type. */
function kindOf(type: string): string {
  const family = type.slice(0, type.indexOf('.'))
  if (family === 'context') return 'model'
  if (family === 'message' || family === 'model' || family === 'tool' || family === 'step') {
    return family
  }
  return 'run'
}

/** Rows that mark where work begins and ends, or restate what the row beside them says. */
function isQuiet(type: string): boolean {
  return (
    type === 'step.started' ||
    type === 'step.completed' ||
    type === 'context.assembled' ||
    type === 'run.status.changed'
  )
}

/** A message in one line: who it is from, then its words or the tools it asks for. */
export function messageLine(node: ConversationTreeView['nodes'][number]): string {
  const from = node.role === 'assistant' ? 'model' : node.role
  const calls = node.toolCalls ?? []
  if (node.parts.length === 0 && calls.length > 0) {
    return `${from}: asked for ${calls.map((call) => call.name).join(', ')}`
  }
  return `${from}: ${nodePreview(node)}`
}

/** The line where nothing was recorded for a while. */
function waitWords(wait: Wait): string {
  const took = formatTook(wait.ms)
  if (wait.kind === 'approval') return `${took} until someone answered`
  if (wait.kind === 'answer') return `${took} until the answer came`
  return wait.kind === 'run' ? `${took} with nothing recorded` : `${took} later`
}

export function EventStream(props: {
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly view: StreamView<TimelineEvent>
  /** The headings and times around each row, and which rows show, one entry per item. */
  readonly layout: readonly RowLayout[]
  /** The runs whose rows are folded away under their heading. */
  readonly shutRuns: ReadonlySet<string>
  readonly onToggleRun: (runId: string) => void
  readonly selected: EventRef | undefined
  /** The way forward the cursor stands on, when it is inside a split. */
  readonly option: { readonly atNodeId: string; readonly nodeId: string } | undefined
  /**
   * `toggle` is what a click means: clicking the selected row again closes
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

  // How many events of each run are on the path, whatever the filters hide, and
  // whether the run's own last event left it waiting.
  const eventsOf = createMemo(() => {
    const found = new Map<string, { events: number; waiting: boolean }>()
    for (const item of props.view.items) {
      if (item.kind !== 'event') continue
      const runId = runOf(item.event)
      if (runId === undefined) continue
      const was = found.get(runId) ?? { events: 0, waiting: false }
      found.set(runId, {
        events: was.events + 1,
        waiting: item.event.runId === undefined ? was.waiting : item.event.type === 'run.paused',
      })
    }
    return found
  })
  const tools = createMemo(() => toolNames(props.timeline.events))

  // The first row on show, which Tab reaches while the cursor is nowhere.
  const firstShown = createMemo(() =>
    props.view.items.findIndex(
      (item, index) => item.kind === 'event' && props.layout[index]?.shown === true,
    ),
  )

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
      // Nothing is selected, so no row should be ringed either.
      const held = document.activeElement
      if (held instanceof HTMLElement && held.closest('.ev, .fork-option') !== null) held.blur()
      return
    }
    const row = list()?.querySelector('.ev.selected, .fork-option.at-cursor')
    if (!(row instanceof HTMLElement)) return
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
  })

  const words = (event: TimelineEvent): string => {
    const node =
      event.type === 'message.appended' && event.nodeId !== undefined
        ? nodeById().get(event.nodeId)
        : undefined
    if (node !== undefined) return messageLine(node)
    return describeEvent(event.type, event.payload, {
      tool: event.toolCallId === undefined ? undefined : tools().get(event.toolCallId),
      nodeLabel: (nodeId) => {
        const named = nodeById().get(nodeId)
        return named === undefined ? undefined : `“${messageLine(named)}”`
      },
    })
  }

  return (
    <div class="stream" ref={setList}>
      {/* Stays at the top of the column while the rows scroll under it. */}
      <header class="stream-head ev-cols">
        <span class="ev-ms" title="Milliseconds since the run's first event.">
          ms
        </span>
        <span />
        <span>event</span>
        <span />
        <span class="ev-dur" title="How long the work this event ends took.">
          took
        </span>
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
                    <Show when={props.layout[index()]?.wait} keyed>
                      {(wait) => (
                        <p
                          class="ev-quiet"
                          classList={{ 'ev-quiet-run': wait.kind !== 'between' }}
                          title={formatExactMs(wait.ms)}
                        >
                          {waitWords(wait)}
                        </p>
                      )}
                    </Show>
                    <Show when={props.layout[index()]?.run} keyed>
                      {(head) => (
                        <RunHead
                          runId={head.runId}
                          again={head.again}
                          run={runById().get(head.runId)}
                          runs={runById()}
                          events={eventsOf().get(head.runId)?.events ?? 0}
                          waiting={eventsOf().get(head.runId)?.waiting ?? false}
                          shut={props.shutRuns.has(head.runId)}
                          onToggle={() => props.onToggleRun(head.runId)}
                        />
                      )}
                    </Show>
                    <Show when={props.layout[index()]?.shown}>
                      <Show when={props.layout[index()]?.step !== undefined}>
                        <p class="ev-step mono">step {props.layout[index()]?.step}</p>
                      </Show>
                      <button
                        type="button"
                        class="ev ev-cols"
                        classList={{
                          selected: sameEvent(props.selected, event),
                          'ev-minor': isQuiet(event.type),
                        }}
                        /* One stop for the whole list: Tab reaches the row in hand,
                         and the arrow keys take it from there. */
                        tabindex={rowTab(
                          sameEvent(props.selected, event),
                          props.selected !== undefined || props.option !== undefined,
                          index() === firstShown(),
                        )}
                        onClick={() => props.onSelect(event, 'toggle')}
                        onKeyDown={(keyboard) => {
                          if (keyboard.key !== 'Enter' && keyboard.key !== ' ') return
                          // Stops the button turning the key into a click as well.
                          keyboard.preventDefault()
                          props.onSelect(event, 'select')
                        }}
                      >
                        <span class="ev-ms mono">{sinceRun(props.layout[index()])}</span>
                        <span class="kind-mark" data-kind={kindOf(event.type)} />
                        <span class="ev-type mono">{event.type}</span>
                        <span class="ev-detail">{words(event)}</span>
                        <span
                          class="ev-dur mono"
                          title={
                            event.durationMs === undefined
                              ? undefined
                              : formatExactMs(event.durationMs)
                          }
                        >
                          {event.durationMs === undefined ? '' : formatTook(event.durationMs)}
                        </span>
                      </button>
                      <For each={props.hostRecords.get(index())}>
                        {(record) => (
                          <button
                            type="button"
                            class="ev ev-cols ev-host"
                            classList={{ selected: props.selectedRecord === record.id }}
                            // Only a click reaches a record. The arrow keys walk
                            // the events, and Tab stops on the row in hand.
                            tabindex={-1}
                            title="An outside call. Your code recorded it, and Whorl did not make it."
                            onClick={() => props.onSelectRecord(record)}
                          >
                            <span class="ev-ms" />
                            <span class="kind-mark" data-kind="record" />
                            <span class="ev-type">outside call</span>
                            <span class="ev-detail">{recordLine(record)}</span>
                            <span class="ev-dur mono">{recordTook(record)}</span>
                          </button>
                        )}
                      </For>
                    </Show>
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

/** The heading over a run's rows. It folds them away and brings them back. */
function RunHead(props: {
  readonly runId: string
  /** The run's rows carry on here after another run's. */
  readonly again: boolean
  readonly run: TimelineRun | undefined
  readonly runs: ReadonlyMap<string, TimelineRun>
  /** How many events the run has on this path. */
  readonly events: number
  readonly waiting: boolean
  readonly shut: boolean
  readonly onToggle: () => void
}) {
  const about = (): string => {
    if (props.again) return 'carries on'
    const run = props.run
    const parent = run?.parentRunId
    return [
      parent === undefined
        ? undefined
        : `inside run ${props.runs.get(String(parent))?.sequence ?? parent}`,
      props.waiting ? 'waiting' : run?.outcome,
      `${formatInt(props.events)} ${props.events === 1 ? 'event' : 'events'}`,
    ]
      .filter((part) => part !== undefined)
      .join(' · ')
  }
  const took = (): number | undefined => {
    const run = props.run
    return props.again || run?.startedAt === undefined || run.endedAt === undefined
      ? undefined
      : run.endedAt - run.startedAt
  }
  return (
    <button
      type="button"
      class="ev-run"
      aria-expanded={!props.shut}
      title={props.runId}
      onClick={() => props.onToggle()}
    >
      <span class="ev-run-mark">{props.shut ? '▸' : '▾'}</span>
      <span class="ev-run-name">run {props.run?.sequence ?? props.runId}</span>
      <span class="ev-run-about">{about()}</span>
      <span class="ev-dur mono">{took() === undefined ? '' : formatTook(took() ?? 0)}</span>
    </button>
  )
}

/** Which tool each call is for. The request names it, and most of a call's later events do not. */
export function toolNames(events: readonly TimelineEvent[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  for (const event of events) {
    if (event.toolCallId === undefined || event.name === undefined) continue
    names.set(event.toolCallId, event.name)
  }
  return names
}

function sinceRun(layout: RowLayout | undefined): string {
  return layout?.sinceRun === undefined ? '' : formatInt(layout.sinceRun)
}

function recordTook(record: HostRecord): string {
  const took = tookMs(record)
  return took === undefined ? '' : formatTook(took)
}

/**
 * The row the cursor stands on is the list's only tab stop, so Tab reaches the
 * row in hand and the arrow keys take it from there. The first row on show stands in
 * while the cursor is nowhere.
 */
function rowTab(atCursor: boolean, cursorSomewhere: boolean, isFirst: boolean): number {
  if (atCursor) return 0
  return !cursorSomewhere && isFirst ? 0 : -1
}
