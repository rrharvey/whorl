/**
 * The inspector: the whole conversation as one outline, always on screen.
 *
 * Runs sit at the top, under a row with the conversation's totals. A run opens
 * to its steps and tool calls in the order they happened, then to the rows
 * about the run as a whole. A step opens to its model call's sections, and a
 * tool call to its own. Everything starts shut, and every shut row still
 * carries its figures or a one-line summary, so the outline tells the story of
 * a run before anything is opened.
 *
 * Runs, steps and tool calls share one set of columns, so a run's totals sit
 * above its steps' figures, and every time bar is drawn on its top run's axis.
 * Levels are told apart by indentation, a caret and type weight, never by a
 * box. An open row pins to the top while the reader scrolls through what is
 * under it, three levels at most.
 *
 * The arrow keys move through the rows on screen the way a file tree's do:
 * up and down move, right opens, left shuts or moves to the parent, Enter
 * toggles. Alt-click opens every section under a row and leaves a request's
 * blocks shut.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { HostRecord } from '../../../dist/index.js'
import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '../../../dist/advanced.js'
import { createEffect, createMemo, For, Match, Show, Switch } from 'solid-js'
import { callDetail } from '../call.js'
import { previousCall, type ChatItem, type ChatToolCall, type Thing } from '../chat.js'
import { formatExactMs, formatInt, recordedText } from '../format.js'
import { findReport, findToolCall } from '../run-report.js'
import type { StreamItem } from '../stream.js'
import { spanOn, type TraceRow } from '../trace.js'
import {
  visibleRows,
  type Axis,
  type Outline as OutlineTree,
  type OutlineNode,
} from '../outline.js'
import { CallSectionBody, callSectionSummary } from './CallPanel.jsx'
import { ConversationPanel } from './ConversationPanel.jsx'
import type { StepRef } from './DiffTab.jsx'
import { HostRecordDetail } from './HostRecordDetail.jsx'
import type { AnswerSource } from './run-answers.js'
import { Fact, runFacts, RunSectionBody, runSectionSummary, type OnResume } from './RunSections.jsx'
import { ToolSectionBody, toolSectionSummary } from './ToolPanel.jsx'
import { barHint, batchHint, costCell, costHint, hasTokens, tokens } from './trace-cells.js'

/** Everything a section body may read, handed down the outline unchanged. */
export interface OutlineEnv {
  readonly conversationId: string
  readonly chat: readonly ChatItem<TimelineEvent>[]
  /** The events of the path on screen. */
  readonly events: readonly TimelineEvent[]
  readonly items: readonly StreamItem<TimelineEvent>[]
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly hostRecords: readonly HostRecord[]
  readonly answers: AnswerSource
  readonly onResume: OnResume
  readonly onTry: (runId: string) => void
  /** Reveal a thing: open the path to its row, or open a message in the chat. */
  readonly onInspect: (thing: Thing) => void
  readonly onShowEvents: (thing: Thing) => void
  readonly onOpenRecord: (id: string) => void
}

/** How many levels of open rows pin to the top. */
const PINNED_LEVELS = 3

/** "run 3" in the conversation's own numbering, or the raw id. */
function runLabel(env: OutlineEnv, runId: string): string {
  const found = env.timeline.runs.find((run) => String(run.runId) === runId)
  return `run ${found?.sequence ?? runId}`
}

function toolOf(env: OutlineEnv, toolCallId: string): ChatToolCall<TimelineEvent> | undefined {
  for (const item of env.chat) {
    if (item.kind === 'tool' && item.call.toolCallId === toolCallId) return item.call
  }
  return undefined
}

/** The step the Diff of a call compares with, labelled as the outline names it. */
function previousOf(env: OutlineEnv, runId: string, stepIndex: number): StepRef | undefined {
  const found = previousCall(env.chat, runId, stepIndex)
  return found === undefined
    ? undefined
    : { ...found, label: `${runLabel(env, found.runId)} · step ${found.stepIndex}` }
}

/** The `step.failed` a step recorded, if it did. */
function stepFailure(
  env: OutlineEnv,
  runId: string,
  stepIndex: number,
): { readonly code: string; readonly message: string; readonly retriable: string } | undefined {
  for (const event of env.events) {
    if (String(event.runId) !== runId || event.type !== 'step.failed') continue
    const payload = event.payload
    if (typeof payload !== 'object' || payload === null) continue
    const found = Object.fromEntries(Object.entries(payload))
    if (found['stepIndex'] !== stepIndex) continue
    return {
      code: recordedText(found['code'], '?'),
      message: recordedText(found['message'], ''),
      retriable: recordedText(found['retriable'], '?'),
    }
  }
  return undefined
}

/** The figures of a row: outcome, the four token counts, cost, time taken, and its bar. */
function Figures(props: {
  readonly row: TraceRow
  readonly axis: Axis
  readonly currency: string | undefined
}) {
  const span = () => spanOn(props.axis, props.row.startTs, props.row.endTs ?? props.axis.endTs)
  const notReported = (count: number | undefined): string | undefined =>
    props.row.kind === 'model' && count === undefined && props.row.inputTokens !== undefined
      ? 'The provider did not report this field. It is not a zero.'
      : undefined
  return (
    <>
      <span class="ol-cell ol-outcome">
        <span
          class="trace-word"
          classList={{ bad: props.row.bad, open: props.row.outcome === 'open' }}
        >
          {props.row.outcome}
        </span>
        <Show when={props.row.retries > 0}>
          <span class="trace-retries" title="model.request.retried events in this call">
            ↻{props.row.retries}
          </span>
        </Show>
        <Show when={props.row.batch} keyed>
          {(batch) => (
            <span class="trace-batch" title={batchHint(batch)}>
              {batch.index + 1}/{batch.size}
            </span>
          )}
        </Show>
        <Show when={props.row.overlapsSubRun === true}>
          <span
            class="trace-retries"
            title="This record carries a cost, and a run beneath ran inside it. Whorl already counts that run, so the same work may be counted twice."
          >
            overlaps a run
          </span>
        </Show>
      </span>
      <span class="ol-cell ol-num ol-tok">
        {hasTokens(props.row) ? tokens(props.row.inputTokens) : ''}
      </span>
      <span class="ol-cell ol-num ol-tok" title={notReported(props.row.cacheReadTokens)}>
        {hasTokens(props.row) ? tokens(props.row.cacheReadTokens) : ''}
      </span>
      <span class="ol-cell ol-num ol-tok" title={notReported(props.row.cacheWriteTokens)}>
        {hasTokens(props.row) ? tokens(props.row.cacheWriteTokens) : ''}
      </span>
      <span class="ol-cell ol-num ol-tok">
        {hasTokens(props.row) ? tokens(props.row.outputTokens) : ''}
      </span>
      <span class="ol-cell ol-num" title={costHint(props.row.cost)}>
        {costCell(props.row.cost, props.currency)}
      </span>
      <span class="ol-cell ol-num">
        {props.row.tookMs === undefined ? '—' : formatInt(props.row.tookMs)}
      </span>
      <span class="ol-cell ol-lane" title={barHint(props.row, props.axis)}>
        <span
          class="trace-bar"
          classList={{ open: props.row.endTs === undefined, bad: props.row.bad }}
          data-kind={props.row.kind}
          style={{ left: `${span().left}%`, width: `${span().width}%` }}
        />
      </span>
    </>
  )
}

export function Outline(props: {
  readonly outline: OutlineTree
  readonly open: ReadonlySet<string>
  readonly focus: string | undefined
  /** A row that was just revealed, drawn with a brief flash. */
  readonly flash: string | undefined
  readonly env: OutlineEnv
  readonly maximized: boolean
  readonly onToggle: (id: string, all: boolean) => void
  readonly onFocus: (id: string) => void
  readonly onSetOpen: (id: string, open: boolean) => void
  readonly onCollapseAll: () => void
  readonly onMaximize: () => void
}) {
  const rows = createMemo(() => visibleRows(props.outline, props.open))
  const rootIds = createMemo(() => props.outline.roots.map((node) => node.id), undefined, {
    equals: (a, b) => a.length === b.length && a.every((id, at) => id === b[at]),
  })
  const currency = () => props.env.timeline.report?.cost.total?.currency
  let list: HTMLDivElement | undefined

  // The focused row is kept in sight: moving with the keys, or a link that
  // revealed a row further down, scrolls it into view.
  createEffect(() => {
    const id = props.focus
    if (id === undefined || list === undefined) return
    void rows().length
    const row = [...list.querySelectorAll<HTMLElement>('[data-row]')].find(
      (el) => el.dataset['row'] === id,
    )
    row?.scrollIntoView?.({ block: 'nearest' })
  })

  const move = (by: 1 | -1): void => {
    const visible = rows()
    const at = visible.findIndex((node) => node.id === props.focus)
    const next = visible[at < 0 ? (by === 1 ? 0 : visible.length - 1) : at + by]
    if (next !== undefined) props.onFocus(next.id)
  }

  const onKey = (keyboard: KeyboardEvent): void => {
    if (keyboard.metaKey || keyboard.ctrlKey || keyboard.altKey) return
    const id = props.focus
    const node = id === undefined ? undefined : props.outline.byId.get(id)
    switch (keyboard.key) {
      case 'ArrowDown':
      case 'j':
        move(1)
        break
      case 'ArrowUp':
      case 'k':
        move(-1)
        break
      case 'ArrowRight':
        if (node === undefined) return
        if (!props.open.has(node.id) && node.children.length + (hasBody(node) ? 1 : 0) > 0) {
          props.onSetOpen(node.id, true)
        } else if (node.children[0] !== undefined) {
          props.onFocus(node.children[0].id)
        }
        break
      case 'ArrowLeft': {
        if (node === undefined) return
        if (props.open.has(node.id)) props.onSetOpen(node.id, false)
        else {
          const parent = props.outline.parentOf.get(node.id)
          if (parent !== undefined) props.onFocus(parent)
        }
        break
      }
      case 'Enter':
        if (node === undefined) return
        props.onToggle(node.id, false)
        break
      default:
        return
    }
    keyboard.preventDefault()
  }

  // Rows are drawn by id, so a row stays put, open and scrolled, when a new
  // event rebuilds the outline under it.
  const Row = (given: { readonly id: string }) => {
    const node = createMemo(() => props.outline.byId.get(given.id))
    // Not keyed: the row is built once for its id. What changes as events
    // arrive, its figures and its children, is read afresh below.
    return <Show when={node()}>{(found) => <RowOf node={found()} />}</Show>
  }

  const RowOf = (given: { readonly node: OutlineNode }) => {
    const node = given.node
    const current = (): OutlineNode => props.outline.byId.get(node.id) ?? node
    const isOpen = () => props.open.has(node.id)
    const expandable = node.children.length > 0 || hasBody(node)
    const pinned = () => isOpen() && node.depth < PINNED_LEVELS
    const childIds = createMemo(() => current().children.map((child) => child.id), undefined, {
      equals: (a, b) => a.length === b.length && a.every((id, at) => id === b[at]),
    })
    return (
      <div class="ol-node" data-depth={node.depth}>
        <div
          role="treeitem"
          tabindex="-1"
          aria-expanded={expandable ? isOpen() : undefined}
          aria-level={node.depth + 1}
          aria-selected={props.focus === node.id}
          class={`ol-row ol-${node.kind}`}
          classList={{
            open: isOpen(),
            focus: props.focus === node.id,
            flash: props.flash === node.id,
            pinned: pinned(),
            section: isSection(node),
            bad: rowOf(current())?.bad === true,
          }}
          data-row={node.id}
          style={{ '--lv': String(node.depth) }}
          onClick={(click) => {
            props.onFocus(node.id)
            if (expandable) props.onToggle(node.id, click.altKey)
          }}
        >
          <span class="ol-cell ol-name">
            <span class="ol-caret" aria-hidden="true">
              {expandable ? (isOpen() ? '▾' : '▸') : ''}
            </span>
            <RowName node={node} env={props.env} />
          </span>
          <Switch fallback={<span class="ol-span">{summaryOf(node, props.env)}</span>}>
            <Match when={figuresOf(current())} keyed>
              {(found) => <Figures row={found.row} axis={found.axis} currency={currency()} />}
            </Match>
            <Match when={node.kind === 'conversation'}>
              <ConversationFigures env={props.env} />
            </Match>
          </Switch>
        </div>
        <RowNote node={node} env={props.env} />
        <Show when={isOpen()}>
          <Show when={hasBody(node)}>
            <div class="ol-body" style={{ '--lv': String(node.depth + 1) }}>
              <Body node={node} env={props.env} />
            </div>
          </Show>
          <For each={childIds()}>{(id) => <Row id={id} />}</For>
        </Show>
      </div>
    )
  }

  return (
    <section class="outline" aria-label="Inspector">
      <div class="ol-bar">
        <span class="micro-label">inspector</span>
        <span class="ol-bar-gap" />
        <button type="button" class="ghost-button" onClick={() => props.onCollapseAll()}>
          collapse all
        </button>
        <button
          type="button"
          class="ghost-button"
          aria-pressed={props.maximized}
          title={
            props.maximized
              ? 'Put the chat back beside the inspector'
              : 'Give the inspector the full width'
          }
          onClick={() => props.onMaximize()}
        >
          {props.maximized ? 'restore' : 'maximize'}
        </button>
      </div>
      <div class="ol-head" aria-hidden="true">
        <span class="ol-cell ol-name" />
        <span class="ol-cell ol-outcome">outcome</span>
        <span class="ol-cell ol-num ol-tok" title="usage.normalized.inputTokens">
          in
        </span>
        <span class="ol-cell ol-num ol-tok" title="usage.normalized.cacheReadTokens">
          cache rd
        </span>
        <span class="ol-cell ol-num ol-tok" title="usage.normalized.cacheWriteTokens">
          cache wr
        </span>
        <span class="ol-cell ol-num ol-tok" title="usage.normalized.outputTokens">
          out
        </span>
        <span
          class="ol-cell ol-num"
          title="A tool call or a run shows everything under it, added up. A plus means the figure is a floor."
        >
          {currency() === undefined ? 'cost' : `cost ${currency()}`}
        </span>
        <span class="ol-cell ol-num" title="Milliseconds.">
          took
        </span>
        <span class="ol-cell ol-lane">time</span>
      </div>
      <div
        class="ol-tree"
        role="tree"
        tabindex="0"
        aria-label="Every run of the conversation"
        ref={(el) => (list = el)}
        onKeyDown={onKey}
      >
        <Show
          when={props.outline.roots.length > 0}
          fallback={<p class="rail-hint">No runs yet. Send a message to start one.</p>}
        >
          <For each={rootIds()}>{(id) => <Row id={id} />}</For>
        </Show>
      </div>
    </section>
  )
}

function isSection(node: OutlineNode): boolean {
  return node.kind === 'call-section' || node.kind === 'tool-section' || node.kind === 'run-section'
}

/** Whether opening the row shows a body of its own above its children. */
function hasBody(node: OutlineNode): boolean {
  return (
    isSection(node) ||
    node.kind === 'conversation' ||
    node.kind === 'record' ||
    node.kind === 'guardrail' ||
    node.kind === 'before' ||
    node.kind === 'cancelled'
  )
}

function rowOf(node: OutlineNode): TraceRow | undefined {
  return 'row' in node ? node.row : undefined
}

function figuresOf(node: OutlineNode): { readonly row: TraceRow; readonly axis: Axis } | undefined {
  if (!('row' in node) || node.row === undefined || node.axis === undefined) return undefined
  return { row: node.row, axis: node.axis }
}

function ConversationFigures(props: { readonly env: OutlineEnv }) {
  const totals = () => props.env.timeline.metrics
  const report = () => props.env.timeline.report
  return (
    <>
      <span class="ol-cell ol-outcome">
        {report()?.runs.length ?? props.env.timeline.runs.length} runs
      </span>
      <span class="ol-cell ol-num ol-tok">{formatInt(totals().inputTokens)}</span>
      <span class="ol-cell ol-num ol-tok">{formatInt(totals().cacheReadTokens)}</span>
      <span class="ol-cell ol-num ol-tok">{formatInt(totals().cacheWriteTokens)}</span>
      <span class="ol-cell ol-num ol-tok">{formatInt(totals().outputTokens)}</span>
      <span class="ol-cell ol-num">
        {(() => {
          const found = report()
          return found === undefined
            ? ''
            : costCell({ kind: 'rollup', cost: found.cost }, undefined)
        })()}
      </span>
      <span class="ol-cell ol-num">{formatInt(report()?.runMs ?? 0)}</span>
      <span class="ol-cell ol-lane" />
    </>
  )
}

/** What a row is called. */
function RowName(props: { readonly node: OutlineNode; readonly env: OutlineEnv }) {
  const node = props.node
  switch (node.kind) {
    case 'conversation':
      return <span class="ol-label">conversation</span>
    case 'run': {
      const beneath = node.depth > 0
      return (
        <span class="ol-label">
          <b>{runLabel(props.env, node.runId)}</b>
          <Show when={beneath && node.row !== undefined}>
            <span class="dim"> · {node.row?.name}</span>
          </Show>
        </span>
      )
    }
    case 'model':
      return (
        <span class="ol-label">
          step {node.stepIndex}
          <Show when={node.row?.name}>
            <span class="dim mono"> · {node.row?.name}</span>
          </Show>
        </span>
      )
    case 'tool':
      return (
        <span class="ol-label mono">
          {node.row?.name ?? toolOf(props.env, node.toolCallId)?.name ?? node.toolCallId}
        </span>
      )
    case 'guardrail':
    case 'before':
    case 'record':
    case 'cancelled':
      return <span class="ol-label dim">{node.row.name}</span>
    case 'call-section':
    case 'tool-section':
    case 'run-section':
      return <span class="ol-label">{node.label}</span>
    default:
      return null
  }
}

/** A line under a row whose step or run failed, saying why. */
function RowNote(props: { readonly node: OutlineNode; readonly env: OutlineEnv }) {
  const note = (): string | undefined => {
    const node = props.node
    if (node.kind === 'run') {
      const failure = runFacts(props.env.events, node.runId).failure
      return failure === undefined
        ? undefined
        : `run.failed · code ${recordedText(failure['code'], '?')} · retriable ${recordedText(failure['retriable'], '?')} · ${recordedText(failure['message'], '')}`
    }
    if (node.kind === 'model') {
      const failure = stepFailure(props.env, node.runId, node.stepIndex)
      return failure === undefined
        ? undefined
        : `step.failed · code ${failure.code} · retriable ${failure.retriable} · ${failure.message}`
    }
    return undefined
  }
  return (
    <Show when={note()} keyed>
      {(words) => (
        <p class="ol-note mono" style={{ '--lv': String(props.node.depth + 1) }}>
          {words}
        </p>
      )}
    </Show>
  )
}

/** The one-line summary a section row shows while it is shut. */
function summaryOf(node: OutlineNode, env: OutlineEnv): string {
  if (node.kind === 'call-section') {
    const call = callDetail(env.events, node.runId, node.stepIndex, env.timeline.calls)
    if (call === undefined) return 'not on this path'
    return callSectionSummary(
      call,
      node.section,
      node.section === 'diff' ? previousOf(env, node.runId, node.stepIndex) : undefined,
      undefined,
    )
  }
  if (node.kind === 'tool-section') {
    const call = toolOf(env, node.toolCallId)
    return call === undefined ? 'not on this path' : toolSectionSummary(call, node.section)
  }
  if (node.kind === 'run-section') {
    return runSectionSummary(
      node.section,
      findReport(env.timeline.reports, node.runId),
      env.events,
      node.runId,
    )
  }
  return ''
}

/** The events about the conversation itself, each field as recorded. */
const CONVERSATION_EVENTS: Readonly<Record<string, readonly string[]>> = {
  'conversation.agent.bound': ['agent'],
  'branch.created': ['fromNodeId', 'reason'],
  'path.moved': ['fromNodeId', 'toNodeId'],
  'conversation.archived': [],
  'conversation.unarchived': [],
  'conversation.deletion.marked': ['reason'],
}

const STATE_FIELDS = ['op', 'slot', 'scope', 'initiator', 'key', 'anchor', 'member', 'reason']

/**
 * The conversation's own events, and the slot writes no tool call made. A
 * write a tool made shows under that call's Output instead.
 */
function ConversationEvents(props: { readonly events: readonly TimelineEvent[] }) {
  const completions = createMemo(
    () =>
      new Set(
        props.events
          .filter((event) => event.type === 'tool.call.completed')
          .map((event) => event.id),
      ),
  )
  const fieldsOf = (event: TimelineEvent): readonly string[] | undefined => {
    if (event.type in CONVERSATION_EVENTS) return CONVERSATION_EVENTS[event.type]
    const state = event.type === 'context.state.appended' || event.type === 'context.state.denied'
    const fromTool =
      event.toolCallId !== undefined ||
      (event.envelope.causedBy !== undefined && completions().has(event.envelope.causedBy))
    return state && !fromTool ? STATE_FIELDS : undefined
  }
  const found = () => props.events.filter((event) => fieldsOf(event) !== undefined)
  return (
    <Show when={found().length > 0}>
      <div class="req-group">
        <p class="mono req-group-title">conversation events · {found().length}</p>
        <For each={found()}>
          {(event) => {
            const payload = (): Record<string, unknown> =>
              typeof event.payload === 'object' && event.payload !== null
                ? Object.fromEntries(Object.entries(event.payload))
                : {}
            return (
              <Fact label={event.type}>
                {(fieldsOf(event) ?? [])
                  .filter((name) => payload()[name] !== undefined)
                  .map((name) => `${name} ${recordedText(payload()[name])}`)
                  .join(' · ')}
              </Fact>
            )
          }}
        </For>
      </div>
    </Show>
  )
}

/** What an open row shows above its children. */
function Body(props: { readonly node: OutlineNode; readonly env: OutlineEnv }) {
  const env = props.env
  const node = props.node
  switch (node.kind) {
    case 'conversation':
      return (
        <>
          <Show
            when={env.timeline.report}
            keyed
            fallback={<p class="rail-hint">The server sent no totals for this conversation.</p>}
          >
            {(report) => (
              <ConversationPanel
                conversationId={env.conversationId}
                report={report}
                onInspect={env.onInspect}
              />
            )}
          </Show>
          <ConversationEvents events={env.timeline.events} />
        </>
      )
    case 'call-section': {
      const call = createMemo(() =>
        callDetail(env.events, node.runId, node.stepIndex, env.timeline.calls),
      )
      const previous = createMemo(() => previousOf(env, node.runId, node.stepIndex))
      return (
        <Show
          when={call()}
          keyed
          fallback={<p class="rail-hint">This step is not on the path on screen.</p>}
        >
          {(found) => (
            <CallSectionBody
              section={node.section}
              conversationId={env.conversationId}
              call={found}
              runLabel={runLabel(env, node.runId)}
              events={env.events}
              tree={env.tree}
              timeline={env.timeline}
              answers={env.answers.answers(
                node.runId,
                node.stepIndex,
                node.section === 'diff' ? previous() : undefined,
              )}
              previous={previous()}
              onInspect={env.onInspect}
            />
          )}
        </Show>
      )
    }
    case 'tool-section':
      return (
        <Show
          when={toolOf(env, node.toolCallId)}
          keyed
          fallback={<p class="rail-hint">This tool call is not on the path on screen.</p>}
        >
          {(call) => (
            <ToolSectionBody
              section={node.section}
              conversationId={env.conversationId}
              call={call}
              events={env.events}
              hostRecords={env.hostRecords}
              node={findToolCall(env.timeline.reports, node.toolCallId)}
              onInspect={env.onInspect}
              onOpenRecord={env.onOpenRecord}
            />
          )}
        </Show>
      )
    case 'run-section':
      return (
        <RunSectionBody
          section={node.section}
          conversationId={env.conversationId}
          run={env.timeline.runs.find((run) => String(run.runId) === node.runId)}
          runId={node.runId}
          report={findReport(env.timeline.reports, node.runId)}
          events={env.events}
          hostRecordsState={env.timeline.hostRecords}
          priceSheet={env.timeline.priceSheet}
          answers={env.answers.answers(node.runId)}
          onResume={env.onResume}
          onTry={env.onTry}
          onInspect={env.onInspect}
        />
      )
    case 'record':
      return (
        <Show
          when={env.hostRecords.find((record) => record.id === node.row.recordId)}
          keyed
          fallback={<p class="rail-hint">The host's record is not in the timeline.</p>}
        >
          {(record) => (
            <HostRecordDetail
              record={record}
              runs={env.timeline.runs}
              events={env.timeline.events}
            />
          )}
        </Show>
      )
    case 'guardrail':
    case 'before':
    case 'cancelled':
      return (
        <div class="tab-body">
          <Fact label="name">{node.row.name}</Fact>
          <Fact label="outcome">{node.row.outcome}</Fact>
          <Show when={node.row.stepIndex !== undefined}>
            <Fact label="stepIndex">{node.row.stepIndex}</Fact>
          </Show>
          <Fact label="at" hint="Milliseconds after the run's first event.">
            {formatExactMs(node.row.startTs - node.axis.startTs)}
          </Fact>
          <Fact label="took">{formatExactMs(node.row.tookMs)}</Fact>
          <Show when={node.row.stepIndex !== undefined}>
            <button
              type="button"
              class="link-button"
              onClick={() =>
                env.onInspect({
                  kind: 'call',
                  runId: node.row.runId,
                  stepIndex: node.row.stepIndex ?? 0,
                  ...(node.kind === 'guardrail'
                    ? { section: 'response' as const }
                    : node.kind === 'before'
                      ? { section: 'request' as const }
                      : {}),
                })
              }
            >
              {node.kind === 'guardrail'
                ? "the check in full, in the step's Response"
                : node.kind === 'before'
                  ? "the work before the request, in the step's Request"
                  : 'the step'}
            </button>
          </Show>
        </div>
      )
    default:
      return null
  }
}
