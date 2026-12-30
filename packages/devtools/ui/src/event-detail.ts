/**
 * What a recorded event says, in words: a line for its row, a sentence for its
 * panel, and the meaning of each field in its record. All of it is read
 * straight off the payload. Every reader is defensive: a payload comes from the
 * log, which may have been written by an older build than this one.
 */

import { argumentsText } from './chat.js'
import { formatExactBytes, formatInt, formatTook } from './format.js'

/** A payload read as a bag of fields, whatever it turns out to hold. */
function read(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null) return {}
  const fields: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) fields[key] = value
  return fields
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

/**
 * Turns a node id into something a reader knows, like `user: Plan two days in
 * Kyoto`. Returns nothing when the node is not on the loaded tree.
 */
export type NodeLabel = (nodeId: string) => string | undefined

/** What the screen knows about an event that its own payload leaves out. */
export interface EventContext {
  /** The name of the tool its call is for. Only the request records it. */
  readonly tool?: string | undefined
  readonly nodeLabel?: NodeLabel
}

const plural = (many: number, thing: string): string =>
  `${formatInt(many)} ${many === 1 ? thing : `${thing}s`}`

/** The parts that hold something, joined with a dot. */
const joined = (...parts: readonly (string | undefined)[]): string =>
  parts.filter((part) => part !== undefined && part !== '').join(' · ')

/** The event's words for its row. Empty when the type says everything there is to say. */
export function describeEvent(type: string, payload: unknown, known: EventContext = {}): string {
  const fields = read(payload)
  const tool = text(fields['name']) ?? known.tool
  const node = (id: unknown): string => {
    const nodeId = text(id) ?? ''
    return known.nodeLabel?.(nodeId) ?? nodeId
  }
  switch (type) {
    case 'run.started': {
      return joined(text(fields['runKind']), text(fields['agent']))
    }
    case 'conversation.agent.bound': {
      return text(fields['agent']) ?? ''
    }
    case 'conversation.deletion.marked': {
      return text(fields['reason']) ?? ''
    }
    case 'guardrail.evaluated': {
      const verdict = text(fields['verdict']) ?? ''
      const reasons = Array.isArray(fields['reasons'])
        ? fields['reasons'].filter((reason) => typeof reason === 'string')
        : []
      const parts = [verdict === 'error' ? 'error · the check threw' : verdict]
      if (fields['subject'] === 'ending') parts.push('a tool’s ending')
      const retry = read(fields['retry'])
      if (retry['outcome'] === 'retried') parts.push('asked again')
      if (retry['outcome'] === 'fallback') {
        parts.push(`fell back to ${text(retry['applied']) ?? '?'}`)
      }
      if (reasons.length > 0) parts.push(reasons.join(', '))
      const took = count(fields['durationMs'])
      if (took !== undefined) parts.push(formatTook(took))
      return joined(...parts)
    }
    case 'run.completed': {
      const steps = count(fields['stepCount'])
      return steps === undefined ? '' : plural(steps, 'step')
    }
    case 'run.failed':
    case 'step.failed':
    case 'model.request.abandoned': {
      return text(fields['message']) ?? text(fields['code']) ?? ''
    }
    case 'run.paused': {
      if (fields['waitingFor'] === 'approval') return `waiting for approval of ${tool ?? 'a call'}`
      return `waiting for the answer of ${tool ?? 'a tool'}`
    }
    case 'run.status.changed': {
      return text(fields['status']) ?? ''
    }
    case 'run.recovered': {
      const calls = Array.isArray(fields['calls']) ? fields['calls'].length : 0
      return joined(
        text(fields['action']),
        calls === 0 ? undefined : plural(calls, 'unfinished call'),
      )
    }
    case 'context.assembled': {
      const model = text(fields['model'])
      const notes = Array.isArray(fields['guardrailNotes']) ? fields['guardrailNotes'].length : 0
      return joined(
        model === undefined ? 'built the request' : `built the request for ${model}`,
        notes === 0 ? undefined : plural(notes, 'guardrail note'),
      )
    }
    case 'context.compacted': {
      const made = Array.isArray(fields['substitutions']) ? fields['substitutions'].length : 0
      return made === 0
        ? ''
        : `${made === 1 ? '1 summary' : `${formatInt(made)} summaries`} written`
    }
    case 'context.state.appended':
    case 'context.state.denied': {
      const op = text(fields['op'])
      const slot = text(fields['slot'])
      return joined(
        op === undefined || slot === undefined ? (slot ?? op) : `${op} ${slot}`,
        text(fields['key']),
        text(fields['reason']),
      )
    }
    case 'model.request.started': {
      const model = text(fields['model']) ?? 'the model'
      const bytes = count(fields['renderedBytes'])
      return bytes === undefined
        ? `sent to ${model}`
        : `sent ${formatExactBytes(bytes)} to ${model}`
    }
    case 'model.request.retried': {
      const attempt = count(fields['attempt'])
      const wait = count(fields['delayMs'])
      return joined(
        text(fields['code']),
        attempt === undefined ? undefined : `attempt ${attempt}`,
        wait === undefined ? undefined : `waited ${formatTook(wait)} to send it again`,
      )
    }
    case 'model.response.completed':
    case 'model.response.failed': {
      const stop = text(fields['stopReason'])
      const usage = read(read(fields['usage'])['normalized'])
      const input = count(usage['inputTokens'])
      const output = count(usage['outputTokens'])
      return joined(
        text(fields['message']) ?? text(fields['code']),
        stop === undefined ? undefined : stopPhrase(stop).replace(/^it /, ''),
        input === undefined || output === undefined
          ? undefined
          : `${plural(input, 'token')} in, ${formatInt(output)} out`,
      )
    }
    case 'tool.call.requested': {
      const asked = read(fields['arguments'])
      const said = asked['kind'] === 'inline' ? text(asked['data']) : undefined
      return joined(tool, said === undefined ? undefined : argumentsText(said))
    }
    case 'tool.call.authorized': {
      return fields['decidedBy'] === 'human'
        ? `a person approved ${tool ?? 'the call'}`
        : `${tool ?? 'the call'} needed no approval`
    }
    case 'tool.call.denied':
    case 'tool.call.failed': {
      return joined(tool, text(fields['message']))
    }
    case 'tool.call.started': {
      const ids = read(fields['batch'])['toolCallIds']
      return joined(tool, Array.isArray(ids) ? `with ${ids.length - 1} more` : undefined)
    }
    case 'tool.call.completed': {
      return joined(tool, fields['isError'] === true ? 'answered with an error' : undefined)
    }
    case 'tool.call.expired': {
      const waited = count(fields['waitedMs'])
      return joined(tool, waited === undefined ? undefined : `waited ${formatTook(waited)}`)
    }
    case 'branch.created': {
      return joined(text(fields['reason']), `after ${node(fields['fromNodeId'])}`)
    }
    case 'path.moved': {
      return `to ${node(fields['toNodeId'])}`
    }
    default: {
      return ''
    }
  }
}

/** What each type of event means, in one sentence that needs no other page. */
const SENTENCES: Readonly<Record<string, string>> = {
  'run.started': 'A run began.',
  'run.completed': 'The run finished with an answer.',
  'run.failed': 'The run ended without an answer.',
  'run.cancelled': 'The run was cancelled.',
  'run.paused': 'The run stopped to wait for a person or for your own code.',
  'run.recovered': 'A crash left the run open, and another process ended it or carried it on.',
  'run.status.changed': 'The conversation noted that one of its runs changed state.',
  'step.started': 'A step began. A step is one model call and the tool calls it asks for.',
  'step.completed': 'The step finished.',
  'step.failed': 'The step ended without finishing.',
  'context.assembled': 'The request for the model was built, and recorded so it can be rebuilt.',
  'context.compacted': 'Older messages were replaced by a summary to save room.',
  'context.state.appended': 'A slot changed. A slot holds text that goes into the request.',
  'context.state.denied': 'A change to a slot was refused by the slot’s own rules.',
  'model.request.started': 'The request is about to go to the model.',
  'model.request.retried': 'The request failed, and it is going out again.',
  'model.request.abandoned': 'The process died during this request, and recovery closed it.',
  'model.response.completed': 'The model finished answering.',
  'model.response.failed': 'The request to the model ended in an error.',
  'model.output.delta': 'A piece of the answer arrived.',
  'model.reasoning.delta': 'A piece of the model’s reasoning arrived.',
  'message.appended': 'A message joined the conversation.',
  'branch.created': 'The conversation split, and a new line starts here.',
  'path.moved': 'The conversation now continues from another message.',
  'conversation.agent.bound': 'The conversation was given to one agent, which it keeps.',
  'conversation.archived': 'The conversation was archived, so lists leave it out.',
  'conversation.unarchived': 'The conversation was taken out of the archive.',
  'conversation.deletion.marked': 'The conversation was marked for deletion.',
  'tool.call.requested': 'The model asked for this tool call.',
  'tool.call.authorized': 'The tool call was allowed to run.',
  'tool.call.denied': 'The tool call was refused before it ran.',
  'tool.call.started': 'The tool call is about to run.',
  'tool.call.completed': 'The tool answered.',
  'tool.call.failed': 'The tool threw an error or ran out of time.',
  'tool.call.expired': 'Nobody answered the tool call in time.',
  'tool.arguments.delta': 'A piece of the tool call’s arguments arrived.',
  'run.progress': 'Your code said what it is doing.',
  'guardrail.evaluated': 'A guardrail checked the model’s answer.',
}

/** What happened, in a sentence or two. Empty for a type this build does not know. */
export function eventSentence(type: string, payload: unknown): string {
  const said = SENTENCES[type] ?? ''
  const stop = text(read(payload)['stopReason'])
  if (type !== 'model.response.completed' || stop === undefined || stop === 'end') return said
  return `${said} ${STOPPED[stop] ?? `It stopped with ${stop}.`}`
}

/** Why the model stopped, as the sentence after "The model finished answering." */
const STOPPED: Readonly<Record<string, string>> = {
  'tool-use': 'It stopped to call a tool.',
  'max-tokens': 'It stopped because it ran out of room.',
  'stop-sequence': 'It stopped at a stop sequence.',
  refusal: 'It refused.',
}

/**
 * What a recorded field means, for the hover on its name. A field is named by
 * its path in the payload, such as `usage.normalized.inputTokens`. A path that
 * starts with a type applies to that type alone.
 */
const FIELD_HINTS: Readonly<Record<string, string>> = {
  runKind: 'What kind of work the run is.',
  'eval.sourceRunId': 'The run this one copies.',
  'eval.sourceCaseRef': 'The case this run came from.',
  stepCount: 'How many steps the run took.',
  stepIndex: 'Which step of the run, counted from 0.',
  retriable: 'Whether trying again could work.',
  message: 'What went wrong.',
  deltaCount: 'How many pieces the answer arrived in.',
  'run.paused head': 'The message the run carries on from.',
  waitingFor: 'Whether the run waits for a result or for an approval.',
  'run.recovered action': 'Whether recovery ended the run or carried it on.',
  'run.recovered stepIndex': 'The last step the run had started.',
  'run.recovered calls': 'Each call the crash left unfinished, and what recovery did with it.',
  'context.assembled headNodeId': 'The message the request was built from.',
  'modelSettings.maxOutputTokens': 'The most tokens the model may write in its answer.',
  toolSchemaVersions: 'The tools the request offered.',
  deviations: 'What the request holds or leaves out that the conversation alone does not explain.',
  contextIntegrity: 'Whether the request can be rebuilt from the record.',
  renderedHash: 'The hash of the bytes that were sent.',
  renderedBytes: 'The size of the request body, in bytes.',
  attempt: 'The attempt that failed.',
  status: "The provider's HTTP status.",
  'run.status.changed status': 'The state the run is in now.',
  retryAfterMs: 'How long the provider asked to wait, in milliseconds.',
  delayMs: 'How long the run waited before the next attempt, in milliseconds.',
  stopReason: 'Why the model stopped.',
  firstTokenAt: 'When the first piece of the answer arrived, in milliseconds since 1970.',
  lastTokenAt: 'When the last piece of the answer arrived, in milliseconds since 1970.',
  assembledAt: 'When the request was built, in milliseconds since 1970.',
  retries: 'Attempts that failed and were sent again first.',
  'usage.normalized': 'The token counts, under the same names for every provider.',
  'usage.provider': 'The token counts as the provider sent them.',
  'usage.normalized.inputTokens': 'Tokens the request sent.',
  'usage.normalized.outputTokens': 'Tokens the model wrote.',
  'usage.normalized.cacheReadTokens':
    'Tokens the provider read from its cache and did not process again.',
  'usage.normalized.cacheWriteTokens':
    'Tokens the provider wrote to its cache for a later request to read.',
  effectful: 'Whether the tool changes something.',
  idempotencyKey: 'A key the tool can use to notice that a call is a repeat.',
  honorsIdempotencyKey: 'Whether the tool is safe to run twice with the same key.',
  batch: 'The calls that ran at the same time as this one, in the order the model asked.',
  'batch.concurrency': 'How many of the batch could run at once.',
  isError: 'Whether the tool marked its answer as a failure.',
  durationMs: 'How long it ran by its own measure, in milliseconds.',
  fulfilledBy: 'What produced the answer.',
  decidedBy: 'Whether a person or the tool’s own rule allowed the call.',
  waitedMs: 'How long the call waited for an answer, in milliseconds.',
  timeoutMs: 'How long the call was allowed to wait, in milliseconds.',
  parentNodeId: 'The message this one follows.',
  interrupted: 'Whether the message was cut off part-way.',
  toolCalls: 'The tools the message asks for.',
  fromNodeId: 'The message before the split or the move.',
  'branch.created fromNodeId': 'The message the branch splits after.',
  toNodeId: 'The message the conversation continues from.',
}

/**
 * The hover for one field: what it means, and the message it names when it
 * holds a message's id. Undefined when the field's own name says enough.
 */
export function fieldHint(
  type: string,
  path: string,
  value: unknown,
  nodeLabel: NodeLabel,
): string | undefined {
  const said = FIELD_HINTS[`${type} ${path}`] ?? FIELD_HINTS[path]
  const node = typeof value === 'string' ? nodeLabel(value) : undefined
  if (node === undefined) return said
  return said === undefined ? node : `${said} It is “${node}”.`
}

/**
 * Whether a step number belongs on this event. The trace stamps every event
 * with the step that was running at the time, which is useful inside a step
 * but misleading on `run.started` or `run.completed`, because those are about
 * the whole run.
 */
export function stepApplies(type: string): boolean {
  return !type.startsWith('run.')
}

/** Who an event belongs to: `run 1, step 0`, or `conversation` for something no run did. */
export function eventOwner(
  event: {
    readonly type: string
    readonly runId?: string | undefined
    readonly causedByRunId?: string | undefined
    readonly stepIndex?: number | undefined
  },
  runs: ReadonlyMap<string, { readonly sequence: number }>,
): string {
  const runId = event.runId ?? event.causedByRunId
  if (runId === undefined) return 'conversation'
  const run = `run ${runs.get(runId)?.sequence ?? runId}`
  return event.stepIndex !== undefined && stepApplies(event.type)
    ? `${run}, step ${event.stepIndex}`
    : run
}

/** Plain words for the reason a model stopped talking. */
export function stopPhrase(reason: string): string {
  switch (reason) {
    case 'end': {
      return 'it finished'
    }
    case 'tool-use': {
      return 'it called a tool'
    }
    case 'max-tokens': {
      return 'it ran out of room'
    }
    case 'stop-sequence': {
      return 'it hit a stop sequence'
    }
    case 'refusal': {
      return 'it refused'
    }
    default: {
      return reason
    }
  }
}

/** How long after something else, in the shortest words that stay honest. */
export function formatGap(ms: number): string {
  if (ms < 1000) return `${ms}ms later`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s later`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m later`
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h later`
  return `${Math.round(ms / 86_400_000)}d later`
}

/** The clock time an event carries, to the millisecond. */
export function clockTime(ts: number): string {
  return new Date(ts).toISOString().slice(11, 23)
}
