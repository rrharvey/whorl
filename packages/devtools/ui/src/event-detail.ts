/**
 * One line of plain detail for a recorded event, read straight off its
 * payload. Every reader is defensive: a payload comes from the log, which may
 * have been written by an older build than this one.
 */

import {
  formatBytes,
  formatExactBytes,
  formatExactMs,
  formatInt,
  formatMs,
  formatTokens,
} from './format.js'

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
      const parts = [verdict === 'error' ? 'error · the check threw' : verdict]
      if (fields['subject'] === 'ending') parts.push('a tool’s ending')
      const retry = read(fields['retry'])
      if (retry['outcome'] === 'retried') parts.push('asked again')
      if (retry['outcome'] === 'fallback') {
        parts.push(`fell back to ${text(retry['applied']) ?? '?'}`)
      }
      if (reasons.length > 0) parts.push(reasons.join(', '))
      const took = count(fields['durationMs'])
      if (took !== undefined) parts.push(`${took}ms`)
      return parts.join(' · ')
    }
    case 'run.completed': {
      const steps = count(fields['stepCount'])
      return steps === undefined ? '' : `${steps} steps`
    }
    case 'run.status.changed': {
      return text(fields['status']) ?? ''
    }
    case 'run.recovered': {
      const action = text(fields['action']) ?? ''
      const calls = Array.isArray(fields['calls']) ? fields['calls'].length : 0
      if (calls === 0) return action
      return `${action} · ${calls} unfinished ${calls === 1 ? 'call' : 'calls'}`
    }
    case 'step.started':
    case 'step.completed': {
      const step = count(fields['stepIndex'])
      return step === undefined ? '' : `step ${step}`
    }
    case 'context.assembled': {
      const model = text(fields['model']) ?? ''
      const from = text(fields['headNodeId'])
      const said = from === undefined ? model : `${model} · from ${from}`
      const notes = Array.isArray(fields['guardrailNotes']) ? fields['guardrailNotes'].length : 0
      if (notes === 0) return said
      return `${said} · ${notes} guardrail ${notes === 1 ? 'note' : 'notes'}`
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
    case 'tool.call.requested': {
      return text(fields['name']) ?? ''
    }
    case 'tool.call.started': {
      const name = text(fields['name']) ?? ''
      const ids = read(fields['batch'])['toolCallIds']
      return Array.isArray(ids) ? `${name} · with ${ids.length - 1} more` : name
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

/**
 * One thing an event recorded. The label is the field's own name in the
 * payload, so a developer can find it in the record and in the code. The value
 * is the recorded value. `hint` says in a plain sentence what the field means,
 * for the hover.
 */
export interface EventFact {
  readonly label: string
  readonly value: string
  readonly hint?: string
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
    case 'refusal': {
      return 'it refused'
    }
    default: {
      return reason
    }
  }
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
 * Everything the selected event says, one line per recorded field, with node
 * ids resolved to the message they name. A field the event did not record
 * gets no line. An empty row would read as "recorded, and empty", which is a
 * different fact.
 */
export function eventFacts(type: string, payload: unknown, nodeLabel: NodeLabel): EventFact[] {
  const fields = read(payload)
  const facts: EventFact[] = []
  const add = (label: string, value: string | undefined, hint?: string): void => {
    if (value === undefined || value === '') return
    facts.push({ label, value, ...(hint === undefined ? {} : { hint }) })
  }
  const addNode = (label: string, id: unknown, hint?: string): void => {
    const nodeId = text(id)
    if (nodeId !== undefined) add(label, nodeLabel(nodeId) ?? nodeId, hint)
  }
  const addCount = (label: string, value: unknown, hint?: string): void => {
    const found = count(value)
    add(label, found === undefined ? undefined : formatInt(found), hint)
  }
  const addMs = (label: string, value: unknown, hint?: string): void => {
    const found = count(value)
    add(label, found === undefined ? undefined : formatExactMs(found), hint)
  }
  const addFlag = (label: string, value: unknown, hint?: string): void => {
    if (typeof value === 'boolean') add(label, String(value), hint)
  }
  const addUsage = (): void => {
    const usage = read(read(fields['usage'])['normalized'])
    addCount('usage.normalized.inputTokens', usage['inputTokens'], 'Tokens the request sent.')
    addCount('usage.normalized.outputTokens', usage['outputTokens'], 'Tokens the model wrote.')
    addCount(
      'usage.normalized.cacheReadTokens',
      usage['cacheReadTokens'],
      'Tokens the provider read from its cache and did not process again.',
    )
    addCount(
      'usage.normalized.cacheWriteTokens',
      usage['cacheWriteTokens'],
      'Tokens the provider wrote to its cache for a later request to read.',
    )
  }

  switch (type) {
    case 'run.started': {
      add('runKind', text(fields['runKind']), 'What kind of work the run is.')
      add('agent', text(fields['agent']))
      const provenance = read(fields['eval'])
      add('eval.sourceRunId', text(provenance['sourceRunId']), 'The run this one copies.')
      add('eval.sourceCaseRef', text(provenance['sourceCaseRef']), 'The case this run came from.')
      break
    }
    case 'conversation.agent.bound': {
      add('agent', text(fields['agent']))
      break
    }
    case 'run.completed': {
      addCount('stepCount', fields['stepCount'], 'How many steps the run took.')
      break
    }
    case 'run.failed':
    case 'step.failed':
    case 'tool.call.failed':
    case 'tool.call.denied': {
      add('name', text(fields['name']), 'The tool.')
      addCount('stepIndex', fields['stepIndex'])
      add('code', text(fields['code']))
      add('message', text(fields['message']), 'What went wrong.')
      addFlag('retriable', fields['retriable'], 'Whether trying again could work.')
      break
    }
    case 'run.status.changed': {
      add('status', text(fields['status']))
      break
    }
    case 'step.started':
    case 'step.completed': {
      addCount('stepIndex', fields['stepIndex'])
      break
    }
    case 'run.cancelled': {
      addCount(
        'deltaCount',
        fields['deltaCount'],
        'How many pieces of the answer had arrived when the run was cancelled.',
      )
      addUsage()
      break
    }
    case 'run.paused': {
      addCount('stepIndex', fields['stepIndex'], 'The step the run is waiting at.')
      addNode('head', fields['head'], 'The message the run carries on from.')
      add('waitingFor', text(fields['waitingFor']))
      break
    }
    case 'run.recovered': {
      add('action', text(fields['action']), 'Whether recovery ended the run or carried it on.')
      addCount('stepIndex', fields['stepIndex'], 'The last step the run had started.')
      const calls = fields['calls']
      if (Array.isArray(calls) && calls.length > 0) {
        add(
          'calls',
          calls
            .map((call: unknown) => {
              const entry = read(call)
              return `${text(entry['name']) ?? '?'}: ${text(entry['reconciliation']) ?? '?'}, ${text(entry['action']) ?? '?'}`
            })
            .join(' · '),
          'Each call the crash left unfinished, and what recovery did with it.',
        )
      }
      break
    }
    case 'context.assembled': {
      addNode('headNodeId', fields['headNodeId'], 'The message the request was built from.')
      add('model', text(fields['model']))
      add('providerId', text(fields['providerId']))
      const modelSettings = read(fields['modelSettings'])
      const temperature = count(modelSettings['temperature'])
      add('modelSettings.temperature', temperature === undefined ? undefined : String(temperature))
      addCount(
        'modelSettings.maxOutputTokens',
        modelSettings['maxOutputTokens'],
        'The most tokens the model may write in its answer.',
      )
      add('systemPrompt', restatedText(fields['systemPrompt']))
      const tools = fields['toolSchemaVersions']
      if (Array.isArray(tools) && tools.length > 0) {
        add('toolSchemaVersions', tools.join(', '), 'The tools the request offered.')
      }
      const deviations = fields['deviations']
      if (Array.isArray(deviations) && deviations.length > 0) {
        add(
          'deviations',
          deviations.map(deviationLine).join(' · '),
          'What assembly did that the conversation tree does not imply.',
        )
      }
      add(
        'contextIntegrity',
        text(fields['contextIntegrity']),
        'Whether the request can be rebuilt from the record.',
      )
      add('renderedHash', text(fields['renderedHash']), 'The hash of the bytes that were sent.')
      break
    }
    case 'model.request.started': {
      add('model', text(fields['model']))
      add('providerId', text(fields['providerId']))
      const bytes = count(fields['renderedBytes'])
      add(
        'renderedBytes',
        bytes === undefined ? undefined : formatExactBytes(bytes),
        'The size of the request body.',
      )
      break
    }
    case 'model.request.retried': {
      addCount('attempt', fields['attempt'], 'The attempt that failed.')
      add('code', text(fields['code']))
      add('message', text(fields['message']), 'What went wrong.')
      addCount('status', fields['status'], "The provider's HTTP status.")
      addMs('retryAfterMs', fields['retryAfterMs'], 'How long the provider asked to wait.')
      addMs('delayMs', fields['delayMs'], 'How long the run waited before the next attempt.')
      break
    }
    case 'model.response.completed':
    case 'model.response.failed': {
      const stop = text(fields['stopReason'])
      add(
        'stopReason',
        stop,
        stop === undefined ? undefined : `The model stopped because ${stopPhrase(stop)}.`,
      )
      add('code', text(fields['code']))
      add('message', text(fields['message']), 'What went wrong.')
      addUsage()
      addCount('deltaCount', fields['deltaCount'], 'How many pieces the answer arrived in.')
      addCount('retries', fields['retries'], 'Attempts that failed and were sent again first.')
      break
    }
    case 'tool.call.requested': {
      add('name', text(fields['name']), 'The tool.')
      add('arguments', partText(fields['arguments']))
      break
    }
    case 'tool.call.started': {
      add('name', text(fields['name']), 'The tool.')
      addFlag('effectful', fields['effectful'], 'Whether the tool changes something.')
      addFlag(
        'honorsIdempotencyKey',
        fields['honorsIdempotencyKey'],
        'Whether the tool is safe to run twice with the same key.',
      )
      const batch = read(fields['batch'])
      const ids = batch['toolCallIds']
      if (Array.isArray(ids)) {
        add(
          'batch',
          ids.filter((id) => typeof id === 'string').join(', '),
          'The calls that ran at the same time as this one, in the order the model asked.',
        )
        add(
          'concurrency',
          count(batch['concurrency'])?.toString(),
          'How many of the batch could run at once.',
        )
      }
      break
    }
    case 'tool.call.completed': {
      add('name', text(fields['name']), 'The tool.')
      addFlag('isError', fields['isError'], 'Whether the tool marked its answer as a failure.')
      add('result', partText(fields['result']))
      addMs('durationMs', fields['durationMs'], 'How long the tool ran, by its own measure.')
      add('fulfilledBy', text(read(fields['fulfilledBy'])['kind']), 'What produced the answer.')
      break
    }
    case 'tool.call.expired': {
      add('name', text(fields['name']), 'The tool.')
      addMs('waitedMs', fields['waitedMs'], 'How long the call waited for an answer.')
      addMs('timeoutMs', fields['timeoutMs'], 'How long the call was allowed to wait.')
      break
    }
    case 'message.appended': {
      add('role', text(fields['role']))
      addNode('parentNodeId', fields['parentNodeId'], 'The message this one follows.')
      addFlag('interrupted', fields['interrupted'], 'Whether the message was cut off part-way.')
      const calls = fields['toolCalls']
      if (Array.isArray(calls) && calls.length > 0) {
        add(
          'toolCalls',
          calls.map((call) => text(read(call)['name']) ?? 'a tool').join(', '),
          'The tools the message asks for.',
        )
      }
      break
    }
    case 'branch.created': {
      add('reason', text(fields['reason']))
      addNode('fromNodeId', fields['fromNodeId'], 'The message the branch splits after.')
      break
    }
    case 'path.moved': {
      addNode('fromNodeId', fields['fromNodeId'])
      addNode('toNodeId', fields['toNodeId'])
      break
    }
    case 'conversation.deletion.marked': {
      add('reason', text(fields['reason']))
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
