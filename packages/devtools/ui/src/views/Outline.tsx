/**
 * The inspector: the whole conversation as one outline, always on screen.
 *
 * Runs sit at the top, under a row with the conversation's totals. A run opens
 * to its model calls and tool calls in the order they happened, then to one
 * row about the run as a whole. A shut row says what happened in words, so a
 * reader follows a run without opening anything: what the user asked, what
 * the model answered, which tool ran with which arguments.
 *
 * Each row starts with a colored square and the name of its kind. Its status
 * is blank when all went well, so a word there is always worth reading. Its
 * figures are rounded for a glance, and the exact ones are in the hover and in
 * the row's body.
 *
 * All rows share one set of columns, so a run's totals sit above its calls'
 * figures, and every time bar is drawn on its top run's axis. Levels are told
 * apart by indentation, a caret and type weight, never by a box. An open row
 * pins to the top while the reader scrolls through what is under it, three
 * levels at most.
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
import {
  argumentsLine,
  previousCall,
  type ChatItem,
  type ChatToolCall,
  type Thing,
} from '../chat.js'
import { formatExactMs, formatInt, formatTook, recordedText } from '../format.js'
import { conversationTokens, findReport, findToolCall, recordCost } from '../run-report.js'
import {
  answerLine,
  chatWords,
  deviationWords,
  isNotable,
  statusOf,
  wholeAnswerLine,
  type ChatWords,
} from '../row-words.js'
import type { StreamItem } from '../stream.js'
import { spanOn, type TraceRow } from '../trace.js'
import {
  callRowId,
  visibleRows,
  type Axis,
  type Outline as OutlineTree,
  type OutlineNode,
} from '../outline.js'
import { CallSectionBody, callSectionSummary, CheckDetail } from './CallPanel.jsx'
import { ConversationPanel } from './ConversationPanel.jsx'
import type { StepRef } from './DiffTab.jsx'
import { HostRecordDetail } from './HostRecordDetail.jsx'
import type { AnswerSource } from './run-answers.js'
import {
  deviationsByRun,
  Fact,
  runFacts,
  RunSectionBody,
  runSectionSummary,
  type OnResume,
  type StepDeviation,
} from './RunSections.jsx'
import { ToolBody, ToolDetails } from './ToolPanel.jsx'
import {
  costCell,
  costHint,
  timeHint,
  tokensIn,
  tokensInHint,
  tokensOut,
  tookCell,
} from './trace-cells.js'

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

/** What the shut rows say, read off the chat and the events once for the whole outline. */
interface RowWords extends ChatWords {
  readonly deviations: ReadonlyMap<string, readonly StepDeviation[]>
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

/** The model call a call's request is compared with, named for a reader of the outline. */
function previousOf(env: OutlineEnv, runId: string, stepIndex: number): StepRef | undefined {
  const found = previousCall(env.chat, runId, stepIndex)
  return found === undefined
    ? undefined
    : {
        ...found,
        label:
          found.runId === runId
            ? 'the model call before it'
            : `the last model call of ${runLabel(env, found.runId)}`,
      }
}

interface StepFailure {
  readonly code: string
  readonly message: string
  readonly retriable?: string
}

function failureOf(payload: Readonly<Record<string, unknown>>): StepFailure {
  return {
    code: recordedText(payload['code'], '?'),
    message: recordedText(payload['message'], ''),
    ...(payload['retriable'] === undefined
      ? {}
      : { retriable: recordedText(payload['retriable'], '?') }),
  }
}

/** The `step.failed` a step recorded, if it did. */
function stepFailure(env: OutlineEnv, runId: string, stepIndex: number): StepFailure | undefined {
  for (const event of env.events) {
    if (String(event.runId) !== runId || event.type !== 'step.failed') continue
    const payload = event.payload
    if (typeof payload !== 'object' || payload === null) continue
    const found = Object.fromEntries(Object.entries(payload))
    if (found['stepIndex'] === stepIndex) return failureOf(found)
  }
  return undefined
}

/** The status word of a row, blank when all went well, and a word for each request sent again. */
function StatusCell(props: { readonly row: TraceRow }) {
  const status = () => statusOf(props.row)
  return (
    <span class="ol-cell ol-status">
      <Show when={status()} keyed>
        {(found) => (
          <span class={`tone-${found.tone}`} title={found.hint}>
            {found.word}
          </span>
        )}
      </Show>
      <Show when={props.row.retries > 0}>
        <span
          class="tone-warn"
          title="The request failed and was sent again. Usage and timing lists each attempt."
        >
          retried{props.row.retries === 1 ? '' : ` ×${props.row.retries}`}
        </span>
      </Show>
      <Show when={props.row.overlapsSubRun === true}>
        <span
          class="tone-warn"
          title="This outside call has a cost, and a run ran inside it. Whorl already counts that run, so the same work may be counted twice."
        >
          counted twice?
        </span>
      </Show>
    </span>
  )
}

/** The figures of a row: its status, tokens in and out, cost, time taken, and its bar. */
function Figures(props: { readonly row: TraceRow; readonly axis: Axis }) {
  const span = () => spanOn(props.axis, props.row.startTs, props.row.endTs ?? props.axis.endTs)
  return (
    <>
      <StatusCell row={props.row} />
      <span class="ol-cell ol-num ol-tok" title={tokensInHint(props.row)}>
        {tokensIn(props.row)}
      </span>
      <span class="ol-cell ol-num ol-tok">{tokensOut(props.row)}</span>
      <span class="ol-cell ol-num" title={costHint(props.row.cost)}>
        {costCell(props.row.cost)}
      </span>
      <span class="ol-cell ol-num" title={timeHint(props.row, props.axis)}>
        {tookCell(props.row)}
      </span>
      <span class="ol-cell ol-lane" title={timeHint(props.row, props.axis)}>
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
  const words = createMemo(
    (): RowWords => ({
      ...chatWords(props.env.chat),
      deviations: deviationsByRun(props.env.events),
    }),
  )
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
    // An open row can hold a search box, a form and buttons. Typing in one, or
    // pressing Enter on one, is meant for it and not for the row.
    const at = keyboard.target
    if (at instanceof Element) {
      if (at.closest('input, textarea, select') !== null) return
      if (keyboard.key === 'Enter' && at.closest('button, summary, a') !== null) return
    }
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
    const pinned = () => isOpen() && node.depth < PINNED_LEVELS && !isRunLine(node)
    // A run's requests are checked against their recorded hashes once it has
    // been opened. What the check found stays on the row after it is shut.
    const wasOpen = createMemo((was: boolean) => was || isOpen(), false)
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
            'run-line': isRunLine(node),
            wide: figuresOf(current()) === undefined && node.kind !== 'conversation',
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
            <RowName node={current()} env={props.env} words={words()} checked={wasOpen()} />
          </span>
          <Switch>
            <Match when={figuresOf(current())} keyed>
              {(found) => <Figures row={found.row} axis={found.axis} />}
            </Match>
            <Match when={node.kind === 'conversation'}>
              <ConversationFigures env={props.env} />
            </Match>
          </Switch>
        </div>
        <RowNote node={current()} env={props.env} open={isOpen()} />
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
        <span class="ol-cell ol-status">status</span>
        <span
          class="ol-cell ol-num ol-tok"
          title="Tokens sent to the model, the ones the provider's cache covered included."
        >
          in
        </span>
        <span class="ol-cell ol-num ol-tok" title="Tokens the model wrote.">
          out
        </span>
        <span
          class="ol-cell ol-num"
          title="A tool call or a run shows everything under it, added up. A plus means something under it has no price."
        >
          cost
        </span>
        <span class="ol-cell ol-num">took</span>
        <span
          class="ol-cell ol-lane-head"
          title="When each row ran, on the time axis of the run at the top."
        >
          when
        </span>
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
  return node.kind === 'call-section' || node.kind === 'run-section'
}

/**
 * Whether the row is one of the lines about a run as a whole. They sit close
 * together and wrap, so a reader has all of them without opening one.
 */
function isRunLine(node: OutlineNode): boolean {
  return node.kind === 'run-section' && node.section !== 'waiting'
}

/** Whether opening the row shows a body of its own above its children. */
function hasBody(node: OutlineNode): boolean {
  return (
    isSection(node) ||
    node.kind === 'conversation' ||
    node.kind === 'tool' ||
    node.kind === 'tool-details' ||
    node.kind === 'record' ||
    node.kind === 'guardrail' ||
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
  const report = () => props.env.timeline.report
  // Added up from the runs' own reports, so this row always matches the rows
  // under it. A server that sends no reports still sends the plain totals.
  const totals = () => conversationTokens(props.env.timeline.reports) ?? props.env.timeline.metrics
  return (
    <>
      <span class="ol-cell ol-status" />
      <span class="ol-cell ol-num ol-tok" title={tokensInHint(totals())}>
        {formatInt(totals().inputTokens + totals().cacheReadTokens + totals().cacheWriteTokens)}
      </span>
      <span class="ol-cell ol-num ol-tok">{formatInt(totals().outputTokens)}</span>
      <Show when={report()} keyed>
        {(found) => (
          <>
            <span class="ol-cell ol-num" title={costHint({ kind: 'rollup', cost: found.cost })}>
              {costCell({ kind: 'rollup', cost: found.cost })}
            </span>
            <span
              class="ol-cell ol-num"
              title={`${formatExactMs(found.runMs)}: every run's first event to its last, added up`}
            >
              {formatTook(found.runMs)}
            </span>
          </>
        )}
      </Show>
    </>
  )
}

/** The colored square and the word that say what kind of thing a row is. */
function Kind(props: { readonly kind: TraceRow['kind']; readonly children: string }) {
  return (
    <span class="kind" data-kind={props.kind}>
      {props.children}
    </span>
  )
}

/** Something about a row's request the reader should know, with an orange mark. */
function Warning(props: { readonly words: string; readonly hint?: string }) {
  return (
    <span class="ol-warn" title={props.hint ?? props.words}>
      ▲ {props.words}
    </span>
  )
}

/** The words for what Whorl left out of a request or changed in it, each said once. */
function notableWords(found: readonly StepDeviation[] | undefined): readonly string[] {
  return [
    ...new Set(
      (found ?? [])
        .filter((each) => isNotable(each.deviation))
        .map((each) => deviationWords(each.deviation)),
    ),
  ]
}

const MISMATCH = 'the request may differ from what was sent'
const MISMATCH_HINT =
  'Built again from the record, this request does not have the hash that was recorded when it was sent. Open its Request to see both hashes.'

/** What a row is called, and what happened there in a few words. */
function RowName(props: {
  readonly node: OutlineNode
  readonly env: OutlineEnv
  readonly words: RowWords
  /** Whether to ask how the run's requests compare with their recorded hashes. */
  readonly checked: boolean
}) {
  // The row is built once for its id, so its kind never changes. What changes
  // as events arrive is read through `props`.
  const node = props.node
  const row = () => rowOf(props.node)
  const { env } = props
  switch (node.kind) {
    case 'conversation': {
      const runs = () => env.timeline.report?.runs.length ?? env.timeline.runs.length
      return (
        <>
          <span class="ol-label">whole conversation</span>
          <span class="ol-says">
            {runs()} {runs() === 1 ? 'run' : 'runs'}
          </span>
        </>
      )
    }
    case 'run': {
      const left = () => notableWords(props.words.deviations.get(node.runId))
      const differing = () =>
        props.checked
          ? (env.answers
              .answers(node.runId)
              .verification?.steps.filter((step) => step.status === 'mismatch').length ?? 0)
          : 0
      const warnings = () => [
        ...left(),
        ...(differing() === 0
          ? []
          : [
              `${differing()} ${differing() === 1 ? 'request' : 'requests'} may differ from what was sent`,
            ]),
      ]
      return (
        <>
          <span class="ol-label">
            <b>{runLabel(env, node.runId)}</b>
          </span>
          <span class="ol-says">
            {node.depth > 0 ? row()?.name : props.words.openers.get(node.runId)}
          </span>
          <Show when={warnings().length > 0}>
            <Warning words={String(warnings().length)} hint={warnings().join('\n')} />
          </Show>
          <button
            type="button"
            class="ol-act"
            title="Run it again in a new conversation, with a changed prompt if you like"
            onClick={(click) => {
              click.stopPropagation()
              env.onTry(node.runId)
            }}
          >
            replay
          </button>
        </>
      )
    }
    case 'model': {
      const says = () => answerLine(props.words.answers.get(node.id))
      const model = () => row()?.name ?? 'model call'
      const left = () =>
        notableWords(
          props.words.deviations
            .get(node.runId)
            ?.filter((each) => each.stepIndex === node.stepIndex),
        )
      const differs = () =>
        env.answers
          .answers(node.runId)
          .verification?.steps.some(
            (step) => step.stepIndex === node.stepIndex && step.status === 'mismatch',
          ) === true
      return (
        <>
          <Kind kind="model">model</Kind>
          <Show when={says() !== ''} fallback={<span class="ol-label">{model()}</span>}>
            <span
              class="ol-label whole"
              title={`Step ${node.stepIndex} of the run, answered by ${model()}`}
            >
              {says()}
            </span>
            <Show when={row()?.sameModel !== true}>
              <span class="ol-says">{model()}</span>
            </Show>
          </Show>
          <Show when={left().length > 0}>
            <Warning
              words={
                left().length === 1
                  ? (left()[0] ?? '')
                  : `${left()[0]} and ${left().length - 1} more`
              }
              hint={left().join('\n')}
            />
          </Show>
          <Show when={differs()}>
            <Warning words={MISMATCH} hint={MISMATCH_HINT} />
          </Show>
        </>
      )
    }
    case 'tool': {
      const call = () => toolOf(env, node.toolCallId)
      return (
        <>
          <Kind kind="tool">tool</Kind>
          <span class="ol-label">{row()?.name ?? call()?.name ?? node.toolCallId}</span>
          <span class="ol-says">{argumentsLine(call()?.arguments)}</span>
        </>
      )
    }
    case 'record':
      return (
        <>
          <Kind kind="record">outside call</Kind>
          <span class="ol-label">{row()?.name}</span>
          <span class="ol-says">{row()?.recordKind}</span>
        </>
      )
    case 'guardrail':
      return (
        <>
          <Kind kind="guardrail">check</Kind>
          <span class="ol-label">{row()?.name}</span>
          <span class="ol-says">
            {row()?.ofEnding === true ? 'read the tool’s ending' : 'read the reply'}
          </span>
        </>
      )
    case 'cancelled':
      return (
        <>
          <Kind kind="cancelled">model</Kind>
          <span class="ol-label">{row()?.name}</span>
          <span class="ol-says">what it cost before the run was stopped</span>
        </>
      )
    case 'call-section':
    case 'run-section':
      return (
        <>
          <span class="ol-label">{node.label}</span>
          <span class="ol-says">{summaryOf(node, env, props.words)}</span>
        </>
      )
    case 'tool-details':
      return (
        <>
          <span class="ol-label">{toolOf(env, node.toolCallId)?.name ?? 'tool call'} details</span>
          <span class="ol-says">ids, events and how the tool ran</span>
        </>
      )
    default:
      return null
  }
}

/** A line under a row whose step or run failed, saying why. */
function RowNote(props: {
  readonly node: OutlineNode
  readonly env: OutlineEnv
  readonly open: boolean
}) {
  const failure = (): StepFailure | undefined => {
    const node = props.node
    if (node.kind === 'model') return stepFailure(props.env, node.runId, node.stepIndex)
    if (node.kind !== 'run') return undefined
    const found = runFacts(props.env.events, node.runId).failure
    if (found === undefined) return undefined
    const own = failureOf(found)
    // An open run shows the step that failed. The same words twice would read as two failures.
    const said =
      props.open &&
      node.children.some(
        (child) =>
          child.kind === 'model' &&
          stepFailure(props.env, child.runId, child.stepIndex)?.message === own.message,
      )
    return said ? undefined : own
  }
  return (
    <Show when={failure()} keyed>
      {(found) => (
        <p class="ol-note" style={{ '--lv': String(props.node.depth + 1) }}>
          {found.message}
          <span class="mono dim">
            {' '}
            code {found.code}
            {found.retriable === undefined ? '' : ` · retriable ${found.retriable}`}
          </span>
        </p>
      )}
    </Show>
  )
}

/** The one-line summary a section row shows while it is shut. */
function summaryOf(
  node: Extract<OutlineNode, { kind: 'call-section' | 'run-section' }>,
  env: OutlineEnv,
  words: RowWords,
): string {
  if (node.kind === 'call-section') {
    const call = callDetail(env.events, node.runId, node.stepIndex, env.timeline.calls)
    if (call === undefined) return 'not on this path'
    return callSectionSummary(call, node.section, {
      answer: wholeAnswerLine(words.answers.get(callRowId(node.runId, node.stepIndex))),
      previous: node.section === 'diff' ? previousOf(env, node.runId, node.stepIndex) : undefined,
      check:
        node.section === 'request'
          ? env.answers
              .answers(node.runId)
              .verification?.steps.find((step) => step.stepIndex === node.stepIndex)?.status
          : undefined,
    })
  }
  return runSectionSummary(
    node.section,
    findReport(env.timeline.reports, node.runId),
    env.events,
    node.runId,
  )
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

/** Those events, and the slot writes beside them, in plain words. */
const EVENT_WORDS: Readonly<Record<string, string>> = {
  'conversation.agent.bound': 'agent chosen',
  'branch.created': 'branch started',
  'path.moved': 'moved to another branch',
  'conversation.archived': 'archived',
  'conversation.unarchived': 'out of the archive',
  'conversation.deletion.marked': 'marked for deletion',
  'context.state.appended': 'slot written',
  'context.state.denied': 'slot write denied',
}

const STATE_WORDS: Readonly<Record<string, string>> = {
  fromNodeId: 'from message',
  toNodeId: 'to message',
  initiator: 'by',
  member: 'value',
}

const STATE_FIELDS = ['op', 'slot', 'scope', 'initiator', 'key', 'anchor', 'member', 'reason']

/**
 * The conversation's own events, and the slot writes no tool call made. A
 * write a tool made shows in that call's details instead.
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
              <Fact label={EVENT_WORDS[event.type] ?? event.type} hint={`A ${event.type} event.`}>
                {(fieldsOf(event) ?? [])
                  .filter((name) => payload()[name] !== undefined)
                  .map((name) => `${STATE_WORDS[name] ?? name} ${recordedText(payload()[name])}`)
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
            {(report) => <ConversationPanel conversationId={env.conversationId} report={report} />}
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
    case 'tool':
      return (
        <Show
          when={toolOf(env, node.toolCallId)}
          keyed
          fallback={<p class="rail-hint">This tool call is not on the path on screen.</p>}
        >
          {(call) => <ToolBody call={call} events={env.events} />}
        </Show>
      )
    case 'tool-details':
      return (
        <Show
          when={toolOf(env, node.toolCallId)}
          keyed
          fallback={<p class="rail-hint">This tool call is not on the path on screen.</p>}
        >
          {(call) => (
            <ToolDetails
              conversationId={env.conversationId}
              call={call}
              events={env.events}
              node={findToolCall(env.timeline.reports, node.toolCallId)}
              onInspect={env.onInspect}
              onShowEvents={env.onShowEvents}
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
          onInspect={env.onInspect}
        />
      )
    case 'record':
      return (
        <Show
          when={env.hostRecords.find((record) => record.id === node.row.recordId)}
          keyed
          fallback={<p class="rail-hint">The record of this call is not in the timeline.</p>}
        >
          {(record) => (
            <HostRecordDetail
              record={record}
              cost={recordCost(env.timeline.reports, record.id)}
              runs={env.timeline.runs}
              events={env.timeline.events}
            />
          )}
        </Show>
      )
    case 'guardrail': {
      const call = createMemo(() =>
        callDetail(env.events, node.row.runId, node.row.stepIndex ?? 0, env.timeline.calls),
      )
      return (
        <div class="tab-body">
          <Show
            when={call()}
            keyed
            fallback={<p class="rail-hint">This step is not on the path on screen.</p>}
          >
            {(found) => (
              <CheckDetail call={found} at={node.checkAt ?? 0} onInspect={env.onInspect} />
            )}
          </Show>
        </div>
      )
    }
    case 'cancelled':
      return (
        <div class="tab-body">
          <Fact label="name">{node.row.name}</Fact>
          <Fact label="outcome">{node.row.outcome}</Fact>
          <Show when={node.row.stepIndex !== undefined}>
            <Fact field="stepIndex">{node.row.stepIndex}</Fact>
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
                })
              }
            >
              the model call
            </button>
          </Show>
        </div>
      )
    default:
      return null
  }
}
