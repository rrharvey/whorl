/**
 * The conversation as it was recorded: one row per event, in the order they
 * happened. Where the tree splits, the stream stops and offers each way
 * forward with enough detail to choose between them.
 *
 * Event text comes from the log — it reaches the DOM as text nodes only,
 * never through `innerHTML`.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '@rharvey/whorl-devtools'
import { createMemo, createSignal, For, Match, Show, Switch, type JSX } from 'solid-js'
import { Badge } from '../components/Badge.jsx'
import { partPreview } from '../components/ContentParts.jsx'
import { Notice } from '../components/Notice.jsx'
import { describeEvent, formatGap } from '../event-detail.js'
import { markSpine, type SpineMark } from '../spine.js'
import { formatMs } from '../format.js'
import { buildStream, type BranchOption, type StreamNode } from '../stream.js'

/** Enough to tell one event from another: its stream and its place in it. */
export interface EventRef {
  readonly seq: number
  readonly runId?: string | undefined
}

export function sameEvent(a: EventRef | undefined, b: EventRef | undefined): boolean {
  return a !== undefined && b !== undefined && a.seq === b.seq && a.runId === b.runId
}

export function EventStream(props: {
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly selected: EventRef | undefined
  readonly onSelect: (event: TimelineEvent) => void
  readonly children?: JSX.Element
}) {
  const [choices, setChoices] = createSignal<ReadonlyMap<string, string>>(new Map())

  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  const runById = createMemo(
    () => new Map(props.timeline.runs.map((run) => [String(run.runId), run] as const)),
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

  // The line down the left, worked out once for the whole list: a fork chooser
  // is not an event, so it breaks the run it sits between.
  const marks = createMemo(() =>
    markSpine(
      view().items.map((item) =>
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

  const choose = (atNodeId: string, nodeId: string): void => {
    setChoices((current) => new Map(current).set(atNodeId, nodeId))
  }

  /** What a message event says, beyond its type: who spoke and what they said. */
  const messageLine = (event: TimelineEvent): string => {
    const node = event.nodeId === undefined ? undefined : nodeById().get(event.nodeId)
    if (node === undefined) return describeEvent(event.type, event.payload)
    return `${node.role} · ${partPreview(node.parts)}`
  }

  return (
    <div class="stream">
      {/* Stays at the top of the column while the rows scroll under it. */}
      <header class="stream-head ev-cols micro-label">
        <span class="ev-label">owner</span>
        <span />
        <span>event</span>
        <span>what</span>
        <span class="ev-dur">took</span>
      </header>
      <Show
        when={props.timeline.events.length > 0}
        fallback={<Notice>Nothing has been recorded in this conversation yet.</Notice>}
      >
        <For each={view().items}>
          {(item, index) => (
            <Switch>
              <Match when={item.kind === 'event' ? item.event : undefined} keyed>
                {(event) => (
                  <button
                    type="button"
                    class="ev"
                    classList={{
                      selected: sameEvent(props.selected, event),
                      'ev-conv': event.runId === undefined && event.causedByRunId === undefined,
                    }}
                    onClick={() => props.onSelect(event)}
                  >
                    <span class="ev-label mono">
                      {mark(index()).runLabel ?? mark(index()).stepLabel ?? ''}
                    </span>
                    <span class="ev-spine" data-shape={mark(index()).shape} />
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
                          classList={{ chosen: option.chosen }}
                          onClick={() => choose(fork.atNodeId, option.nodeId)}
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
                            {optionStats(option, forkTs(fork.atNodeId, nodeById()))}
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
      {props.children}
    </div>
  )
}

function forkTs(
  nodeId: string,
  nodes: ReadonlyMap<string, { readonly ts?: number }>,
): number | undefined {
  return nodes.get(nodeId)?.ts
}

/** The line under each way forward: how big it is, and anything that went wrong. */
function optionStats(option: BranchOption, forkedAt: number | undefined): string {
  const parts = [
    `${option.messages} ${option.messages === 1 ? 'message' : 'messages'}`,
    `${option.runs} ${option.runs === 1 ? 'run' : 'runs'}`,
  ]
  if (option.troubled > 0) parts.push(`${option.troubled} did not finish`)
  if (option.interrupted) parts.push('a message was cut off')
  if (forkedAt !== undefined && option.startedAt !== undefined && option.startedAt > forkedAt) {
    parts.push(formatGap(option.startedAt - forkedAt))
  }
  return parts.join(' · ')
}
