/**
 * The inspector's outline: every run of the conversation as a tree a reader
 * opens one row at a time.
 *
 * A run holds its model calls and tool calls in the order they happened, and
 * then one row about the run as a whole. A model call holds its sections. A
 * tool call holds the work it started, such as outside calls and runs beneath,
 * and then its details. Each row has an id that names it on every rebuild, so
 * a row stays open when a new event arrives and a link can name it.
 *
 * Ids are written as the kind, then the encoded ids, with `:` between them. A
 * section adds `/` and its name to the id of the call or run it is about. A
 * link may name a row that an earlier version of this screen had, and
 * `currentRowId` finds the row that now shows the same thing.
 */

import type { RunReport } from '../../dist/advanced.js'
import type { Thing } from './chat.js'
import { buildTrace, runRow, type TraceRow } from './trace.js'

export type CallSection = 'request' | 'response' | 'usage' | 'diff'
export type RunSection = 'facts' | 'waiting' | 'time' | 'cost'

export const CALL_SECTIONS: readonly { readonly id: CallSection; readonly label: string }[] = [
  { id: 'request', label: 'Request' },
  { id: 'response', label: 'Response' },
  { id: 'usage', label: 'Usage and timing' },
  { id: 'diff', label: 'Changes since the last request' },
]

const RUN_SECTION_LABELS: Readonly<Record<RunSection, string>> = {
  facts: 'Who and when',
  waiting: 'Waiting for an answer',
  time: 'Time',
  cost: 'Cost',
}

export type OutlineNode =
  | {
      readonly kind: 'conversation'
      readonly id: string
      readonly depth: 0
      readonly children: readonly OutlineNode[]
    }
  | {
      /** A run, at the top or beneath a tool call or a step. */
      readonly kind: 'run'
      readonly id: string
      readonly depth: number
      readonly runId: string
      /** Absent when the server sent no report for the run. */
      readonly row?: TraceRow
      /** The time axis of the top run, which every bar beneath it shares. */
      readonly axis?: Axis
      readonly children: readonly OutlineNode[]
    }
  | {
      /** A step's model call. */
      readonly kind: 'model'
      readonly id: string
      readonly depth: number
      readonly runId: string
      readonly stepIndex: number
      readonly row?: TraceRow
      readonly axis?: Axis
      readonly children: readonly OutlineNode[]
    }
  | {
      readonly kind: 'tool'
      readonly id: string
      readonly depth: number
      readonly toolCallId: string
      readonly row?: TraceRow
      readonly axis?: Axis
      readonly children: readonly OutlineNode[]
    }
  | {
      /** A trace row whose detail is a body of its own: a check, an outside call, a cancelled request. */
      readonly kind: 'guardrail' | 'record' | 'cancelled'
      /** A check's place among the checks that read its step. */
      readonly checkAt?: number
      readonly id: string
      readonly depth: number
      readonly row: TraceRow
      readonly axis: Axis
      readonly children: readonly OutlineNode[]
    }
  | {
      readonly kind: 'call-section'
      readonly id: string
      readonly depth: number
      readonly runId: string
      readonly stepIndex: number
      readonly section: CallSection
      readonly label: string
      readonly children: readonly OutlineNode[]
    }
  | {
      /** A tool call's ids, events and settings, right after its arguments and result. */
      readonly kind: 'tool-details'
      readonly id: string
      readonly depth: number
      readonly toolCallId: string
      readonly children: readonly OutlineNode[]
    }
  | {
      readonly kind: 'run-section'
      readonly id: string
      readonly depth: number
      readonly runId: string
      readonly section: RunSection
      readonly label: string
      readonly children: readonly OutlineNode[]
    }

export interface Axis {
  readonly startTs: number
  readonly endTs: number
}

export interface Outline {
  readonly roots: readonly OutlineNode[]
  readonly byId: ReadonlyMap<string, OutlineNode>
  /** Each row's parent, by id. A top row has none. */
  readonly parentOf: ReadonlyMap<string, string>
}

const enc = encodeURIComponent

export const CONVERSATION_ROW = 'conversation'

export function runRowId(runId: string): string {
  return `run:${enc(runId)}`
}

export function callRowId(runId: string, stepIndex: number): string {
  return `call:${enc(runId)}:${stepIndex}`
}

export function toolRowId(toolCallId: string): string {
  return `tool:${enc(toolCallId)}`
}

export function recordRowId(recordId: string): string {
  return `record:${enc(recordId)}`
}

/** What a section of an earlier version of this screen is shown under now, by its old id's end. */
const MOVED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  call: { '/timing': '/usage' },
  tool: { '/input': '', '/output': '', '/timing': '/details' },
  run: { '/deviations': '', '/check': '', '/scores': '', '/try': '', '/about': '/facts' },
}

/**
 * The id of the row that shows what `id` named in a saved link. An id this
 * version still uses comes back as it is.
 */
export function currentRowId(id: string): string {
  const colon = id.indexOf(':')
  const kind = id.slice(0, colon)
  if (kind === 'before') return `call${id.slice(colon)}`
  const slash = id.lastIndexOf('/')
  if (slash < 0) return id
  const moved = MOVED[kind]?.[id.slice(slash)]
  return moved === undefined ? id : `${id.slice(0, slash)}${moved}`
}

/** The row a thing opens in the outline. A message has none: it opens in the chat. */
export function rowOfThing(thing: Thing): string | undefined {
  if (thing.kind === 'conversation') return CONVERSATION_ROW
  if (thing.kind === 'run') return runRowId(thing.runId)
  if (thing.kind === 'call') {
    const step = callRowId(thing.runId, thing.stepIndex)
    return thing.section === undefined ? step : `${step}/${thing.section}`
  }
  if (thing.kind === 'tool') return toolRowId(thing.toolCallId)
  return undefined
}

/** A step the chat knows of, for a run the server sent no report for. */
export interface BareStep {
  readonly stepIndex: number
}

/** A run on the path, in the order the chat shows it. */
export interface OutlineRun {
  readonly runId: string
  /** The run's report, when the server sent one. */
  readonly report?: RunReport
  /** The steps the chat saw, used only when there is no report. */
  readonly steps: readonly BareStep[]
  /** The tool calls the chat saw, used only when there is no report. */
  readonly toolCallIds: readonly string[]
}

export function buildOutline(input: {
  /** Whether the server sent the conversation's totals. */
  readonly conversation: boolean
  readonly runs: readonly OutlineRun[]
}): Outline {
  const byId = new Map<string, OutlineNode>()
  const parentOf = new Map<string, string>()
  const roots: OutlineNode[] = []

  const index = (node: OutlineNode, parent: string | undefined): void => {
    byId.set(node.id, node)
    if (parent !== undefined) parentOf.set(node.id, parent)
    for (const child of node.children) index(child, node.id)
  }

  if (input.conversation)
    roots.push({ kind: 'conversation', id: CONVERSATION_ROW, depth: 0, children: [] })
  let first = true
  for (const run of input.runs) {
    // A run beneath another already sits under the row that started it.
    if (byId.has(runRowId(run.runId))) continue
    const built =
      run.report === undefined ? bareRun(run) : reportedRun(run.report, 0, `run`, undefined)
    const node: OutlineNode = first ? withoutFirstDiff(built) : built
    first &&= node === built
    roots.push(node)
    index(node, undefined)
  }
  for (const root of roots) if (!byId.has(root.id)) index(root, undefined)
  return { roots, byId, parentOf }
}

/**
 * A run without the last section of its first model call, which compares a
 * request with the one before it. The conversation's first request has none.
 */
function withoutFirstDiff(run: OutlineNode): OutlineNode {
  const at = run.children.findIndex((child) => child.kind === 'model')
  if (at < 0) return run
  return {
    ...run,
    children: run.children.map((child, index) =>
      index === at
        ? {
            ...child,
            children: child.children.filter(
              (each) => each.kind !== 'call-section' || each.section !== 'diff',
            ),
          }
        : child,
    ),
  }
}

function runSection(
  runId: string,
  parent: string,
  depth: number,
  section: RunSection,
): OutlineNode {
  return {
    kind: 'run-section',
    id: `${parent}/${section}`,
    depth,
    runId,
    section,
    label: RUN_SECTION_LABELS[section],
    children: [],
  }
}

/**
 * What is true of a run as a whole: a line each for who and when, the time and
 * the cost. Before them is the row that asks for an answer, when the run waits
 * for one.
 */
function runTail(runId: string, parent: string, depth: number, waiting: boolean): OutlineNode[] {
  const sections: readonly RunSection[] = ['facts', 'time', 'cost']
  return (waiting ? ['waiting' as const, ...sections] : sections).map((section) =>
    runSection(runId, parent, depth, section),
  )
}

function callSections(runId: string, stepIndex: number, parent: string, depth: number) {
  return CALL_SECTIONS.map(
    (section): OutlineNode => ({
      kind: 'call-section',
      id: `${parent}/${section.id}`,
      depth,
      runId,
      stepIndex,
      section: section.id,
      label: section.label,
      children: [],
    }),
  )
}

function toolDetails(toolCallId: string, parent: string, depth: number): OutlineNode {
  return { kind: 'tool-details', id: `${parent}/details`, depth, toolCallId, children: [] }
}

/** A run the server sent no report for: the steps and tool calls the chat saw, without figures. */
function bareRun(run: OutlineRun): OutlineNode {
  const id = runRowId(run.runId)
  return {
    kind: 'run',
    id,
    depth: 0,
    runId: run.runId,
    children: [
      ...run.steps.map((step): OutlineNode => {
        const callId = callRowId(run.runId, step.stepIndex)
        return {
          kind: 'model',
          id: callId,
          depth: 1,
          runId: run.runId,
          stepIndex: step.stepIndex,
          children: callSections(run.runId, step.stepIndex, callId, 2),
        }
      }),
      ...run.toolCallIds.map((toolCallId): OutlineNode => {
        const toolId = toolRowId(toolCallId)
        return {
          kind: 'tool',
          id: toolId,
          depth: 1,
          toolCallId,
          children: [toolDetails(toolCallId, toolId, 2)],
        }
      }),
      ...runTail(run.runId, id, 1, false),
    ],
  }
}

/**
 * A run read from its report. Its trace rows come flat, each with how far in
 * it sits, so a row's children are the rows after it that sit one further in.
 */
function reportedRun(
  report: RunReport,
  depth: number,
  name: string,
  axis: Axis | undefined,
): OutlineNode {
  const trace = buildTrace(report)
  const ownAxis = axis ?? { startTs: trace.startTs, endTs: trace.endTs }
  const runId = String(report.runId)
  const id = runRowId(runId)
  const children = nest(trace.rows, 0, trace.rows.length, depth + 1, ownAxis)
  return {
    kind: 'run',
    id,
    depth,
    runId,
    row: runRow(report, depth, name),
    axis: ownAxis,
    children: [
      ...children,
      ...runTail(runId, id, depth + 1, report.waitingOnToolCallId !== undefined),
    ],
  }
}

/** The rows from `from` to `to` that sit at the first one's depth, each with the rows beneath it. */
function nest(
  rows: readonly TraceRow[],
  from: number,
  to: number,
  depth: number,
  axis: Axis,
): OutlineNode[] {
  const out: OutlineNode[] = []
  let at = from
  let checks = 0
  const checksOfStep = new Map<number | undefined, number>()
  while (at < to) {
    const row = rows[at]
    if (row === undefined) break
    let end = at + 1
    while (end < to && (rows[end]?.depth ?? 0) > row.depth) end += 1
    const beneath = (): OutlineNode[] => nest(rows, at + 1, end, depth + 1, axis)
    switch (row.kind) {
      case 'model': {
        const stepIndex = row.stepIndex ?? 0
        const id = callRowId(row.runId, stepIndex)
        out.push({
          kind: 'model',
          id,
          depth,
          runId: row.runId,
          stepIndex,
          row,
          axis,
          children: [...callSections(row.runId, stepIndex, id, depth + 1), ...beneath()],
        })
        break
      }
      case 'tool': {
        const toolCallId = row.thing?.kind === 'tool' ? row.thing.toolCallId : row.name
        const id = toolRowId(toolCallId)
        out.push({
          kind: 'tool',
          id,
          depth,
          toolCallId,
          row,
          axis,
          // Before the outside calls and runs beneath, so it reads as this
          // tool call's own and not as the last of theirs.
          children: [toolDetails(toolCallId, id, depth + 1), ...beneath()],
        })
        break
      }
      case 'run': {
        // A run beneath: its own rows follow it in the flat list, so they
        // are nested here rather than read from its report a second time.
        const id = runRowId(row.runId)
        out.push({
          kind: 'run',
          id,
          depth,
          runId: row.runId,
          row: { ...row, depth },
          axis,
          children: [...beneath(), ...runTail(row.runId, id, depth + 1, false)],
        })
        break
      }
      case 'record':
        out.push({
          kind: 'record',
          id: recordRowId(row.recordId ?? row.name),
          depth,
          row,
          axis,
          children: beneath(),
        })
        break
      case 'guardrail':
        checks += 1
        checksOfStep.set(row.stepIndex, (checksOfStep.get(row.stepIndex) ?? -1) + 1)
        out.push({
          kind: 'guardrail',
          checkAt: checksOfStep.get(row.stepIndex) ?? 0,
          id: `check:${enc(row.runId)}:${row.stepIndex ?? ''}:${checks}`,
          depth,
          row,
          axis,
          children: beneath(),
        })
        break
      case 'cancelled':
        out.push({
          kind: 'cancelled',
          id: `cancelled:${enc(row.runId)}`,
          depth,
          row,
          axis,
          children: beneath(),
        })
        break
    }
    at = end
  }
  return out
}

/** The ids from the top row down to the one asked for, both ends included. Empty when the row is not in the outline. */
export function pathTo(outline: Outline, id: string): readonly string[] {
  if (!outline.byId.has(id)) return []
  const path = [id]
  let at = outline.parentOf.get(id)
  while (at !== undefined) {
    path.unshift(at)
    at = outline.parentOf.get(at)
  }
  return path
}

/** The rows on screen, top to bottom, given which rows are open. */
export function visibleRows(outline: Outline, open: ReadonlySet<string>): readonly OutlineNode[] {
  const out: OutlineNode[] = []
  const walk = (nodes: readonly OutlineNode[]): void => {
    for (const node of nodes) {
      out.push(node)
      if (open.has(node.id)) walk(node.children)
    }
  }
  walk(outline.roots)
  return out
}

/** The row and every row under it, for a reader who opens all of it at once. */
export function openAllUnder(outline: Outline, id: string): readonly string[] {
  const node = outline.byId.get(id)
  if (node === undefined) return []
  const out: string[] = []
  const walk = (at: OutlineNode): void => {
    out.push(at.id)
    for (const child of at.children) walk(child)
  }
  walk(node)
  return out
}

/** The thing the chat marks for a row: the tool call, step or run that holds it. */
export function thingOfRow(outline: Outline, id: string): Thing | undefined {
  for (const at of pathTo(outline, id).toReversed()) {
    const node = outline.byId.get(at)
    if (node === undefined) continue
    if (node.kind === 'tool') return { kind: 'tool', toolCallId: node.toolCallId }
    if (node.kind === 'model') return { kind: 'call', runId: node.runId, stepIndex: node.stepIndex }
    if (node.kind === 'run') return { kind: 'run', runId: node.runId }
    if (node.kind === 'conversation') return { kind: 'conversation' }
  }
  return undefined
}
