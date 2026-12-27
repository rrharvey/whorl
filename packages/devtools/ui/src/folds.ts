/**
 * What the world looked like as of one event.
 *
 * Each of these folds the events up to and including the selected one — no
 * further — so the answer is what a reader would have seen at that moment,
 * not what turned out to be true later. They run over the events of the path
 * on screen, so a branch nobody is looking at never enters the count.
 */

import type { ConversationTreeView } from '../../dist/advanced.js'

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

/** One message in the context, as the model would have been handed it. */
export interface ContextMessage {
  readonly nodeId: string
  readonly role: string
  readonly node: Node
}

/** One tool the model was offered: what the request told it about the tool. */
export interface ContextTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: unknown
  /** Set when the provider had to match every call's arguments to `inputSchema`. */
  readonly strict?: true
}

export interface Context {
  /** The last one a step stated. Absent when no step up to here stated one. */
  readonly systemPrompt?: string
  /** The last tools a step stated, the same way. Absent when no step up to here offered any. */
  readonly tools?: readonly ContextTool[]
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
  let tools: readonly ContextTool[] | undefined
  let model: string | undefined

  for (const event of events.slice(0, index + 1)) {
    if (event.type === 'message.appended' && event.nodeId !== undefined) head = event.nodeId
    if (event.type === 'path.moved') head = text(read(event.payload)['toNodeId']) ?? head
    if (event.type !== 'context.assembled') continue
    model = text(read(event.payload)['model']) ?? model
    // A step that only pointed back at the prompt leaves the last one standing.
    systemPrompt = text(read(read(event.payload)['systemPrompt'])['value']) ?? systemPrompt
    // Tools are restated the same way, so a pointer back keeps the last list too.
    tools = offered(read(read(event.payload)['tools'])['value']) ?? tools
  }

  const messages: ContextMessage[] = []
  let walk = head === undefined ? undefined : byId.get(head)
  while (walk !== undefined) {
    messages.unshift({ nodeId: walk.nodeId, role: walk.role, node: walk })
    walk = walk.parentNodeId === undefined ? undefined : byId.get(walk.parentNodeId)
  }

  return {
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    ...(tools === undefined ? {} : { tools }),
    ...(model === undefined ? {} : { model }),
    messages,
  }
}

/** A stated tools list, read as the tools it names. Anything else reads as nothing stated. */
function offered(value: unknown): readonly ContextTool[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tools: ContextTool[] = []
  for (const entry of value) {
    const fields = read(entry)
    const name = text(fields['name'])
    if (name === undefined) continue
    tools.push({
      name,
      description: text(fields['description']) ?? '',
      inputSchema: fields['inputSchema'],
      ...(fields['strict'] === true ? { strict: true as const } : {}),
    })
  }
  return tools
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
