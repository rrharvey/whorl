/**
 * One line of plain detail for a recorded event, read straight off its
 * payload. Every reader is defensive: a payload comes from the log, which may
 * have been written by an older build than this one.
 */

import { formatBytes, formatMs, formatTokens } from './format.js'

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

/** Empty when the event's type says everything there is to say. */
export function describeEvent(type: string, payload: unknown): string {
  const fields = read(payload)
  switch (type) {
    case 'run.started': {
      const kind = text(fields['runKind']) ?? ''
      const agent = text(fields['agent'])
      return agent === undefined ? kind : `${kind} · ${agent}`
    }
    case 'conversation.agent.bound': {
      return text(fields['agent']) ?? ''
    }
    case 'guardrail.evaluated': {
      const verdict = text(fields['verdict']) ?? ''
      const reasons = Array.isArray(fields['reasons'])
        ? fields['reasons'].filter((reason) => typeof reason === 'string')
        : []
      return reasons.length === 0 ? verdict : `${verdict} · ${reasons.join(', ')}`
    }
    case 'run.completed': {
      const steps = count(fields['stepCount'])
      return steps === undefined ? '' : `${steps} steps`
    }
    case 'run.status.changed': {
      return text(fields['status']) ?? ''
    }
    case 'step.started':
    case 'step.completed': {
      const step = count(fields['stepIndex'])
      return step === undefined ? '' : `step ${step}`
    }
    case 'context.assembled': {
      const model = text(fields['model']) ?? ''
      const from = text(fields['headNodeId'])
      return from === undefined ? model : `${model} · from ${from}`
    }
    case 'model.request.started': {
      const model = text(fields['model']) ?? ''
      const bytes = count(fields['renderedBytes'])
      return bytes === undefined ? model : `${model} · ${formatBytes(bytes)} sent`
    }
    case 'model.request.retried': {
      const code = text(fields['code']) ?? ''
      const attempt = count(fields['attempt'])
      const wait = count(fields['delayMs'])
      const tried = attempt === undefined ? code : `${code} · attempt ${attempt}`
      return wait === undefined ? tried : `${tried} · waiting ${formatMs(wait)}`
    }
    case 'model.response.completed': {
      const stop = text(fields['stopReason']) ?? ''
      const usage = read(read(fields['usage'])['normalized'])
      const input = count(usage['inputTokens'])
      const output = count(usage['outputTokens'])
      if (input === undefined || output === undefined) return stop
      return `${stop} · ${formatTokens(input)} in, ${formatTokens(output)} out`
    }
    case 'tool.call.requested':
    case 'tool.call.started': {
      return text(fields['name']) ?? ''
    }
    case 'tool.call.completed': {
      const name = text(fields['name']) ?? ''
      return fields['isError'] === true ? `${name} · error` : name
    }
    case 'tool.call.failed': {
      const name = text(fields['name']) ?? ''
      const message = text(fields['message'])
      return message === undefined ? name : `${name} · ${message}`
    }
    case 'branch.created': {
      const from = text(fields['fromNodeId']) ?? ''
      const reason = text(fields['reason'])
      return reason === undefined ? `from ${from}` : `${reason} · from ${from}`
    }
    case 'path.moved': {
      return `to ${text(fields['toNodeId']) ?? ''}`
    }
    default: {
      return ''
    }
  }
}

/** One labelled thing an event recorded. Both sides are already readable text. */
export interface EventFact {
  readonly label: string
  readonly value: string
}

/**
 * Turns a node id into something a reader knows, like `user · Plan two days in
 * Kyoto…`. Returns nothing when the node is not on the loaded tree.
 */
export type NodeLabel = (nodeId: string) => string | undefined

/**
 * Whether a step number belongs on this event. The trace stamps every event
 * with the step that was running at the time, which is useful inside a step
 * but misleading on `run.started` or `run.completed` — those bracket the whole
 * run, not one step of it.
 */
export function stepApplies(type: string): boolean {
  return !type.startsWith('run.')
}

/** What a run is called and how many model calls it made. */
export interface RunNumber {
  readonly sequence: number
  readonly modelCalls: number
  /** The run that set this one going, when another did. */
  readonly parentRunId?: string | undefined
}

/**
 * Who this event belongs to: `run 1 s0`, or `conversation` for something a
 * person did with no run behind it. A message a run wrote counts as that run's,
 * even though it lives on the conversation's own record.
 *
 * The step is only worth saying when the run made more than one model call —
 * on a single-call run there is nothing to tell apart.
 */
export function eventOwner(
  event: {
    readonly type: string
    readonly runId?: string | undefined
    readonly causedByRunId?: string | undefined
    readonly stepIndex?: number | undefined
  },
  runs: ReadonlyMap<string, RunNumber>,
): string {
  const runId = event.runId ?? event.causedByRunId
  if (runId === undefined) return 'conversation'
  const run = runs.get(runId)
  if (run === undefined) return runId
  const step =
    event.stepIndex !== undefined && stepApplies(event.type) && run.modelCalls > 1
      ? ` s${event.stepIndex}`
      : ''
  return `run ${run.sequence}${step}`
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
    default: {
      return reason
    }
  }
}

function plural(n: number, word: string): string {
  return n === 1 ? word : `${word}s`
}

/** The text of a content part, or a short note when the text is not in hand. */
function partText(value: unknown): string | undefined {
  const part = read(value)
  const kind = text(part['kind'])
  if (kind === 'inline') return text(part['data'])
  if (kind === 'ref') {
    const preview = text(part['preview'])
    return preview ?? `kept outside the log · ${formatBytes(count(part['bytes']) ?? 0)}`
  }
  if (kind === 'dropped') return 'thrown away before it was written'
  return undefined
}

/**
 * A field a step may state in full or point back at. Steps after the first
 * usually point, so "not recorded" would be wrong — say where it lives instead.
 */
function restatedText(value: unknown): string | undefined {
  const field = read(value)
  const stated = text(field['value'])
  if (stated !== undefined) return stated
  if (text(field['uri']) !== undefined) return 'kept outside the log, beside this event'
  if (count(field['seq']) !== undefined) return 'unchanged since an earlier step of this run'
  return undefined
}

/**
 * Everything the selected event says, in plain labels, with node ids resolved
 * to the message they name. A field the event did not record gets no line —
 * an empty row would read as "recorded, and empty", which is a different fact.
 */
export function eventFacts(type: string, payload: unknown, nodeLabel: NodeLabel): EventFact[] {
  const fields = read(payload)
  const facts: EventFact[] = []
  const add = (label: string, value: string | undefined): void => {
    if (value !== undefined && value !== '') facts.push({ label, value })
  }
  const addNode = (label: string, id: unknown): void => {
    const nodeId = text(id)
    if (nodeId !== undefined) add(label, nodeLabel(nodeId) ?? nodeId)
  }

  switch (type) {
    case 'run.started': {
      add('kind of work', text(fields['runKind']))
      add('agent', text(fields['agent']))
      const provenance = read(fields['eval'])
      add('copies run', text(provenance['sourceRunId']))
      add('from case', text(provenance['sourceCaseRef']))
      break
    }
    case 'conversation.agent.bound': {
      add('agent', text(fields['agent']))
      break
    }
    case 'run.completed': {
      const steps = count(fields['stepCount'])
      add('steps taken', steps === undefined ? undefined : String(steps))
      break
    }
    case 'run.failed':
    case 'step.failed':
    case 'tool.call.failed':
    case 'tool.call.denied': {
      add('tool', text(fields['name']))
      const step = count(fields['stepIndex'])
      add('step', step === undefined ? undefined : String(step))
      add('what went wrong', text(fields['message']))
      add('code', text(fields['code']))
      if (typeof fields['retriable'] === 'boolean') {
        add('worth retrying', fields['retriable'] ? 'yes' : 'no')
      }
      break
    }
    case 'run.status.changed': {
      add('now', text(fields['status']))
      break
    }
    case 'step.started':
    case 'step.completed': {
      const step = count(fields['stepIndex'])
      add('step', step === undefined ? undefined : String(step))
      break
    }
    case 'run.cancelled': {
      const pieces = count(fields['deltaCount'])
      add('had arrived', pieces === undefined ? undefined : `${pieces} ${plural(pieces, 'piece')}`)
      const usage = read(read(fields['usage'])['normalized'])
      const output = count(usage['outputTokens'])
      add('tokens back', output === undefined ? undefined : formatTokens(output))
      break
    }
    case 'run.paused': {
      const step = count(fields['stepIndex'])
      add('waiting at step', step === undefined ? undefined : String(step))
      addNode('will carry on from', fields['head'])
      break
    }
    case 'context.assembled': {
      addNode('built from', fields['headNodeId'])
      add('model', text(fields['model']))
      add('provider', text(fields['providerId']))
      const sampling = read(fields['sampling'])
      const temperature = count(sampling['temperature'])
      add('temperature', temperature === undefined ? undefined : String(temperature))
      const room = count(sampling['maxOutputTokens'])
      add('room to answer', room === undefined ? undefined : `${formatTokens(room)} tokens`)
      add('system prompt', restatedText(fields['systemPrompt']))
      const tools = fields['toolSchemaVersions']
      if (Array.isArray(tools) && tools.length > 0) add('tools offered', tools.join(', '))
      const deviations = fields['deviations']
      if (Array.isArray(deviations) && deviations.length > 0) {
        add('assembly had to give way', deviations.map(deviationLine).join(' · '))
      }
      add('can be rebuilt', text(fields['contextIntegrity']))
      break
    }
    case 'model.request.started': {
      add('model', text(fields['model']))
      add('provider', text(fields['providerId']))
      const bytes = count(fields['renderedBytes'])
      add('size of what was sent', bytes === undefined ? undefined : formatBytes(bytes))
      break
    }
    case 'model.request.retried': {
      add('code', text(fields['code']))
      add('what went wrong', text(fields['message']))
      const attempt = count(fields['attempt'])
      add('attempt that failed', attempt === undefined ? undefined : String(attempt))
      const status = count(fields['status'])
      add('http status', status === undefined ? undefined : String(status))
      const asked = count(fields['retryAfterMs'])
      add('provider asked to wait', asked === undefined ? undefined : formatMs(asked))
      const wait = count(fields['delayMs'])
      add('waited', wait === undefined ? undefined : formatMs(wait))
      break
    }
    case 'model.response.completed':
    case 'model.response.failed': {
      const stop = text(fields['stopReason'])
      add('stopped because', stop === undefined ? undefined : stopPhrase(stop))
      add('what went wrong', text(fields['message']))
      const usage = read(read(fields['usage'])['normalized'])
      const input = count(usage['inputTokens'])
      const output = count(usage['outputTokens'])
      add('tokens sent', input === undefined ? undefined : formatTokens(input))
      add('tokens back', output === undefined ? undefined : formatTokens(output))
      const cacheRead = count(usage['cacheReadTokens'])
      add('tokens read from cache', cacheRead === undefined ? undefined : formatTokens(cacheRead))
      const pieces = count(fields['deltaCount'])
      add('arrived in', pieces === undefined ? undefined : `${pieces} ${plural(pieces, 'piece')}`)
      const retries = count(fields['retries'])
      add('attempts retried first', retries === undefined ? undefined : String(retries))
      break
    }
    case 'tool.call.requested': {
      add('tool', text(fields['name']))
      add('asked for', partText(fields['arguments']))
      break
    }
    case 'tool.call.started': {
      add('tool', text(fields['name']))
      if (typeof fields['effectful'] === 'boolean') {
        add('changes something', fields['effectful'] ? 'yes' : 'no')
      }
      if (typeof fields['honorsIdempotencyKey'] === 'boolean') {
        add('safe to run twice', fields['honorsIdempotencyKey'] ? 'yes' : 'no')
      }
      break
    }
    case 'tool.call.completed': {
      add('tool', text(fields['name']))
      add('the answer is a failure', fields['isError'] === true ? 'yes' : undefined)
      add('answered', partText(fields['result']))
      add('ran by', text(read(fields['fulfilledBy'])['kind']))
      break
    }
    case 'tool.call.expired': {
      add('tool', text(fields['name']))
      const waited = count(fields['waitedMs'])
      add('waited', waited === undefined ? undefined : formatMs(waited))
      break
    }
    case 'message.appended': {
      add('who', text(fields['role']))
      addNode('follows', fields['parentNodeId'])
      add('cut off part-way', fields['interrupted'] === true ? 'yes' : undefined)
      const calls = fields['toolCalls']
      if (Array.isArray(calls) && calls.length > 0) {
        add('asks for', calls.map((call) => text(read(call)['name']) ?? 'a tool').join(', '))
      }
      break
    }
    case 'branch.created': {
      add('why', text(fields['reason']))
      addNode('splits after', fields['fromNodeId'])
      break
    }
    case 'path.moved': {
      addNode('from', fields['fromNodeId'])
      addNode('to', fields['toNodeId'])
      break
    }
    case 'conversation.deletion.marked': {
      add('why', text(fields['reason']))
      break
    }
    default: {
      break
    }
  }
  return facts
}

/** One line for something assembly had to do that the tree alone does not explain. */
function deviationLine(deviation: unknown): string {
  const fields = read(deviation)
  return text(fields['kind']) ?? 'something'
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
