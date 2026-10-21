/**
 * What the world looked like as of one event.
 *
 * Each of these folds the events up to and including the selected one — no
 * further — so the answer is what a reader would have seen at that moment,
 * not what turned out to be true later. They run over the events of the path
 * on screen, so a branch nobody is looking at never enters the count.
 */

import type { ConversationTreeView } from '@rrharvey/whorl-devtools'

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
  readonly stepIndex?: number | undefined
  /** How long the call this event ends took, as the trace measured it. */
  readonly durationMs?: number | undefined
  readonly payload: unknown
}

/**
 * Sums over a stretch of events. Every field counts only what was recorded, so
 * a figure the log never carried reads as nothing rather than as zero.
 */
export interface Totals {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly modelCalls: number
  readonly toolCalls: number
  readonly messages: number
  /** Time the model was answering: request away to response back. */
  readonly modelMs: number
  readonly slowestModelMs: number
  /** How long the first piece of an answer took to arrive, averaged over the
   *  calls that recorded it. Absent when no call did. */
  readonly firstTokenMs?: number
  readonly toolMs: number
  readonly slowestToolMs: number
  /** Wall clock from the first event counted to the last. */
  readonly elapsedMs: number
}

export interface Spend {
  /** The whole path up to here. */
  readonly conversation: Totals
  /** Only the run the selected event belongs to. Absent when it belongs to none. */
  readonly run?: Totals
  readonly runId?: string
}

/** What one stretch is adding up as the fold walks it. */
interface Tally {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  modelCalls: number
  toolCalls: number
  messages: number
  modelMs: number
  slowestModelMs: number
  firstTokenMs: number
  firstTokenCalls: number
  toolMs: number
  slowestToolMs: number
  firstTs: number | undefined
  lastTs: number
}

function tally(): Tally {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    modelCalls: 0,
    toolCalls: 0,
    messages: 0,
    modelMs: 0,
    slowestModelMs: 0,
    firstTokenMs: 0,
    firstTokenCalls: 0,
    toolMs: 0,
    slowestToolMs: 0,
    firstTs: undefined,
    lastTs: 0,
  }
}

function add(into: Tally, event: FoldEvent): void {
  into.firstTs ??= event.ts
  into.lastTs = event.ts

  if (event.type === 'message.appended') into.messages += 1
  if (event.type === 'model.request.started') into.modelCalls += 1
  if (event.type === 'tool.call.started') into.toolCalls += 1

  if (event.type === 'tool.call.completed' || event.type === 'tool.call.failed') {
    // The tool's own record of how long it ran, which the trace also stamps.
    const ran = count(read(event.payload)['durationMs']) ?? event.durationMs ?? 0
    into.toolMs += ran
    into.slowestToolMs = Math.max(into.slowestToolMs, ran)
  }

  if (event.type !== 'model.response.completed' && event.type !== 'model.response.failed') return

  const usage = normalized(event.payload)
  into.inputTokens += usage.inputTokens ?? 0
  into.outputTokens += usage.outputTokens ?? 0
  into.cachedTokens += usage.cacheReadTokens ?? 0

  // The trace measures this from the request that opened the call.
  const took = event.durationMs ?? 0
  into.modelMs += took
  into.slowestModelMs = Math.max(into.slowestModelMs, took)

  // `firstTokenAt` is a clock reading, so it only means anything against the
  // moment the request left — which is this event, less how long it took.
  const firstToken = count(read(event.payload)['firstTokenAt'])
  if (firstToken !== undefined && event.durationMs !== undefined) {
    into.firstTokenMs += firstToken - (event.ts - event.durationMs)
    into.firstTokenCalls += 1
  }
}

function totals(from: Tally): Totals {
  return {
    inputTokens: from.inputTokens,
    outputTokens: from.outputTokens,
    cachedTokens: from.cachedTokens,
    modelCalls: from.modelCalls,
    toolCalls: from.toolCalls,
    messages: from.messages,
    modelMs: from.modelMs,
    slowestModelMs: from.slowestModelMs,
    ...(from.firstTokenCalls === 0
      ? {}
      : { firstTokenMs: Math.round(from.firstTokenMs / from.firstTokenCalls) }),
    toolMs: from.toolMs,
    slowestToolMs: from.slowestToolMs,
    elapsedMs: from.firstTs === undefined ? 0 : from.lastTs - from.firstTs,
  }
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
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

/** Tokens, time and calls, counted twice: this run so far, and the path so far. */
export function spendUpTo(events: readonly FoldEvent[], index: number): Spend {
  const selected = events[index]
  const runId = selected?.runId ?? selected?.causedByRunId
  const conversation = tally()
  const run = tally()
  for (const event of events.slice(0, index + 1)) {
    add(conversation, event)
    if (runId !== undefined && (event.runId ?? event.causedByRunId) === runId) add(run, event)
  }
  return {
    conversation: totals(conversation),
    ...(runId === undefined ? {} : { run: totals(run), runId }),
  }
}

/** One model call, timed and counted on its own rather than rolled up. */
export interface ModelCall {
  readonly model?: string
  /** Request away to response back. */
  readonly tookMs?: number
  /** Request away to the first piece of the answer. */
  readonly firstTokenMs?: number
  /** First piece to last — the part that arrived a bit at a time. */
  readonly streamedMs?: number
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cachedTokens?: number
  readonly stopReason?: string
  readonly pieces?: number
  readonly failed: boolean
  /** The call is the selected event itself, rather than one found near it. */
  readonly isSelected: boolean
}

function isResponse(event: FoldEvent): boolean {
  return event.type === 'model.response.completed' || event.type === 'model.response.failed'
}

/** Same run, same step — near enough to be the same call. */
function sameStep(a: FoldEvent, b: FoldEvent): boolean {
  return a.runId === b.runId && a.stepIndex === b.stepIndex
}

/**
 * The model call the selected event is about: itself when a response was
 * selected, otherwise the call in the same step — the one already answered if
 * there is one, or the one still in flight.
 */
export function callUpTo(events: readonly FoldEvent[], index: number): ModelCall | undefined {
  const selected = events[index]
  if (selected === undefined) return undefined

  let at = isResponse(selected) ? index : -1
  if (at < 0 && selected.runId !== undefined) {
    for (let back = index - 1; back >= 0 && at < 0; back -= 1) {
      const event = events[back]
      if (event !== undefined && isResponse(event) && sameStep(event, selected)) at = back
    }
    for (let on = index + 1; on < events.length && at < 0; on += 1) {
      const event = events[on]
      if (event !== undefined && isResponse(event) && sameStep(event, selected)) at = on
    }
  }
  const response = at < 0 ? undefined : events[at]
  if (response === undefined) return undefined

  // The request that opened it, for the model it named and the moment it left.
  let request: FoldEvent | undefined
  for (let back = at - 1; back >= 0 && request === undefined; back -= 1) {
    const event = events[back]
    if (event?.type === 'model.request.started' && sameStep(event, response)) request = event
  }

  const payload = read(response.payload)
  const usage = normalized(response.payload)
  const took = response.durationMs
  const sentAt = request?.ts ?? (took === undefined ? undefined : response.ts - took)
  const firstToken = count(payload['firstTokenAt'])
  const lastToken = count(payload['lastTokenAt'])

  return {
    ...kept('model', text(read(request?.payload)['model'])),
    ...kept('tookMs', took),
    ...kept(
      'firstTokenMs',
      firstToken === undefined || sentAt === undefined ? undefined : firstToken - sentAt,
    ),
    ...kept(
      'streamedMs',
      firstToken === undefined || lastToken === undefined ? undefined : lastToken - firstToken,
    ),
    ...kept('inputTokens', usage.inputTokens),
    ...kept('outputTokens', usage.outputTokens),
    ...kept('cachedTokens', usage.cacheReadTokens),
    ...kept('stopReason', text(payload['stopReason'])),
    ...kept('pieces', count(payload['deltaCount'])),
    failed: response.type === 'model.response.failed',
    isSelected: at === index,
  }
}

/** Leaves a field out altogether when the record did not carry it. */
function kept<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value }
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
 * A JSON body the log keeps as one part: what a model call sent, what it got
 * back, or a tool's detail.
 */
export type LoggedBody =
  | { readonly kind: 'text'; readonly mediaType: string; readonly text: string }
  /** Too big to sit in an event, so it is read from the conversation's blob store. */
  | {
      readonly kind: 'blob'
      readonly mediaType: string
      readonly uri: string
      readonly bytes: number
    }

/**
 * What a model call made outside the conversation's own turns was sent, as the
 * meter wrote it down.
 *
 * That call runs in a run of its own and reads nothing from the conversation, so
 * the conversation above it is not what the model saw. The request body is.
 */
export interface ToolCallContext {
  /** A tool's call, or a standalone call a host made outside any turn. */
  readonly origin: 'tool' | 'call'
  readonly model?: string
  readonly providerId?: string
  /**
   * Absent when no request was recorded at or before the selected event: the run
   * had not sent one yet, or it was written before the meter kept request bodies.
   */
  readonly request?: LoggedBody
  /**
   * What the call got back, once its response is written at or before the
   * selected event. Absent before that, for a call that failed, and for one
   * written before the meter kept response bodies.
   */
  readonly response?: LoggedBody
  /** What the caller said the call was for, such as `summarize`, when it said. */
  readonly purpose?: string
}

/**
 * The request a model call outside the loop sent, for an event in that call's
 * run.
 *
 * Such a run has model requests and never a `context.assembled`, which every run
 * that reads the conversation writes. Absent for any other run, and for an event
 * outside every run.
 */
export function toolCallContextUpTo(
  events: readonly FoldEvent[],
  index: number,
): ToolCallContext | undefined {
  const runId = events[index]?.runId
  if (runId === undefined) return undefined
  const inRun = events.filter((event) => event.runId === runId)
  const isOutsideTheLoop =
    inRun.some((event) => event.type === 'model.request.started') &&
    !inRun.some((event) => event.type === 'context.assembled')
  if (!isOutsideTheLoop) return undefined

  const started = inRun.find((event) => event.type === 'run.started')
  const origin = text(read(started?.payload)['runKind']) === 'call' ? 'call' : 'tool'
  const upToHere = events.slice(0, index + 1).filter((event) => event.runId === runId)
  const at = upToHere.findLastIndex((event) => event.type === 'model.request.started')
  const sent = upToHere[at]
  const fields = read(sent?.payload)
  // The response in the same step as that request. A run with three calls has
  // three of each, and only this pairing shows the answer to the question shown.
  const answered =
    sent === undefined
      ? undefined
      : upToHere
          .slice(at + 1)
          .find((event) => event.type === 'model.response.completed' && sameStep(event, sent))
  return {
    origin,
    ...kept('model', text(fields['model'])),
    ...kept('providerId', text(fields['providerId'])),
    ...kept('purpose', text(fields['purpose'])),
    ...kept('request', loggedBody(read(fields['request']))),
    ...kept('response', loggedBody(read(read(answered?.payload)['response']))),
  }
}

/**
 * The detail a tool recorded beside its result, when the selected event is a
 * `tool.call.completed` that carries one. The model never read it. It is what
 * the tool kept about how it got to its answer.
 */
export function toolDetail(event: FoldEvent): LoggedBody | undefined {
  if (event.type !== 'tool.call.completed') return undefined
  return loggedBody(read(read(event.payload)['detail']))
}

/** The recorded part, as something a view can show or fetch. */
function loggedBody(part: Record<string, unknown>): LoggedBody | undefined {
  const mediaType = text(part['mediaType']) ?? 'text/plain'
  if (part['kind'] === 'inline') {
    const data = text(part['data'])
    return data === undefined ? undefined : { kind: 'text', mediaType, text: data }
  }
  const uri = text(part['uri'])
  const bytes = count(part['bytes'])
  if (part['kind'] === 'ref' && uri !== undefined && bytes !== undefined) {
    return { kind: 'blob', mediaType, uri, bytes }
  }
  return undefined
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
