/**
 * The words on a shut row of the inspector: what a model call answered, what a
 * run was asked, what a request left out, and the status worth a reader's
 * attention.
 *
 * A shut row says what happened, so a reader follows a run without opening
 * anything. A status is blank when all went well. A word on every row would
 * hide the one that matters.
 *
 * Framework-free and unit-tested.
 */

import type { ChatEvent, ChatItem } from './chat.js'
import { formatInt } from './format.js'
import { callRowId } from './outline.js'
import type { TraceRow } from './trace.js'

/** Longer than any row has room for. The rest is cut on screen, and the row's body holds it all. */
const QUOTE_LENGTH = 140

/** The first line of a text, in quotation marks and cut to a row's length. */
export function quoted(text: string): string {
  const line = text.split('\n').find((each) => each.trim() !== '')
  if (line === undefined) return ''
  const words = line.trim()
  const more = words.length > QUOTE_LENGTH || text.trim() !== words
  return `“${words.slice(0, QUOTE_LENGTH).trimEnd()}${more ? '…' : ''}”`
}

/** The words of a message: its text parts, or a note when it holds only files. */
function messageWords(node: Extract<ChatItem, { kind: 'message' }>['node']): string | undefined {
  const text = node.parts.find((part) => part.kind === 'inline')
  if (text !== undefined) return quoted(text.text)
  return node.parts.length === 0 ? undefined : 'a file'
}

/** Names in the order they were asked for, one that repeats counted once: `weather ×2, save_note`. */
export function listed(names: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].map(([name, times]) => (times === 1 ? name : `${name} ×${times}`)).join(', ')
}

/** What one model call answered with. */
export interface CallAnswer {
  /** The reply's first line, quoted. */
  readonly text?: string
  /** The tools it asked for, by name, in order. */
  readonly asked: readonly string[]
}

/** What the chat says about the inspector's rows. */
export interface ChatWords {
  /** Each model call's answer, by the call's row id. */
  readonly answers: ReadonlyMap<string, CallAnswer>
  /** The user message each run answers, quoted, by run id. */
  readonly openers: ReadonlyMap<string, string>
}

/** Reads each model call's answer and each run's question off the chat. */
export function chatWords<E extends ChatEvent>(chat: readonly ChatItem<E>[]): ChatWords {
  const answers = new Map<string, { text?: string; asked: string[] }>()
  const openers = new Map<string, string>()
  let lastUser: string | undefined
  const answerOf = (runId: string, stepIndex: number) => {
    const id = callRowId(runId, stepIndex)
    let found = answers.get(id)
    if (found === undefined) {
      found = { asked: [] }
      answers.set(id, found)
    }
    return found
  }
  const opened = (runId: string | undefined): void => {
    if (runId !== undefined && lastUser !== undefined && !openers.has(runId)) {
      openers.set(runId, lastUser)
    }
  }
  for (const item of chat) {
    if (item.kind === 'message') {
      if (item.node.role === 'user') lastUser = messageWords(item.node)
      if (item.node.role !== 'assistant') continue
      opened(item.runId)
      const words = messageWords(item.node)
      if (words === undefined || item.runId === undefined || item.stepIndex === undefined) continue
      const answer = answerOf(item.runId, item.stepIndex)
      answer.text ??= words
    } else if (item.kind === 'tool') {
      opened(item.call.runId)
      if (item.call.runId === undefined || item.call.stepIndex === undefined) continue
      answerOf(item.call.runId, item.call.stepIndex).asked.push(item.call.name)
    } else if (item.kind === 'run') opened(item.run.runId)
  }
  return { answers, openers }
}

/** What a shut model call says it did: the tools it asked for, or the reply it wrote. */
export function answerLine(answer: CallAnswer | undefined): string {
  if (answer === undefined) return ''
  if (answer.asked.length > 0) return `asked for ${listed(answer.asked)}`
  return answer.text === undefined ? '' : `replied ${answer.text}`
}

/** The reply and the tools together, for the Response row, which stands for all of it. */
export function wholeAnswerLine(answer: CallAnswer | undefined): string {
  if (answer === undefined) return ''
  if (answer.text === undefined || answer.asked.length === 0) {
    return answer.text ?? answerLine(answer)
  }
  return `${answer.text} then asked for ${listed(answer.asked)}`
}

/** How loud a status is: `bad` for a failure, `warn` for something unusual, `dim` for a plain fact. */
export type Tone = 'bad' | 'warn' | 'dim'

export interface Status {
  readonly word: string
  readonly tone: Tone
  /** A sentence on what the word means, for the hover. */
  readonly hint?: string
}

const STOPS: Readonly<Record<string, Status | undefined>> = {
  end: undefined,
  'tool-use': undefined,
  completed: undefined,
  'max-tokens': {
    word: 'cut off',
    tone: 'warn',
    hint: 'The model reached its limit on output tokens, so the reply stops part way.',
  },
  'stop-sequence': {
    word: 'stop sequence',
    tone: 'dim',
    hint: 'The model wrote one of the stop sequences the request set.',
  },
  refusal: { word: 'refused', tone: 'warn', hint: 'The model declined to answer.' },
}

const VERDICTS: Readonly<Record<string, Status | undefined>> = {
  allow: undefined,
  replace: { word: 'replaced', tone: 'warn', hint: 'The check put other text in its place.' },
  edit: { word: 'edited', tone: 'warn', hint: 'The check changed part of the text.' },
  error: {
    word: 'check failed',
    tone: 'bad',
    hint: 'The check itself threw, so it judged nothing.',
  },
}

/** The status of a row, or nothing when the row went the usual way. */
export function statusOf(row: TraceRow): Status | undefined {
  if (row.outcome === 'open') return { word: 'running', tone: 'dim' }
  if (row.outcome === 'waiting') {
    return {
      word: 'waiting',
      tone: 'warn',
      hint: 'The run stopped until someone answers this call. The answer goes in the run’s “Waiting for an answer” row.',
    }
  }
  if (row.bad) {
    return {
      word: row.outcome,
      tone: 'bad',
      ...(row.outcome === 'abandoned'
        ? { hint: 'The process that sent the request died before an answer was recorded.' }
        : {}),
    }
  }
  switch (row.kind) {
    case 'model':
      return row.outcome in STOPS ? STOPS[row.outcome] : { word: row.outcome, tone: 'warn' }
    case 'guardrail':
      return row.outcome in VERDICTS ? VERDICTS[row.outcome] : { word: row.outcome, tone: 'warn' }
    case 'tool':
      return row.outcome === 'ok'
        ? undefined
        : {
            word: row.outcome,
            tone: 'dim',
            ...(row.outcome === 'not run'
              ? { hint: 'Whorl answered this call from the record. The tool did not run.' }
              : {}),
          }
    case 'record':
      return row.outcome === 'completed' || row.outcome === 'recorded'
        ? undefined
        : { word: row.outcome, tone: 'dim' }
    default:
      return { word: row.outcome, tone: 'dim' }
  }
}

/** One thing Whorl did to a request that the conversation alone does not explain, as recorded. */
export interface Deviation {
  readonly kind: string
  readonly [field: string]: unknown
}

function count(value: unknown): number {
  return typeof value === 'number' ? value : Array.isArray(value) ? value.length : 0
}

const plural = (many: number, one: string): string =>
  `${formatInt(many)} ${many === 1 ? one : `${one}s`}`

/**
 * What a deviation did, in plain words. A kind this version does not know
 * comes back as recorded.
 */
export function deviationWords(deviation: Deviation): string {
  const slot = typeof deviation['slot'] === 'string' ? deviation['slot'] : 'a slot'
  switch (deviation.kind) {
    case 'evicted':
      return `left out ${plural(count(deviation['nodeIds']), 'old message')}`
    case 'slot-budget-evicted':
      return `left out ${plural(count(deviation['evictedCount']), 'item')} from ${slot}`
    case 'slot-member-drifted':
      return `${slot} changed since it was added`
    case 'unpaired-tool-call:synthesized':
      return 'filled in a missing tool result'
    case 'unpaired-tool-call:dropped':
      return 'left out a tool call nothing answered'
    case 'proposal-hook-skipped':
      return typeof deviation['hookId'] === 'string'
        ? `skipped the hook ${deviation['hookId']}`
        : 'skipped a hook'
    case 'kept-through-compaction':
      return `kept ${plural(count(deviation['nodeIds']), 'message')} out of the summary`
    default:
      return deviation.kind
  }
}

/** The reason behind a deviation, when the kind of it says one. */
export function deviationReason(deviation: Deviation): string | undefined {
  switch (deviation.kind) {
    case 'evicted':
      return 'to fit the size limit'
    case 'slot-budget-evicted':
      return `to keep it to ${formatInt(count(deviation['maxMembers']))}`
    case 'slot-member-drifted':
      return 'the model read its new text'
    case 'unpaired-tool-call:synthesized':
      return 'the conversation held a tool call nothing had answered, and a model needs a result for each'
    case 'proposal-hook-skipped':
      return typeof deviation['reason'] === 'string' ? deviation['reason'] : undefined
    case 'kept-through-compaction':
      return 'so a tool’s newest results stay word for word'
    default:
      return undefined
  }
}

/**
 * Whether a deviation is worth a mark on a shut row. Messages kept through a
 * compaction were sent as they were written, so nothing about the request is
 * missing or changed.
 */
export function isNotable(deviation: Deviation): boolean {
  return deviation.kind !== 'kept-through-compaction'
}
