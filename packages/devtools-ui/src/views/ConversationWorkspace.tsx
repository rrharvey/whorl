/**
 * The whole conversation on one canvas, drawn as a graph: one vertical line
 * per branch with a dot per message, elbows where a fork splits off, and
 * each run's recorded activity (steps, model calls, tool calls) laid inline
 * between the messages it produced. Clicking an event shows its payload in
 * the rail inspector; clicking a message highlights the chain it actually
 * had as context and dims the rest. Nothing here navigates away or hides
 * content behind a tab.
 */

import type {
  ConversationNodeView,
  ConversationTreeView,
  RunListing,
  TraceEntry,
} from '@rharvey/whorl-devtools'
import type { JSX } from 'solid-js'
import { createMemo, createResource, createSignal, For, Match, Show, Switch } from 'solid-js'
import type { Scope } from '../api.js'
import { fetchRunTrace } from '../api.js'
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { ContentParts, partPreview } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { errorMessage, Notice } from '../components/Notice.jsx'
import { assembleFlow, splitBranches, type FlowSegment } from '../flow.js'
import { formatMs, formatTimestamp } from '../format.js'
import { routeHref } from '../router.js'
import type { GraphRow } from '../tree.js'
import { ancestorPath, graphLayout, pathThrough } from '../tree.js'

/** Width of one graph column, and where a column's line sits inside it. */
const COL_W = 18
const lineX = (column: number): number => column * COL_W + 8
/** Vertical center of a message dot, from the top of its row. */
const DOT_Y = 15

type Selection =
  | { readonly kind: 'node'; readonly nodeId: string }
  | { readonly kind: 'entry'; readonly runId: string; readonly entry: TraceEntry }

function VLine(props: {
  readonly column: number
  readonly top?: number
  readonly bottom?: number
}) {
  return (
    <div
      class="g-line"
      style={{
        left: `${lineX(props.column)}px`,
        top: `${props.top ?? 0}px`,
        bottom: `${props.bottom ?? 0}px`,
      }}
    />
  )
}

/** The graph column of one flow row: pass-through lines, and for a message row the dot with its in/out segments and fork elbows. */
function Gutter(props: {
  readonly cols: number
  readonly lines: readonly number[]
  readonly row?: GraphRow<ConversationNodeView>
}) {
  const exits = () => props.row?.exits ?? []
  return (
    <div class="gutter" style={{ width: `${props.cols * COL_W}px` }}>
      <For each={props.lines}>{(column) => <VLine column={column} />}</For>
      <Show when={props.row} keyed>
        {(row) => (
          <>
            <Show when={row.enters}>
              <div
                class="g-line"
                style={{ left: `${lineX(row.column)}px`, top: '0', height: `${DOT_Y}px` }}
              />
            </Show>
            <Show when={exits().includes(row.column)}>
              <VLine column={row.column} top={DOT_Y} />
            </Show>
            <For each={exits().filter((column) => column !== row.column)}>
              {(column) => (
                <>
                  <div
                    class="g-elbow"
                    style={{
                      left: `${Math.min(lineX(row.column), lineX(column))}px`,
                      width: `${Math.abs(lineX(column) - lineX(row.column))}px`,
                      top: `${DOT_Y}px`,
                    }}
                  />
                  <VLine column={column} top={DOT_Y} />
                </>
              )}
            </For>
            <div
              class="g-dot"
              classList={{ 'on-path': row.node.onPath }}
              style={{ left: `${lineX(row.column) - 3}px`, top: `${DOT_Y - 4}px` }}
            />
          </>
        )}
      </Show>
    </div>
  )
}

function entryLabel(entry: TraceEntry): string {
  return entry.name === undefined ? entry.type : `${entry.type} · ${entry.name}`
}

/** One run's activity, inline: a header line and one row per recorded event. */
function RunBlock(props: {
  readonly scope: Scope
  readonly run: RunListing
  readonly conversationId: string
  readonly dimmed: boolean
  readonly selection: Selection | undefined
  readonly onSelectEntry: (entry: TraceEntry) => void
}) {
  const [trace] = createResource(
    () => props.scope,
    (scope) => fetchRunTrace(scope, props.run.runId),
  )
  const selectedSeq = () => {
    const current = props.selection
    return current?.kind === 'entry' && current.runId === props.run.runId
      ? current.entry.seq
      : undefined
  }
  return (
    <div class="run-block" classList={{ 'out-of-context': props.dimmed }}>
      <header class="run-head">
        <span class="micro-label run-label">
          {props.run.parentRunId === undefined ? 'run' : 'sub-run'}
        </span>
        <span class="mono run-id">{props.run.runId}</span>
        <Badge kind={outcomeKind(props.run.outcome)}>{props.run.outcome}</Badge>
        <Show when={trace.error === undefined ? trace() : undefined}>
          {(loaded) => (
            <span class="dim run-stats">
              {loaded().stepCount} steps · {loaded().modelCalls} model · {loaded().toolCalls} tool
              <Show when={loaded().totalMs !== undefined}> · {formatMs(loaded().totalMs)}</Show>
            </span>
          )}
        </Show>
        <a
          class="run-open"
          href={routeHref({
            view: 'run',
            conversationId: props.conversationId,
            runId: props.run.runId,
          })}
          title="scores, replay, and per-run cost"
        >
          more ↗
        </a>
      </header>
      <Switch>
        <Match when={trace.error !== undefined}>
          <Notice>{errorMessage(trace.error)}</Notice>
        </Match>
        <Match when={trace()} keyed>
          {(loaded) => (
            <div class="trace-rows">
              <For each={loaded.entries}>
                {(entry) => (
                  <button
                    type="button"
                    class="trace-row"
                    classList={{ selected: entry.seq === selectedSeq() }}
                    onClick={() => props.onSelectEntry(entry)}
                  >
                    <span class="t-step mono dim">
                      {entry.stepIndex === undefined ? '' : `s${entry.stepIndex}`}
                    </span>
                    <span class="t-type mono">{entryLabel(entry)}</span>
                    <span class="t-dur mono dim">
                      {entry.durationMs === undefined ? '' : formatMs(entry.durationMs)}
                    </span>
                  </button>
                )}
              </For>
            </div>
          )}
        </Match>
        <Match when={true}>
          <p class="dim trace-loading">loading events…</p>
        </Match>
      </Switch>
    </div>
  )
}

function MessageBody(props: {
  readonly node: ConversationNodeView
  readonly isHead: boolean
  readonly selected: boolean
  readonly dimmed: boolean
  readonly onSelect: (event: MouseEvent) => void
}) {
  return (
    <article
      class="msg"
      data-node-id={props.node.nodeId}
      classList={{ selected: props.selected, 'out-of-context': props.dimmed }}
      onClick={(event) => props.onSelect(event)}
    >
      <header class="msg-head">
        <span class="micro-label msg-role">{props.node.role}</span>
        <Show when={props.node.interrupted}>
          <Badge kind="error">interrupted</Badge>
        </Show>
        <Show when={props.isHead}>
          <Badge kind="head">head</Badge>
        </Show>
        <span class="dim mono msg-id">{props.node.nodeId}</span>
      </header>
      <ContentParts parts={props.node.parts} />
    </article>
  )
}

export function ConversationWorkspace(props: {
  readonly scope: Scope
  readonly tree: ConversationTreeView
  readonly runs: readonly RunListing[]
  readonly children?: JSX.Element
}) {
  const rows = createMemo(() => graphLayout(props.tree.nodes))
  const segments = createMemo(() => splitBranches(assembleFlow(rows(), props.runs)))
  const holdsHead = (segment: FlowSegment<ConversationNodeView, RunListing>): boolean =>
    segment.items.some(
      (item) => item.kind === 'message' && item.row.node.nodeId === props.tree.head,
    )
  const cols = createMemo(
    () =>
      1 + Math.max(0, ...rows().map((row) => Math.max(row.column, ...row.through, ...row.exits))),
  )
  const reasonsFrom = createMemo(() => {
    const byNode = new Map<string, string[]>()
    for (const branch of props.tree.branches) {
      const reasons = byNode.get(branch.fromNodeId)
      if (reasons === undefined) byNode.set(branch.fromNodeId, [branch.reason])
      else reasons.push(branch.reason)
    }
    return byNode
  })

  // Start on the head — that is where the conversation currently stands, so
  // the live path lights up and every abandoned fork starts out dimmed.
  const [selection, setSelection] = createSignal<Selection | undefined>(
    props.tree.head === undefined ? undefined : { kind: 'node', nodeId: props.tree.head },
  )
  const selectedNodeId = () => {
    const current = selection()
    return current?.kind === 'node' ? current.nodeId : undefined
  }
  const contextIds = createMemo(() => {
    const id = selectedNodeId()
    if (id === undefined) return undefined
    return new Set(ancestorPath(props.tree.nodes, id).map((node) => node.nodeId))
  })
  const dimmed = (nodeId: string | undefined): boolean => {
    const ids = contextIds()
    if (ids === undefined || nodeId === undefined) return false
    return !ids.has(nodeId)
  }

  // Which line of messages the map lists. It follows the last message picked
  // rather than the selection itself, so clicking a run event in the canvas
  // leaves the map where it was instead of snapping back to the live path.
  const [pathAnchorId, setPathAnchorId] = createSignal<string | undefined>(props.tree.head)
  const pathRows = createMemo(() => {
    const anchor = pathAnchorId()
    if (anchor === undefined) return rows()
    const ids = new Set(pathThrough(props.tree.nodes, anchor).map((node) => node.nodeId))
    return ids.size === 0 ? rows() : rows().filter((row) => ids.has(row.node.nodeId))
  })
  const offPath = () => props.tree.nodes.length - pathRows().length

  let canvasEl: HTMLDivElement | undefined
  const jumpTo = (nodeId: string): void => {
    setSelection({ kind: 'node', nodeId })
    setPathAnchorId(nodeId)
    canvasEl
      ?.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  const toggleNode = (nodeId: string, event: MouseEvent): void => {
    // A click on a link or button inside the message means that control,
    // not "select this message".
    if (event.target instanceof Element && event.target.closest('a, button') !== null) return
    setSelection(selectedNodeId() === nodeId ? undefined : { kind: 'node', nodeId })
    setPathAnchorId(nodeId)
  }

  const selectedEntry = () => {
    const current = selection()
    return current?.kind === 'entry' ? current : undefined
  }

  return (
    <div class="convo-workspace">
      <div
        class="canvas"
        ref={(el) => {
          canvasEl = el
        }}
      >
        <Show when={props.tree.nodes.length > 0} fallback={<Notice>No messages yet.</Notice>}>
          <For each={segments()}>
            {(segment) => (
              <section class="branch">
                {/* Sticks to the top of the canvas while this branch is on
                    screen, so a long one never leaves you wondering which
                    line you are reading. */}
                <header class="branch-bar">
                  <Show
                    when={segment.fork}
                    keyed
                    fallback={
                      <span class="micro-label">
                        {segments().length > 1 ? 'original path' : 'whole conversation'}
                      </span>
                    }
                  >
                    {(fork) => (
                      <button
                        type="button"
                        class="branch-from"
                        onClick={() => jumpTo(fork.fromNodeId)}
                        title="go to the message it split from"
                      >
                        ⑂ {reasonsFrom().get(fork.fromNodeId)?.join(' · ') ?? 'branch'} · from{' '}
                        {fork.fromNodeId}
                      </button>
                    )}
                  </Show>
                  <Show when={holdsHead(segment)}>
                    <Badge kind="head">live</Badge>
                  </Show>
                  <span class="dim mono branch-count">{segment.messages} messages</span>
                </header>
                <For each={segment.items}>
                  {(item) => (
                    <Switch>
                      <Match when={item.kind === 'run' ? item : undefined} keyed>
                        {(runItem) => (
                          <div class="flow-row">
                            <Gutter cols={cols()} lines={runItem.lines} />
                            <div class="flow-body">
                              <RunBlock
                                scope={props.scope}
                                run={runItem.run}
                                conversationId={props.scope.conversationId}
                                dimmed={dimmed(runItem.anchorNodeId)}
                                selection={selection()}
                                onSelectEntry={(entry) =>
                                  setSelection({ kind: 'entry', runId: runItem.run.runId, entry })
                                }
                              />
                            </div>
                          </div>
                        )}
                      </Match>
                      <Match when={item.kind === 'message' ? item : undefined} keyed>
                        {(messageItem) => (
                          <div class="flow-row">
                            <Gutter
                              cols={cols()}
                              lines={messageItem.row.through}
                              row={messageItem.row}
                            />
                            <div class="flow-body">
                              <MessageBody
                                node={messageItem.row.node}
                                isHead={messageItem.row.node.nodeId === props.tree.head}
                                selected={messageItem.row.node.nodeId === selectedNodeId()}
                                dimmed={dimmed(messageItem.row.node.nodeId)}
                                onSelect={(event) => toggleNode(messageItem.row.node.nodeId, event)}
                              />
                            </div>
                          </div>
                        )}
                      </Match>
                    </Switch>
                  )}
                </For>
              </section>
            )}
          </For>
        </Show>
      </div>

      <aside class="rail">
        <Show when={selectedEntry()} keyed>
          {(picked) => (
            <section class="rail-section">
              <h2 class="micro-label">Inspector</h2>
              <p class="rail-hint mono">
                {picked.runId} · seq {picked.entry.seq} · {formatTimestamp(picked.entry.ts)}
              </p>
              <p class="rail-hint mono">{entryLabel(picked.entry)}</p>
              <JsonView value={picked.entry.payload} />
            </section>
          )}
        </Show>

        <section class="rail-section">
          <h2 class="micro-label">Map</h2>
          <p class="rail-hint">
            One path at a time: the {pathRows().length} messages in line with the one you picked.
            Bright rows are its context, dim rows come after it.
          </p>
          <Show when={offPath() > 0}>
            <p class="rail-hint">
              {offPath()} more messages sit on other branches — click one in the canvas to follow
              it.
            </p>
          </Show>
          <div class="map" role="listbox" aria-label="conversation map">
            <For each={pathRows()}>
              {(row) => (
                <button
                  type="button"
                  class="map-row"
                  role="option"
                  aria-selected={row.node.nodeId === selectedNodeId()}
                  classList={{
                    selected: row.node.nodeId === selectedNodeId(),
                    'in-context': !dimmed(row.node.nodeId),
                  }}
                  onClick={() => jumpTo(row.node.nodeId)}
                >
                  <span class="map-role">{row.node.role.slice(0, 1)}</span>
                  <span class="map-preview">{partPreview(row.node.parts)}</span>
                  <Show when={reasonsFrom().has(row.node.nodeId)}>
                    <span class="map-branch" title={reasonsFrom().get(row.node.nodeId)?.join(', ')}>
                      ⑂
                    </span>
                  </Show>
                </button>
              )}
            </For>
          </div>
        </section>
        {props.children}
      </aside>
    </div>
  )
}
