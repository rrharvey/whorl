/**
 * What the world looked like as of one event.
 *
 * Each of these folds the events up to and including the selected one — no
 * further — so the answer is what a reader would have seen at that moment,
 * not what turned out to be true later. They run over the events of the path
 * on screen, so a branch nobody is looking at never enters the count.
 */

import type { ConversationTreeView } from '@rharvey/whorl-devtools'

type Node = ConversationTreeView['nodes'][number]

/**
 * What a fold needs off an event. Written structurally rather than as the
 * recorded type, so these run over anything shaped like the record.
 */
export interface FoldEvent {
  readonly ts: number
  readonly type: string
  readonly runId?: string | undefined
  readonly causedByRunId?: string | undefined
  readonly toolCallId?: string | undefined
  readonly name?: string | undefined
  readonly nodeId?: string | undefined
  readonly payload: unknown
}

/** Sums over a stretch of events. Every field counts only what was recorded. */
export interface Totals {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly modelCalls: number
  readonly toolCalls: number
  readonly messages: number
}

export interface Spend {
  /** The whole path up to here. */
  readonly conversation: Totals
  /** Only the run the selected event belongs to. Absent when it belongs to none. */
  readonly run?: Totals
  readonly runId?: string
}

const EMPTY: Totals = {
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  modelCalls: 0,
  toolCalls: 0,
  messages: 0,
}

function add(totals: Totals, event: FoldEvent): Totals {
  if (event.type === 'message.appended') return { ...totals, messages: totals.messages + 1 }
  if (event.type === 'model.request.started') {
    return { ...totals, modelCalls: totals.modelCalls + 1 }
  }
  if (event.type === 'tool.call.started') return { ...totals, toolCalls: totals.toolCalls + 1 }
  if (event.type !== 'model.response.completed' && event.type !== 'model.response.failed') {
    return totals
  }
  const usage = normalized(event.payload)
  return {
    ...totals,
    inputTokens: totals.inputTokens + (usage.inputTokens ?? 0),
    outputTokens: totals.outputTokens + (usage.outputTokens ?? 0),
    cachedTokens: totals.cachedTokens + (usage.cacheReadTokens ?? 0),
  }
}

function normalized(payload: unknown): {
  inputTokens: number | undefined
  outputTokens: number | undefined
  cacheReadTokens: number | undefined
} {
  const usage = read(read(payload)['usage'])['normalized']
  const counts = read(usage)
  const pick = (key: string): number | undefined =>
    typeof counts[key] === 'number' ? counts[key] : undefined
  return {
    inputTokens: pick('inputTokens'),
    outputTokens: pick('outputTokens'),
    cacheReadTokens: pick('cacheReadTokens'),
  }
}

/** A payload read as a bag of fields, whatever it turns out to hold. */
function read(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const fields: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) fields[key] = entry
  return fields
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** Tokens and calls, counted twice: this run so far, and the path so far. */
export function spendUpTo(events: readonly FoldEvent[], index: number): Spend {
  const selected = events[index]
  const runId = selected?.runId ?? selected?.causedByRunId
  let conversation = EMPTY
  let run = EMPTY
  for (const event of events.slice(0, index + 1)) {
    conversation = add(conversation, event)
    if (runId !== undefined && (event.runId ?? event.causedByRunId) === runId) {
      run = add(run, event)
    }
  }
  return { conversation, ...(runId === undefined ? {} : { run, runId }) }
}

/** Something started that nothing has finished yet, as of the selected event. */
export interface Outstanding {
  readonly kind: 'tool call' | 'run'
  readonly name: string
  readonly runId?: string
  /** How long it had been waiting when the selected event was written. */
  readonly waitingMs: number
}

/** Tool calls with no answer yet, and runs with no ending yet. */
export function openUpTo(events: readonly FoldEvent[], index: number): Outstanding[] {
  const now = events[index]?.ts ?? 0
  const tools = new Map<string, { name: string; ts: number; runId?: string }>()
  const runs = new Map<string, number>()

  for (const event of events.slice(0, index + 1)) {
    if (event.type === 'run.started' && event.runId !== undefined) runs.set(event.runId, event.ts)
    if (
      event.runId !== undefined &&
      (event.type === 'run.completed' ||
        event.type === 'run.failed' ||
        event.type === 'run.cancelled')
    ) {
      runs.delete(event.runId)
    }
    if (event.toolCallId === undefined) continue
    if (event.type === 'tool.call.requested') {
      tools.set(event.toolCallId, {
        name: event.name ?? 'a tool',
        ts: event.ts,
        ...(event.runId === undefined ? {} : { runId: event.runId }),
      })
    }
    if (
      event.type === 'tool.call.completed' ||
      event.type === 'tool.call.failed' ||
      event.type === 'tool.call.denied' ||
      event.type === 'tool.call.expired'
    ) {
      tools.delete(event.toolCallId)
    }
  }

  const open: Outstanding[] = []
  for (const [, call] of tools) {
    open.push({
      kind: 'tool call',
      name: call.name,
      ...(call.runId === undefined ? {} : { runId: call.runId }),
      waitingMs: now - call.ts,
    })
  }
  for (const [runId, ts] of runs) {
    open.push({ kind: 'run', name: runId, runId, waitingMs: now - ts })
  }
  return open
}

/** One message in the context, as the model would have been handed it. */
export interface ContextMessage {
  readonly nodeId: string
  readonly role: string
  readonly node: Node
}

export interface Context {
  /** The last one a step stated. Absent when no step up to here stated one. */
  readonly systemPrompt?: string
  readonly model?: string
  readonly messages: readonly ContextMessage[]
}

/**
 * The conversation as it stood: every message from the root down to the last
 * one appended at or before the selected event, in the order the model reads
 * them.
 */
export function contextUpTo(
  events: readonly FoldEvent[],
  index: number,
  nodes: readonly Node[],
): Context {
  const byId = new Map(nodes.map((node) => [node.nodeId, node] as const))
  let head: string | undefined
  let systemPrompt: string | undefined
  let model: string | undefined

  for (const event of events.slice(0, index + 1)) {
    if (event.type === 'message.appended' && event.nodeId !== undefined) head = event.nodeId
    if (event.type === 'path.moved') head = text(read(event.payload)['toNodeId']) ?? head
    if (event.type !== 'context.assembled') continue
    model = text(read(event.payload)['model']) ?? model
    // A step that only pointed back at the prompt leaves the last one standing.
    systemPrompt = text(read(read(event.payload)['systemPrompt'])['value']) ?? systemPrompt
  }

  const messages: ContextMessage[] = []
  let walk = head === undefined ? undefined : byId.get(head)
  while (walk !== undefined) {
    messages.unshift({ nodeId: walk.nodeId, role: walk.role, node: walk })
    walk = walk.parentNodeId === undefined ? undefined : byId.get(walk.parentNodeId)
  }

  return {
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    ...(model === undefined ? {} : { model }),
    messages,
  }
}

export interface Position {
  /** Why the branch being followed was cut. Absent on the conversation's first line. */
  readonly branchReason?: string
  /** The message the conversation stood at, as of the selected event. */
  readonly headNodeId?: string
  /** How many messages the path holds up to here, and in total on this path. */
  readonly messagesSoFar: number
  readonly messagesOnPath: number
  /** Splits further down the path on screen. */
  readonly forksAhead: number
}

/**
 * Where the selected event sits on the path being followed: which branch, how
 * far along, and how many splits are still to come.
 */
export function positionUpTo(
  events: readonly FoldEvent[],
  index: number,
  nodes: readonly Node[],
  branchReason: string | undefined,
  forksAhead: number,
): Position {
  const context = contextUpTo(events, index, nodes)
  const head = context.messages.at(-1)
  const onPath = events.filter((event) => event.type === 'message.appended').length

  return {
    ...(branchReason === undefined ? {} : { branchReason }),
    ...(head === undefined ? {} : { headNodeId: head.nodeId }),
    messagesSoFar: context.messages.length,
    messagesOnPath: onPath,
    forksAhead,
  }
}
