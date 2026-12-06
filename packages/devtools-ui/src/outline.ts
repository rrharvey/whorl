/**
 * The inspector's outline: every run of the conversation as a tree a reader
 * opens one row at a time.
 *
 * A run holds its steps and tool calls in the order they happened, and then the
 * rows about the run as a whole. A step holds its model call's sections, a tool
 * call holds its own sections and the work it started, such as host records and
 * runs beneath. Each row has an id that names it on every rebuild, so a row
 * stays open when a new event arrives and a link can name it.
 *
 * Ids are written as the kind, then the encoded ids, with `:` between them. A
 * section adds `/` and its name to its parent's id.
 */

import type { RunReport } from '@rrharvey/whorl-devtools'
import type { Thing } from './chat.js'
import { buildTrace, runRow, type TraceRow } from './trace.js'

export type CallSection = 'request' | 'response' | 'usage' | 'timing' | 'diff'
export type ToolSection = 'input' | 'output' | 'timing'
export type RunSection =
  | 'facts'
  | 'waiting'
  | 'time'
  | 'cost'
  | 'deviations'
  | 'check'
  | 'scores'
  | 'try'

export const CALL_SECTIONS: readonly { readonly id: CallSection; readonly label: string }[] = [
  { id: 'request', label: 'Request' },
  { id: 'response', label: 'Response' },
  { id: 'usage', label: 'Usage' },
  { id: 'timing', label: 'Timing' },
  { id: 'diff', label: 'Diff' },
]

export const TOOL_SECTIONS: readonly { readonly id: ToolSection; readonly label: string }[] = [
  { id: 'input', label: 'Input' },
  { id: 'output', label: 'Output' },
  { id: 'timing', label: 'Timing' },
]

const RUN_SECTION_LABELS: Readonly<Record<RunSection, string>> = {
  facts: 'start and end',
  waiting: 'waiting on',
  time: 'time',
  cost: 'cost',
  deviations: 'deviations',
  check: 'context check',
  scores: 'scores',
  try: 'try again',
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
      /** A step's model call, or the work around one: its reply checks and the work before its request. */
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
      /** A trace row whose detail is a body of its own: a check, the work before a request, a host record, a cancelled request. */
      readonly kind: 'guardrail' | 'before' | 'record' | 'cancelled'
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
      readonly kind: 'tool-section'
      readonly id: string
      readonly depth: number
      readonly toolCallId: string
      readonly section: ToolSection
      readonly label: string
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
  for (const run of input.runs) {
    // A run beneath another already sits under the row that started it.
    if (byId.has(runRowId(run.runId))) continue
    const node =
      run.report === undefined ? bareRun(run) : reportedRun(run.report, 0, `run`, undefined)
    roots.push(node)
    index(node, undefined)
  }
  for (const root of roots) if (!byId.has(root.id)) index(root, undefined)
  return { roots, byId, parentOf }
}

function runSections(
  runId: string,
  parent: string,
  depth: number,
  waiting: boolean,
): OutlineNode[] {
  const keys: RunSection[] = [
    'facts',
    ...(waiting ? (['waiting'] as const) : []),
    'time',
    'cost',
    'deviations',
    'check',
    'scores',
    'try',
  ]
  return keys.map((section) => ({
    kind: 'run-section',
    id: `${parent}/${section}`,
    depth,
    runId,
    section,
    label: RUN_SECTION_LABELS[section],
    children: [],
  }))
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

function toolSections(toolCallId: string, parent: string, depth: number) {
  return TOOL_SECTIONS.map(
    (section): OutlineNode => ({
      kind: 'tool-section',
      id: `${parent}/${section.id}`,
      depth,
      toolCallId,
      section: section.id,
      label: section.label,
      children: [],
    }),
  )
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
          children: toolSections(toolCallId, toolId, 2),
        }
      }),
      ...runSections(run.runId, id, 1, false),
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
      ...runSections(runId, id, depth + 1, report.waitingOnToolCallId !== undefined),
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
          children: [...toolSections(toolCallId, id, depth + 1), ...beneath()],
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
          children: [...beneath(), ...runSections(row.runId, id, depth + 1, false)],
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
        out.push({
          kind: 'guardrail',
          id: `check:${enc(row.runId)}:${row.stepIndex ?? ''}:${checks}`,
          depth,
          row,
          axis,
          children: beneath(),
        })
        break
      case 'before':
        out.push({
          kind: 'before',
          id: `before:${enc(row.runId)}:${row.stepIndex ?? ''}`,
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
