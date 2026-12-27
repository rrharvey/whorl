/**
 * Turns the events of the path on screen into what a chat shows: messages,
 * tool calls, and one line per run.
 *
 * The chat is the first thing a reader sees, and the event stream is the last.
 * Both are built from the same list, so the chat can never show something the
 * record does not hold. A message is a `message.appended` event. A tool call is
 * every event that carries its call id, plus the message that answered it. A
 * run line is every event one run wrote. A reply a guardrail checked carries
 * every check's verdict, from the step's `guardrail.evaluated` events.
 *
 * Each item keeps the index of the event it came from. The folds in `folds.ts`
 * take an index, so anything the chat shows can be asked "how did things stand
 * here" without a second lookup. Framework-free and unit-tested.
 */

import type { CallSection } from './outline.js'
import type { ConversationTreeView } from '../../dist/advanced.js'
import { isEventType, type EventType } from '@rharvey/whorl/events/advanced'
import type { FoldEvent } from './folds.js'
import type { BranchOption, StreamEvent, StreamItem } from './stream.js'

type Node = ConversationTreeView['nodes'][number]
type CallArguments = NonNullable<Node['toolCalls']>[number]['arguments']

export type ChatEvent = StreamEvent & FoldEvent

/**
 * The one thing a reader has open in the side panel. The chat selects a thing
 * a person would name, such as a message or a tool call. Only the event stream
 * selects a single event.
 */
export type Thing =
  | { readonly kind: 'message'; readonly nodeId: string }
  | { readonly kind: 'tool'; readonly toolCallId: string }
  | {
      readonly kind: 'call'
      readonly runId: string
      readonly stepIndex: number
      /** The part of the call to open, when the thing that led here is about one part. */
      readonly section?: CallSection
    }
  | { readonly kind: 'run'; readonly runId: string }
  /** The whole conversation added up: its runs, its cost and where the money went. */
  | { readonly kind: 'conversation' }

export function sameThing(a: Thing | undefined, b: Thing | undefined): boolean {
  if (a === undefined || b === undefined || a.kind !== b.kind) return false
  if (a.kind === 'message') return b.kind === 'message' && a.nodeId === b.nodeId
  if (a.kind === 'tool') return b.kind === 'tool' && a.toolCallId === b.toolCallId
  if (a.kind === 'run') return b.kind === 'run' && a.runId === b.runId
  if (a.kind === 'conversation') return true
  return b.kind === 'call' && a.runId === b.runId && a.stepIndex === b.stepIndex
}

/**
 * How a tool call stands. `open` means it was asked for and nothing has
 * answered it yet, which is a call still running or a run waiting on a client.
 */
export type ToolStatus = 'open' | 'completed' | 'failed' | 'denied' | 'expired' | 'cancelled'

export interface ChatToolCall<E extends ChatEvent = ChatEvent> {
  readonly toolCallId: string
  readonly name: string
  /** The arguments as the assistant message recorded them. */
  readonly arguments?: CallArguments
  readonly runId?: string
  readonly stepIndex?: number
  readonly status: ToolStatus
  /** A completed call whose result the tool marked as an error. */
  readonly isError: boolean
  readonly durationMs?: number
  /** What went wrong, off the event that ended the call badly. */
  readonly problem?: string
  /** The `tool` message that carried the result back to the model. */
  readonly result?: Node
  /** Every event that names this call, in order. */
  readonly events: readonly E[]
  /** Where the call's first event sits among the path's events. */
  readonly index: number
}

/** What one guardrail decided about a step's text, off its `guardrail.evaluated`. */
export interface ChatGuardrailCheck {
  readonly guardrailId: string
  /** `allow`, `replace`, `edit`, `error` or `retry`, or a verdict a newer build wrote. */
  readonly verdict: string
  readonly reasons: readonly string[]
  /**
   * On a retry the loop could not run, the fallback verdict it used in its
   * place. Absent on every other check.
   */
  readonly fallback?: string
  /** Set when the check judged a tool's ending, not the model's reply. */
  readonly ending?: true
}

/**
 * What the guardrails decided about one step's text. A run may list several
 * checks, and each writes its own `guardrail.evaluated`.
 */
export interface ChatGuardrail {
  /** The verdict that changed the text most, so a badge shows what happened to the reply. */
  readonly verdict: string
  /** Every check's reasons, in the order the checks ran. */
  readonly reasons: readonly string[]
  /** Every check that ran on the step, in order. */
  readonly checks: readonly ChatGuardrailCheck[]
}

/** How much each verdict says about the reply, from a check that threw down to an allow. */
const VERDICT_WEIGHT: Readonly<Record<string, number>> = {
  error: 5,
  // A retried step's text is dropped whatever the checks before it did.
  retry: 4,
  replace: 3,
  edit: 2,
  allow: 0,
}

/** What a check did to the reply: its fallback when a retry fell back, otherwise its verdict. */
export function effectiveVerdict(check: ChatGuardrailCheck): string {
  return check.fallback ?? check.verdict
}

/** Adds one check to what a step's guardrails decided so far. */
function withCheck(sofar: ChatGuardrail | undefined, check: ChatGuardrailCheck): ChatGuardrail {
  const checks = [...(sofar?.checks ?? []), check]
  // A verdict a newer build wrote outweighs an allow, so it still shows.
  const weight = (verdict: string) => VERDICT_WEIGHT[verdict] ?? 1
  const strongest = checks.reduce((top, next) =>
    weight(effectiveVerdict(next)) > weight(effectiveVerdict(top)) ? next : top,
  )
  return {
    verdict: effectiveVerdict(strongest),
    reasons: checks.flatMap((entry) => entry.reasons),
    checks,
  }
}

/**
 * The badge a checked reply wears. An allow is quiet, a changed reply stands
 * out, and a check that threw reads as trouble.
 */
export function guardrailBadge(verdict: string): { readonly kind: string; readonly word: string } {
  if (verdict === 'allow') return { kind: 'muted', word: 'checked' }
  if (verdict === 'replace') return { kind: 'unavailable', word: 'replaced' }
  if (verdict === 'edit') return { kind: 'unavailable', word: 'edited' }
  if (verdict === 'error') return { kind: 'error', word: 'check failed' }
  if (verdict === 'retry') return { kind: 'unavailable', word: 'held back, asked again' }
  return { kind: 'muted', word: verdict }
}

export interface ChatStep {
  readonly stepIndex: number
  /** The step's model response, or its last event when no response landed. */
  readonly index: number
  readonly toolCalls: number
  /** How many times the model request was sent again after a failure. */
  readonly retries: number
  readonly failed: boolean
  /** The guardrail's verdict on this step's text. Absent when no check ran. */
  readonly guardrail?: ChatGuardrail
}

export interface ChatRun {
  readonly runId: string
  readonly firstIndex: number
  /** The run's last event on this path. A fold that ends here covers the whole run. */
  readonly lastIndex: number
  readonly steps: readonly ChatStep[]
  /** Tool calls in this run that failed, were denied, or expired. */
  readonly troubledTools: number
  readonly retries: number
}

export type ChatItem<E extends ChatEvent = ChatEvent> =
  | {
      readonly kind: 'message'
      readonly node: Node
      readonly index: number
      readonly runId?: string
      readonly stepIndex?: number
      /** The guardrail's verdict on the step that wrote this reply. */
      readonly guardrail?: ChatGuardrail
      /**
       * The earlier steps of the run that wrote a reply a guardrail held back
       * and asked the model to write again, by step index. Absent when none did.
       */
      readonly askedAgain?: readonly number[]
    }
  | { readonly kind: 'tool'; readonly call: ChatToolCall<E> }
  | { readonly kind: 'run'; readonly run: ChatRun }
  | { readonly kind: 'fork'; readonly atNodeId: string; readonly options: readonly BranchOption[] }

interface CallDraft<E> {
  toolCallId: string
  name: string
  arguments?: CallArguments
  runId?: string
  stepIndex?: number
  status: ToolStatus
  isError: boolean
  durationMs?: number
  problem?: string
  result?: Node
  events: E[]
  index: number
}

interface StepDraft {
  stepIndex: number
  lastIndex: number
  responseIndex?: number
  toolCalls: number
  retries: number
  failed: boolean
}

interface RunDraft {
  runId: string
  firstIndex: number
  lastIndex: number
  steps: Map<number, StepDraft>
  /** Where in the output the run's line goes: after the last thing the run put there. */
  after: number
  troubledTools: number
  retries: number
}

// Keyed by the events package's list of types, so a type that list does not
// have fails the build here.
const ENDINGS: Readonly<Partial<Record<EventType, ToolStatus>>> = {
  'tool.call.completed': 'completed',
  'tool.call.failed': 'failed',
  'tool.call.denied': 'denied',
  'tool.call.expired': 'expired',
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const found: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) found[key] = entry
  return found
}

const stepKey = (runId: string, stepIndex: number): string => `${runId}:${stepIndex}`

function chatStep(step: StepDraft, guardrail: ChatGuardrail | undefined): ChatStep {
  return {
    stepIndex: step.stepIndex,
    index: step.responseIndex ?? step.lastIndex,
    toolCalls: step.toolCalls,
    retries: step.retries,
    failed: step.failed,
    ...(guardrail === undefined ? {} : { guardrail }),
  }
}

type MessageItem<E extends ChatEvent> = Extract<ChatItem<E>, { kind: 'message' }>

function checkedMessage<E extends ChatEvent>(
  item: MessageItem<E>,
  guardrail: ChatGuardrail | undefined,
): MessageItem<E> {
  return guardrail === undefined ? item : { ...item, guardrail }
}

export function buildChat<E extends ChatEvent>(
  items: readonly StreamItem<E>[],
  nodes: ReadonlyMap<string, Node>,
): ChatItem<E>[] {
  // Slots, not items: a run's line is slotted in once the walk knows where the
  // run ended, and every slot before it has to keep its place until then.
  const out: (ChatItem<E> | { readonly kind: 'draft'; readonly call: CallDraft<E> })[] = []
  const calls = new Map<string, CallDraft<E>>()
  const runs = new Map<string, RunDraft>()
  // Keyed by run and step. The check is written before the reply it judged,
  // and the two sit on different streams, so either can come first here.
  const checks = new Map<string, ChatGuardrail>()
  // The same checks split by what they judged. A step that a tool's result
  // ended has two assistant messages: the model's, which asked for the tool,
  // and the ending. Each wears only the checks that judged it.
  const replyChecks = new Map<string, ChatGuardrail>()
  const endingChecks = new Map<string, ChatGuardrail>()
  // The steps of each run whose reply a guardrail held back and asked for again.
  const retried = new Map<string, number[]>()
  let index = 0

  const callOf = (toolCallId: string, name: string | undefined): CallDraft<E> => {
    const known = calls.get(toolCallId)
    if (known !== undefined) {
      if (known.name === '' && name !== undefined) known.name = name
      return known
    }
    const draft: CallDraft<E> = {
      toolCallId,
      name: name ?? '',
      status: 'open',
      isError: false,
      events: [],
      index,
    }
    calls.set(toolCallId, draft)
    out.push({ kind: 'draft', call: draft })
    return draft
  }

  for (const item of items) {
    if (item.kind === 'fork') {
      out.push({ kind: 'fork', atNodeId: item.atNodeId, options: item.options })
      continue
    }
    const event = item.event
    const runId = event.runId ?? event.causedByRunId
    let run: RunDraft | undefined
    let step: StepDraft | undefined
    if (runId !== undefined) {
      run = runs.get(runId)
      if (run === undefined) {
        run = {
          runId,
          firstIndex: index,
          lastIndex: index,
          steps: new Map(),
          after: out.length,
          troubledTools: 0,
          retries: 0,
        }
        runs.set(runId, run)
      }
      run.lastIndex = index
      if (event.stepIndex !== undefined) {
        step = run.steps.get(event.stepIndex)
        if (step === undefined) {
          step = {
            stepIndex: event.stepIndex,
            lastIndex: index,
            toolCalls: 0,
            retries: 0,
            failed: false,
          }
          run.steps.set(event.stepIndex, step)
        }
        step.lastIndex = index
      }
    }

    if (event.type === 'message.appended') {
      const node = event.nodeId === undefined ? undefined : nodes.get(event.nodeId)
      if (node !== undefined && node.role === 'tool' && node.toolCallId !== undefined) {
        callOf(node.toolCallId, undefined).result = node
      } else if (node !== undefined) {
        out.push({
          kind: 'message',
          node,
          index,
          ...(runId === undefined ? {} : { runId }),
          ...(event.stepIndex === undefined ? {} : { stepIndex: event.stepIndex }),
        })
        for (const asked of node.toolCalls ?? []) {
          callOf(asked.toolCallId, asked.name).arguments = asked.arguments
        }
      }
      if (run !== undefined) run.after = out.length
    } else if (event.type.startsWith('tool.call.') && event.toolCallId !== undefined) {
      const call = callOf(event.toolCallId, event.name)
      call.events.push(event)
      if (runId !== undefined) call.runId = runId
      if (event.stepIndex !== undefined) call.stepIndex ??= event.stepIndex
      if (event.type === 'tool.call.requested' && step !== undefined) step.toolCalls += 1
      const ending = isEventType(event.type) ? ENDINGS[event.type] : undefined
      if (ending !== undefined) {
        const payload = fields(event.payload)
        call.status = ending
        call.isError = payload['isError'] === true
        const took = payload['durationMs'] ?? event.durationMs
        if (typeof took === 'number') call.durationMs = took
        const message = payload['message'] ?? payload['code']
        if (typeof message === 'string') call.problem = message
        if (run !== undefined && ending !== 'completed') run.troubledTools += 1
      }
      if (run !== undefined) run.after = out.length
    } else if (event.type === 'guardrail.evaluated') {
      if (runId !== undefined && event.stepIndex !== undefined) {
        const payload = fields(event.payload)
        const reasons = Array.isArray(payload['reasons'])
          ? payload['reasons'].filter((reason): reason is string => typeof reason === 'string')
          : []
        const verdict = typeof payload['verdict'] === 'string' ? payload['verdict'] : 'unknown'
        const guardrailId =
          typeof payload['guardrailId'] === 'string' ? payload['guardrailId'] : 'unknown'
        const retry = fields(payload['retry'])
        const fallback =
          retry['outcome'] === 'fallback' && typeof retry['applied'] === 'string'
            ? retry['applied']
            : undefined
        if (retry['outcome'] === 'retried') {
          retried.set(runId, [...(retried.get(runId) ?? []), event.stepIndex])
        }
        const key = stepKey(runId, event.stepIndex)
        const ending = payload['subject'] === 'ending'
        const check: ChatGuardrailCheck = {
          guardrailId,
          verdict,
          reasons,
          ...(fallback === undefined ? {} : { fallback }),
          ...(ending ? { ending: true as const } : {}),
        }
        checks.set(key, withCheck(checks.get(key), check))
        const own = ending ? endingChecks : replyChecks
        own.set(key, withCheck(own.get(key), check))
      }
    } else if (event.type === 'model.request.retried') {
      if (step !== undefined) step.retries += 1
      if (run !== undefined) run.retries += 1
    } else if (
      event.type === 'model.response.completed' ||
      event.type === 'model.response.failed'
    ) {
      if (step !== undefined) {
        step.responseIndex = index
        step.failed = event.type === 'model.response.failed'
      }
    }
    index += 1
  }

  // Later lines first, so slotting one in does not move where an earlier one goes.
  const lines = [...runs.values()].toSorted(
    (a, b) => b.after - a.after || b.firstIndex - a.firstIndex,
  )
  for (const run of lines) {
    out.splice(run.after, 0, {
      kind: 'run',
      run: {
        runId: run.runId,
        firstIndex: run.firstIndex,
        lastIndex: run.lastIndex,
        steps: [...run.steps.values()]
          .toSorted((a, b) => a.stepIndex - b.stepIndex)
          .map((step) => chatStep(step, checks.get(stepKey(run.runId, step.stepIndex)))),
        troubledTools: run.troubledTools,
        retries: run.retries,
      },
    })
  }

  return out.map((slot): ChatItem<E> => {
    if (slot.kind === 'message') {
      if (slot.runId === undefined || slot.stepIndex === undefined) return slot
      const at = slot.stepIndex
      const askedAgain = (retried.get(slot.runId) ?? []).filter((step) => step < at)
      const key = stepKey(slot.runId, slot.stepIndex)
      // The message that asked for tools is the model's reply. Any other
      // message of a step with ending checks is the ending the tool offered.
      const judged =
        slot.node.toolCalls === undefined && endingChecks.has(key)
          ? endingChecks.get(key)
          : replyChecks.get(key)
      return checkedMessage(askedAgain.length === 0 ? slot : { ...slot, askedAgain }, judged)
    }
    if (slot.kind !== 'draft') return slot
    const { arguments: asked, runId, stepIndex, durationMs, problem, result, ...rest } = slot.call
    return {
      kind: 'tool',
      call: {
        ...rest,
        // A call seen only through a result message never learned its name.
        name: rest.name === '' ? 'tool' : rest.name,
        ...(asked === undefined ? {} : { arguments: asked }),
        ...(runId === undefined ? {} : { runId }),
        ...(stepIndex === undefined ? {} : { stepIndex }),
        ...(durationMs === undefined ? {} : { durationMs }),
        ...(problem === undefined ? {} : { problem }),
        ...(result === undefined ? {} : { result }),
      },
    }
  })
}

/**
 * The model call before one, on the path on screen: the step before it in the
 * same run, or the last step of the run before when it is the run's first.
 *
 * That is the request a provider's cache would still hold, so it is the one
 * to compare with when asking why a call read less from the cache. `undefined`
 * for the first model call on the path.
 */
export function previousCall(
  chat: readonly ChatItem[],
  runId: string,
  stepIndex: number,
): { readonly runId: string; readonly stepIndex: number } | undefined {
  // A run's line sits where the run ended, so runs come out in the order they
  // finished. A run still going is last.
  const runs = chat.flatMap((item) => (item.kind === 'run' ? [item.run] : []))
  const at = runs.findIndex((run) => run.runId === runId)
  if (at < 0) return undefined
  const earlier = runs[at]?.steps.findLast((step) => step.stepIndex < stepIndex)
  if (earlier !== undefined) return { runId, stepIndex: earlier.stepIndex }
  for (let back = at - 1; back >= 0; back -= 1) {
    const run = runs[back]
    const last = run?.steps.at(-1)
    if (run !== undefined && last !== undefined) {
      return { runId: run.runId, stepIndex: last.stepIndex }
    }
  }
  return undefined
}

/** The first event on the path that belongs to a thing, so the stream can open on it. */
export function firstEventOf<E extends ChatEvent>(
  events: readonly E[],
  thing: Thing,
): E | undefined {
  return events.find((event) => {
    const runId = event.runId ?? event.causedByRunId
    if (thing.kind === 'message') {
      return event.type === 'message.appended' && event.nodeId === thing.nodeId
    }
    if (thing.kind === 'tool') return event.toolCallId === thing.toolCallId
    if (thing.kind === 'run') return runId === thing.runId
    // The whole conversation starts at its first event.
    if (thing.kind === 'conversation') return true
    return event.runId === thing.runId && event.stepIndex === thing.stepIndex
  })
}

/**
 * The text of each part of a message, where every part is text. Anything else
 * needs the parts view. The parts stay apart, because a separator between them
 * was never recorded.
 */
export function textsOf(node: Node): readonly string[] | undefined {
  if (node.parts.length === 0) return undefined
  const words: string[] = []
  for (const part of node.parts) {
    // A file keeps its name and its own drawing, so a message with one is not plain words.
    if (part.kind !== 'inline' || !part.mediaType.startsWith('text/') || part.name !== undefined)
      return undefined
    words.push(part.text)
  }
  return words
}

/** Arguments on one line, for the closed card. JSON is flattened to `key: value` pairs. */
export function argumentsLine(asked: CallArguments | undefined): string {
  if (asked === undefined) return ''
  if (asked.kind !== 'inline') return `[${asked.kind} ${asked.mediaType}]`
  return argumentsText(asked.text)
}

/** Recorded arguments as `key: value` pairs, or the text itself when it is not JSON. */
export function argumentsText(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return Object.entries(parsed)
        .map(
          ([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`,
        )
        .join(', ')
        .replaceAll(/\s+/g, ' ')
    }
  } catch {
    // Not JSON. The recorded text is shown as it is.
  }
  return text.replaceAll(/\s+/g, ' ')
}

/** Text that is JSON, parsed for the tree view. Anything else comes back undefined. */
export function asJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return parsed
  } catch {
    return undefined
  }
}
