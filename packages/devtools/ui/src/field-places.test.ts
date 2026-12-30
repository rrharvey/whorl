/**
 * Where the dev tools show each field Whorl records.
 *
 * Leaving a recorded field off the screen misleads a developer: they read the
 * screen as the whole record. So every field of every event type, and of the
 * envelope every event carries, is listed here with the place it shows. The
 * type below is built from the payload types themselves, so a field added to
 * a payload fails the type check until someone says where it shows, and a
 * new event type fails the test below.
 *
 * The Events view shows every event's payload and envelope in full. The
 * places named here are the ones a reader of the chat and the inspector
 * meets first.
 */

import type * as Conversation from '@rharvey/whorl/conversation'
import { EVENT_TYPES, type DurableEvent } from '@rharvey/whorl/events'
import type * as Run from '@rharvey/whorl/run'
import { describe, expect, it } from 'vitest'

/** The payload each event type carries. */
interface Payloads {
  'run.started': Run.RunStartedPayload
  'run.completed': Run.RunCompletedPayload
  'run.failed': Run.Failure
  'run.cancelled': Run.RunCancelledPayload
  'run.paused': Run.RunPausedPayload
  'run.recovered': Run.RunRecoveredPayload
  'run.status.changed': Run.RunStatusChangedPayload
  'step.started': Run.StepStartedPayload
  'step.completed': Run.StepStartedPayload
  'step.failed': Run.StepFailedPayload
  'context.assembled': Run.ContextAssembledPayload
  'context.compacted': Run.ContextCompactedPayload
  'context.state.appended': Run.ContextStateAppendedPayload
  'context.state.denied': Run.ContextStateDeniedPayload
  'model.request.started': Run.ModelRequestStartedPayload
  'model.request.retried': Run.ModelRequestRetriedPayload
  'model.request.abandoned': Run.ModelRequestAbandonedPayload
  'model.response.completed': Run.ModelResponseCompletedPayload
  'model.response.failed': Run.ModelResponseFailedPayload
  'model.output.delta': Run.ModelDeltaPayload
  'model.reasoning.delta': Run.ModelDeltaPayload
  'message.appended': Conversation.MessageNode
  'branch.created': Conversation.BranchCreatedPayload
  'path.moved': Conversation.PathMovedPayload
  'conversation.agent.bound': Conversation.ConversationAgentBoundPayload
  'conversation.archived': Conversation.ConversationArchivePayload
  'conversation.unarchived': Conversation.ConversationArchivePayload
  'conversation.deletion.marked': Conversation.ConversationDeletionMarkedPayload
  'tool.call.requested': Run.ToolCallRequestedPayload
  'tool.call.authorized': Run.ToolCallAuthorizedPayload
  'tool.call.denied': Run.Failure
  'tool.call.started': Run.ToolCallStartedPayload
  'tool.call.completed': Run.ToolCallCompletedPayload
  'tool.call.failed': Run.ToolCallFailedPayload
  'tool.call.expired': Run.ToolCallExpiredPayload
  'tool.arguments.delta': Run.ModelDeltaPayload
  'run.progress': Run.RunProgressPayload
  'guardrail.evaluated': Run.GuardrailEvaluatedPayload
}

/** Every key of a payload, across each member when the payload is a union. */
type KeysOf<P> = P extends unknown ? keyof P & string : never

/** The places on screen a field can show. */
const AT = {
  runRow: 'inspector › run row: outcome, figures, and a failure note under it',
  runFacts: 'inspector › run › start and end',
  stepRow: 'inspector › step row, and a failure note under it',
  request: 'inspector › step › Request',
  response: 'inspector › step › Response',
  usage: 'inspector › step › Usage',
  stepTiming: 'inspector › step › Timing',
  toolInput: 'inspector › tool call › Input',
  toolOutput: 'inspector › tool call › Output',
  toolTiming: 'inspector › tool call › Timing',
  conversation: 'inspector › conversation › conversation events',
  header: 'the conversation header',
  message: 'chat › the message, and its inspect detail',
  events: 'Events view › event detail',
  // Deltas go to live clients only. The durable event after them carries the
  // same content, so there is nothing in the log for the screen to show.
  liveOnly: 'not stored: the durable event that follows carries the same content',
} as const

type Place = (typeof AT)[keyof typeof AT]

type Places = {
  readonly [T in keyof Payloads]: {
    readonly [F in KeysOf<Payloads[T]>]-?: Place | readonly Place[]
  }
}

const FAILURE = { code: AT.runRow, message: AT.runRow, retriable: AT.runRow } as const
const DELTA = { anchorId: AT.liveOnly, deltaIndex: AT.liveOnly, text: AT.liveOnly } as const

const PLACES: Places = {
  'run.started': { agent: AT.runFacts, eval: AT.runFacts, runKind: AT.runFacts },
  'run.completed': { endedBy: AT.runFacts, stepCount: AT.runFacts },
  'run.failed': { ...FAILURE, retriable: [AT.runRow, AT.runFacts] },
  'run.cancelled': {
    deltaCount: AT.runFacts,
    firstTokenAt: AT.runFacts,
    lastTokenAt: AT.runFacts,
    parts: AT.runFacts,
    usage: AT.runFacts,
  },
  'run.paused': { head: AT.runFacts, stepIndex: AT.runFacts, waitingFor: AT.runFacts },
  'run.recovered': { action: AT.events, stepIndex: AT.events, calls: AT.events },
  'run.status.changed': {
    runId: AT.runFacts,
    status: AT.runFacts,
    toolCallId: AT.runFacts,
    waitingFor: AT.runFacts,
  },
  'step.started': { stepIndex: AT.stepTiming },
  'step.completed': { stepIndex: AT.stepTiming },
  'step.failed': {
    code: AT.stepRow,
    message: AT.stepRow,
    retriable: AT.stepRow,
    stepIndex: AT.stepRow,
  },
  'context.assembled': {
    assembledAt: AT.request,
    assemblyPolicyId: AT.request,
    assemblyPolicyVersion: AT.request,
    budgetEstimatorVersion: AT.request,
    cacheBreakpoint: AT.request,
    contextIntegrity: AT.request,
    dataNotice: AT.request,
    deviations: [AT.request, AT.runFacts],
    guardrailNotes: AT.request,
    headNodeId: AT.request,
    includeDate: AT.request,
    includeInterrupted: AT.request,
    memberRendererVersions: AT.request,
    model: AT.request,
    placementPolicy: AT.request,
    proposalHookVersions: AT.request,
    providerId: AT.request,
    reducerVersion: AT.request,
    replySchema: AT.request,
    renderedHash: AT.request,
    rendererVersion: AT.request,
    resolverVersions: AT.request,
    restatementSteps: AT.request,
    rngSeed: AT.request,
    modelSettings: AT.request,
    skills: AT.request,
    slotBlockPosition: AT.request,
    slotOrderingVersions: AT.request,
    slots: AT.request,
    substitutions: AT.request,
    systemPrompt: AT.request,
    systemPromptVersion: AT.request,
    toolChoice: AT.request,
    toolSchemaVersions: AT.request,
    tools: AT.request,
  },
  'context.compacted': { runId: AT.request, substitutions: [AT.request, AT.message] },
  'context.state.appended': {
    anchor: [AT.toolOutput, AT.conversation],
    initiator: [AT.toolOutput, AT.conversation],
    key: [AT.toolOutput, AT.conversation],
    member: [AT.toolOutput, AT.conversation],
    op: [AT.toolOutput, AT.conversation],
    scope: [AT.toolOutput, AT.conversation],
    slot: [AT.toolOutput, AT.conversation],
  },
  'context.state.denied': {
    anchor: [AT.toolOutput, AT.conversation],
    initiator: [AT.toolOutput, AT.conversation],
    key: [AT.toolOutput, AT.conversation],
    member: [AT.toolOutput, AT.conversation],
    op: [AT.toolOutput, AT.conversation],
    reason: [AT.toolOutput, AT.conversation],
    scope: [AT.toolOutput, AT.conversation],
    slot: [AT.toolOutput, AT.conversation],
  },
  'model.request.started': {
    model: [AT.stepRow, AT.request],
    providerId: AT.request,
    renderedBytes: [AT.request, AT.usage],
  },
  'model.request.retried': {
    attempt: AT.stepTiming,
    code: AT.stepTiming,
    delayMs: AT.stepTiming,
    message: AT.stepTiming,
    retryAfterMs: AT.stepTiming,
    status: AT.stepTiming,
  },
  'model.request.abandoned': { code: AT.response, message: AT.response, retriable: AT.response },
  'model.response.completed': {
    deltaCount: AT.response,
    firstTokenAt: AT.stepTiming,
    lastTokenAt: AT.stepTiming,
    missedToolCall: AT.response,
    invalidReply: AT.response,
    retries: AT.stepTiming,
    stopReason: [AT.stepRow, AT.response],
    usage: [AT.stepRow, AT.usage, AT.response],
  },
  'model.response.failed': {
    code: AT.response,
    deltaCount: AT.response,
    firstTokenAt: AT.stepTiming,
    lastTokenAt: AT.stepTiming,
    message: AT.response,
    parts: AT.response,
    retriable: AT.response,
    retries: AT.stepTiming,
    usage: AT.usage,
  },
  'model.output.delta': DELTA,
  'model.reasoning.delta': DELTA,
  'message.appended': {
    fromToolCall: AT.message,
    interrupted: AT.message,
    isError: AT.message,
    nodeId: AT.message,
    parentNodeId: AT.message,
    parts: [AT.message, AT.response],
    reasoning: [AT.message, AT.response, AT.request],
    role: AT.message,
    skills: AT.message,
    toolCallId: AT.message,
    toolCalls: [AT.message, AT.toolInput],
  },
  'branch.created': { fromNodeId: AT.conversation, reason: AT.conversation },
  'path.moved': { fromNodeId: AT.conversation, toNodeId: AT.conversation },
  'conversation.agent.bound': { agent: AT.conversation },
  'conversation.archived': {},
  'conversation.unarchived': {},
  'conversation.deletion.marked': { reason: AT.conversation },
  'tool.call.requested': {
    arguments: AT.toolInput,
    candidateIds: AT.toolInput,
    name: AT.toolInput,
  },
  'tool.call.authorized': { decidedBy: AT.toolOutput },
  'tool.call.denied': { code: AT.toolOutput, message: AT.toolOutput, retriable: AT.toolOutput },
  'tool.call.started': {
    batch: [AT.toolOutput, AT.toolTiming],
    effectful: AT.toolOutput,
    honorsIdempotencyKey: AT.toolInput,
    idempotencyKey: AT.toolInput,
    name: AT.toolInput,
  },
  'tool.call.completed': {
    durationMs: [AT.toolOutput, AT.toolTiming],
    endTurn: AT.toolOutput,
    fulfilledBy: AT.toolOutput,
    isError: AT.toolOutput,
    name: AT.toolInput,
    result: AT.toolOutput,
    slots: AT.toolOutput,
  },
  'tool.call.failed': {
    code: AT.toolOutput,
    durationMs: AT.toolOutput,
    fulfilledBy: AT.toolOutput,
    message: AT.toolOutput,
    name: AT.toolInput,
    retriable: AT.toolOutput,
  },
  'tool.call.expired': {
    name: AT.toolInput,
    runId: AT.toolOutput,
    timeoutMs: AT.toolOutput,
    waitedMs: AT.toolOutput,
  },
  'tool.arguments.delta': DELTA,
  'run.progress': { data: AT.liveOnly, index: AT.liveOnly },
  'guardrail.evaluated': {
    durationMs: AT.response,
    fromToolCall: AT.response,
    guardrailId: AT.response,
    guardrailVersion: AT.response,
    headNodeId: AT.response,
    note: AT.response,
    reasons: AT.response,
    retry: AT.response,
    stepIndex: AT.response,
    subject: AT.response,
    toolCallIds: AT.response,
    verdict: AT.response,
    withheld: AT.response,
  },
}

/** The envelope every event carries, around its payload. */
const ENVELOPE: {
  readonly [F in Exclude<KeysOf<DurableEvent>, 'payload'>]-?: Place | readonly Place[]
} = {
  id: [AT.message, AT.events],
  seq: [AT.message, AT.stepTiming, AT.toolTiming, AT.events],
  ts: [AT.message, AT.stepTiming, AT.toolTiming],
  type: [AT.stepTiming, AT.toolTiming, AT.events],
  durability: AT.events,
  ev: [AT.message, AT.events],
  v: [AT.message, AT.events],
  traceId: [AT.runFacts, AT.message],
  tenantId: [AT.message, AT.events],
  conversationId: [AT.header, AT.message],
  runId: [AT.runRow, AT.runFacts],
  stepId: [AT.response, AT.events],
  toolCallId: [AT.toolInput, AT.message],
  initiator: [AT.runFacts, AT.message],
  principal: [AT.runFacts, AT.message],
  causedBy: [AT.message, AT.events],
  fulfilledBy: [AT.toolOutput, AT.message],
  parentRunId: [AT.runFacts, AT.message],
}

describe('where each recorded field shows', () => {
  it('names a place for every event type Whorl writes or defines', () => {
    const listed = Object.keys(PLACES).toSorted()
    const known = EVENT_TYPES.map((info) => info.type).toSorted()
    expect(listed).toStrictEqual(known)
  })

  it('names only places that are in the list, for the payloads and the envelope alike', () => {
    // The types already make every field name a place. This catches a place
    // typed out by hand, which the list would not know.
    const known = new Set<string>(Object.values(AT))
    const tables = [...Object.entries(PLACES), ['envelope', ENVELOPE] as const]
    const unknown = tables.flatMap(([type, fields]) =>
      Object.entries(fields).flatMap(([field, place]: [string, Place | readonly Place[]]) =>
        (typeof place === 'string' ? [place] : place)
          .filter((one) => !known.has(one))
          .map((one) => `${type}.${field}: ${one}`),
      ),
    )
    expect(unknown).toStrictEqual([])
  })
})
