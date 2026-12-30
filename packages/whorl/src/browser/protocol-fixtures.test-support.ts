/**
 * The protocol fixtures, built from raw events.
 *
 * Each fixture in `packages/whorl/protocol/fixtures/` is written from here.
 * Every event starts as a raw `WhorlEvent`, typed against the real event types
 * in `whorl/run` and `whorl/conversation`, and reaches the fixture through the
 * real `toClientEvent`. So a change to an event type breaks the build here, and
 * a change to what the projection sends changes the fixture files, which the
 * fixture test then reports.
 *
 * The order of frames in each connection copies what the reference host was
 * seen to send for the same kind of turn. Ids are short and readable on
 * purpose, so a person comparing a client's output against a fixture can
 * follow it.
 *
 * The `expect` blocks are written by hand. They state what the reference
 * client must fold each connection into, and the fixture test checks that it
 * does.
 */

import type { ClientEvent, ClientMessageNode } from '../client/index.js'
import { CLIENT_PROTOCOL_VERSION, toClientEvent } from '../client/index.js'
import {
  BRANCH_CREATED,
  CONVERSATION_DELETION_MARKED,
  CONVERSATION_DELETION_MARKED_VERSION,
  MESSAGE_APPENDED,
  PATH_MOVED,
  type BranchCreated,
  type BranchReason,
  type DeletionReason,
  type MessageAppended,
  type MessageNode,
  type PathMoved,
  type ToolCall,
} from '../conversation/index.js'
import { type ConversationDeletionMarked } from '../conversation/events.js'
import {
  conversationId,
  nodeId,
  principalId,
  runId,
  stepId,
  tenantId,
  toolCallId,
  traceId,
  type ContentPart,
  type ConversationId,
  type EventId,
  type Initiator,
  type JsonValue,
  type RunId,
  type StepId,
  type ToolCallId,
  type WhorlEvent,
} from '../events/index.js'
import { ENVELOPE_VERSION } from '../events/envelope.js'
import { eventId } from '../events/ids.js'
import {
  CONTEXT_COMPACTED,
  CONTEXT_COMPACTED_VERSION,
  inlineText,
  MODEL_OUTPUT_DELTA,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  RUN_STATUS_CHANGED,
  RUN_STATUS_CHANGED_VERSION,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_EXPIRED_VERSION,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  RUN_PROGRESS,
  type ContextCompacted,
  type FulfilledBy,
  type PauseReason,
  type ModelOutputDelta,
  type ModelResponseCompleted,
  type ModelResponseFailed,
  type RunCancelled,
  type RunCompleted,
  type RunFailed,
  type RunPaused,
  type RunStarted,
  type RunStatusChangedPayload,
  type StepCompleted,
  type StepFailed,
  type StepStarted,
  type ToolCallAuthorized,
  type ToolCallCompleted,
  type ToolCallDenied,
  type ToolCallFailed,
  type ToolCallRequested,
  type ToolCallStarted,
  type RunProgress,
} from '../run/index.js'
import { type RunStatusChanged, type ToolCallExpired } from '../run/events.js'
import type { StreamQuery } from './resume.js'

// ── The fixture file shape. `protocol/fixture.schema.json` describes the same. ──

export interface FixtureFrame {
  readonly event: string
  readonly id?: number
  readonly data: unknown
}

export interface ExpectedDelta {
  readonly anchorId: string
  readonly runId: string
  readonly stepId?: string
  readonly text: string
  readonly lastIndex: number
}

export interface ExpectedToolCall {
  readonly toolCallId: string
  readonly runId?: string
  readonly name?: string
  readonly status: string
  readonly arguments?: unknown
  readonly progress?: unknown
}

export interface Expectation {
  readonly tree: {
    readonly nodes: readonly ClientMessageNode[]
    readonly children: Readonly<Record<string, readonly string[]>>
    readonly roots: readonly string[]
    readonly branches: readonly { readonly fromNodeId: string; readonly reason: string }[]
    readonly head: string | null
  }
  readonly currentPath: readonly string[]
  readonly provisional: {
    readonly deltas: readonly ExpectedDelta[]
    readonly toolCalls: readonly ExpectedToolCall[]
    readonly progress?: { readonly runId: string; readonly data: unknown }
  }
  readonly position: {
    readonly conversationSeq: number
    readonly runSeq: number
    readonly runId: string | null
  }
}

export interface Checkpoint {
  /** How many of the connection's frames have been read when this holds. */
  readonly after: number
  readonly note: string
  readonly expect: Expectation
}

export interface FixtureConnection {
  readonly note: string
  readonly request: StreamQuery
  readonly frames: readonly FixtureFrame[]
  /** At least one, and the last one sits after the connection's last frame. */
  readonly checkpoints: readonly Checkpoint[]
}

export interface Fixture {
  readonly name: string
  readonly description: string
  /** The protocol version the fixture proves, sent as the `Whorl-Protocol` header. */
  readonly protocol: number
  readonly conversationId: string
  readonly connections: readonly FixtureConnection[]
}

// ── Raw events ──

const BASE_TS = 1_770_000_000_000
const TENANT = tenantId('tenant_1')
const PRINCIPAL = principalId('usr_1')
const TRACE = traceId('trace_1')

/** The pieces of a tool call the fixtures reuse: the call itself, as the model asked for it. */
export function call(id: string, name: string, args: string): ToolCall {
  return {
    toolCallId: toolCallId(id),
    name,
    arguments: inlineText(args, ['tool-io'], 'application/json'),
  }
}

interface Common {
  readonly id: EventId
  readonly ev: number
  readonly v: number
  readonly conversationId: ConversationId
  readonly ts: number
  readonly traceId: typeof TRACE
  readonly tenantId: typeof TENANT
  readonly initiator: Initiator
  readonly principal: typeof PRINCIPAL
  readonly causedBy?: EventId
}

/**
 * Mints raw events for one conversation, numbering each stream the way its
 * single writer would: the conversation's from 1, and each run's from 1.
 */
export class RawEvents {
  readonly conversationId: ConversationId
  #count = 0
  #conversationSeq = 0
  readonly #runSeq = new Map<RunId, number>()

  constructor(conversation: string) {
    this.conversationId = conversationId(conversation)
  }

  #common(initiator: Initiator, causedBy: EventId | undefined, version = 1): Common {
    this.#count += 1
    return {
      id: eventId(`evt_${String(this.#count).padStart(2, '0')}`),
      ev: ENVELOPE_VERSION,
      v: version,
      conversationId: this.conversationId,
      ts: BASE_TS + this.#count * 100,
      traceId: TRACE,
      tenantId: TENANT,
      initiator,
      principal: PRINCIPAL,
      ...(causedBy === undefined ? {} : { causedBy }),
    }
  }

  #nextConversationSeq(): number {
    this.#conversationSeq += 1
    return this.#conversationSeq
  }

  #nextRunSeq(run: RunId): number {
    const seq = (this.#runSeq.get(run) ?? 0) + 1
    this.#runSeq.set(run, seq)
    return seq
  }

  /**
   * Spends run seqs on events the client never receives, `context.assembled`
   * and `model.request.started`, and returns the second one's id. That id is
   * the anchor every delta of the model answer names.
   */
  modelRequest(run: RunId): EventId {
    this.#nextRunSeq(run)
    this.#nextRunSeq(run)
    this.#count += 2
    return eventId(`evt_${String(this.#count).padStart(2, '0')}`)
  }

  // Conversation scope.

  message(node: MessageNode, initiator: Initiator, causedBy?: EventId): MessageAppended {
    return {
      ...this.#common(initiator, causedBy),
      type: MESSAGE_APPENDED,
      durability: 'durable',
      seq: this.#nextConversationSeq(),
      payload: node,
    }
  }

  user(node: string, text: string, parent?: string): MessageAppended {
    return this.message(
      {
        nodeId: nodeId(node),
        ...(parent === undefined ? {} : { parentNodeId: nodeId(parent) }),
        role: 'user',
        parts: [inlineText(text, ['user-content'])],
      },
      'user',
    )
  }

  assistant(
    node: string,
    parent: string,
    causedBy: EventId,
    body: {
      readonly text?: string
      readonly toolCalls?: readonly ToolCall[]
      readonly interrupted?: boolean
      readonly fromToolCall?: ToolCallId
    },
  ): MessageAppended {
    const parts: ContentPart[] =
      body.text === undefined ? [] : [inlineText(body.text, ['model-output'])]
    return this.message(
      {
        nodeId: nodeId(node),
        parentNodeId: nodeId(parent),
        role: 'assistant',
        parts,
        ...(body.interrupted === undefined ? {} : { interrupted: body.interrupted }),
        ...(body.toolCalls === undefined ? {} : { toolCalls: body.toolCalls }),
        ...(body.fromToolCall === undefined ? {} : { fromToolCall: body.fromToolCall }),
      },
      // A tool's result wrote the answer, so no model did.
      body.fromToolCall === undefined ? 'model' : 'system',
      causedBy,
    )
  }

  toolResult(
    node: string,
    parent: string,
    causedBy: EventId,
    answered: ToolCall,
    text: string,
    isError = false,
  ): MessageAppended {
    return this.message(
      {
        nodeId: nodeId(node),
        parentNodeId: nodeId(parent),
        role: 'tool',
        parts: [inlineText(text, ['tool-io'])],
        toolCallId: answered.toolCallId,
        ...(isError ? { isError } : {}),
      },
      'model',
      causedBy,
    )
  }

  branch(from: string, reason: BranchReason): BranchCreated {
    return {
      ...this.#common('user', undefined),
      type: BRANCH_CREATED,
      durability: 'durable',
      seq: this.#nextConversationSeq(),
      payload: { fromNodeId: nodeId(from), reason },
    }
  }

  path(to: string, from: string): PathMoved {
    return {
      ...this.#common('user', undefined),
      type: PATH_MOVED,
      durability: 'durable',
      seq: this.#nextConversationSeq(),
      payload: { fromNodeId: nodeId(from), toNodeId: nodeId(to) },
    }
  }

  status(
    run: RunId,
    status: RunStatusChangedPayload['status'],
    causedBy?: EventId,
    waitingOn?: ToolCallId,
    waitingFor?: PauseReason,
  ): RunStatusChanged {
    return {
      ...this.#common('system', causedBy, RUN_STATUS_CHANGED_VERSION),
      type: RUN_STATUS_CHANGED,
      durability: 'durable',
      seq: this.#nextConversationSeq(),
      payload: {
        runId: run,
        status,
        ...(waitingOn === undefined ? {} : { toolCallId: waitingOn }),
        ...(waitingFor === undefined ? {} : { waitingFor }),
      },
    }
  }

  expired(run: RunId, name: string): ToolCallExpired {
    return {
      ...this.#common('system', undefined, TOOL_CALL_EXPIRED_VERSION),
      type: TOOL_CALL_EXPIRED,
      durability: 'durable',
      seq: this.#nextConversationSeq(),
      payload: { name, runId: run, waitedMs: 3_600_000, timeoutMs: 3_600_000 },
    }
  }

  deletionMarked(reason: DeletionReason): ConversationDeletionMarked {
    return {
      ...this.#common('user', undefined, CONVERSATION_DELETION_MARKED_VERSION),
      type: CONVERSATION_DELETION_MARKED,
      durability: 'durable',
      seq: this.#nextConversationSeq(),
      payload: { reason },
    }
  }

  // Run scope.

  #run(run: RunId, causedBy: EventId | undefined, refs: { step?: StepId; call?: ToolCallId }) {
    return {
      ...this.#common('system', causedBy),
      runId: run,
      ...(refs.step === undefined ? {} : { stepId: refs.step }),
      ...(refs.call === undefined ? {} : { toolCallId: refs.call }),
      durability: 'durable' as const,
      seq: this.#nextRunSeq(run),
    }
  }

  runStarted(run: RunId, causedBy: EventId): RunStarted {
    return {
      ...this.#run(run, causedBy, {}),
      type: RUN_STARTED,
      payload: { runKind: 'conversation' },
    }
  }

  stepStarted(run: RunId, step: StepId, stepIndex: number, causedBy: EventId): StepStarted {
    return { ...this.#run(run, causedBy, { step }), type: STEP_STARTED, payload: { stepIndex } }
  }

  stepCompleted(run: RunId, step: StepId, stepIndex: number, causedBy: EventId): StepCompleted {
    return { ...this.#run(run, causedBy, { step }), type: STEP_COMPLETED, payload: { stepIndex } }
  }

  stepFailed(
    run: RunId,
    stepIndex: number,
    causedBy: EventId,
    failure: { readonly code: string; readonly message: string; readonly retriable?: boolean },
  ): StepFailed {
    return {
      ...this.#run(run, causedBy, {}),
      type: STEP_FAILED,
      payload: { ...failure, stepIndex },
    }
  }

  delta(
    run: RunId,
    step: StepId,
    anchor: EventId,
    deltaIndex: number,
    text: string,
  ): ModelOutputDelta {
    return {
      ...this.#common('model', anchor),
      runId: run,
      stepId: step,
      type: MODEL_OUTPUT_DELTA,
      durability: 'transient',
      payload: { anchorId: anchor, deltaIndex, text },
    }
  }

  responseCompleted(
    run: RunId,
    step: StepId,
    anchor: EventId,
    stopReason: 'end' | 'tool-use',
    deltaCount: number,
  ): ModelResponseCompleted {
    return {
      ...this.#run(run, anchor, { step }),
      type: MODEL_RESPONSE_COMPLETED,
      payload: {
        stopReason,
        usage: {
          normalized: { inputTokens: 412, outputTokens: 38 },
          provider: { input_tokens: 412, output_tokens: 38 },
        },
        firstTokenAt: BASE_TS + 250,
        lastTokenAt: BASE_TS + 900,
        deltaCount,
      },
    }
  }

  responseFailed(
    run: RunId,
    step: StepId,
    anchor: EventId,
    failure: { readonly code: string; readonly message: string },
    partial: string,
    deltaCount: number,
  ): ModelResponseFailed {
    return {
      ...this.#run(run, anchor, { step }),
      type: MODEL_RESPONSE_FAILED,
      payload: {
        ...failure,
        retriable: false,
        parts: [inlineText(partial, ['model-output'])],
        deltaCount,
      },
    }
  }

  toolRequested(run: RunId, step: StepId, asked: ToolCall, causedBy: EventId): ToolCallRequested {
    return {
      ...this.#run(run, causedBy, { step, call: asked.toolCallId }),
      type: TOOL_CALL_REQUESTED,
      payload: { name: asked.name, arguments: asked.arguments },
    }
  }

  toolAuthorized(run: RunId, step: StepId, asked: ToolCall, causedBy: EventId): ToolCallAuthorized {
    return {
      ...this.#run(run, causedBy, { step, call: asked.toolCallId }),
      type: TOOL_CALL_AUTHORIZED,
      payload: { decidedBy: 'human' },
    }
  }

  toolDenied(
    run: RunId,
    step: StepId,
    asked: ToolCall,
    causedBy: EventId,
    failure = { code: 'unknown-tool', message: `no tool named ${asked.name} is declared` },
  ): ToolCallDenied {
    return {
      ...this.#run(run, causedBy, { step, call: asked.toolCallId }),
      type: TOOL_CALL_DENIED,
      payload: failure,
    }
  }

  toolStarted(
    run: RunId,
    step: StepId,
    asked: ToolCall,
    causedBy: EventId,
    effectful = false,
  ): ToolCallStarted {
    return {
      ...this.#run(run, causedBy, { step, call: asked.toolCallId }),
      type: TOOL_CALL_STARTED,
      payload: {
        name: asked.name,
        idempotencyKey: `idem_${asked.toolCallId}`,
        effectful,
        honorsIdempotencyKey: false,
      },
    }
  }

  /** Pass `asked` for progress a tool's handler sent. */
  progress(
    run: RunId,
    step: StepId,
    index: number,
    data: JsonValue,
    asked?: ToolCall,
  ): RunProgress {
    return {
      ...this.#common('system', undefined),
      runId: run,
      stepId: step,
      ...(asked === undefined ? {} : { toolCallId: asked.toolCallId }),
      type: RUN_PROGRESS,
      durability: 'transient',
      payload: { index, data },
    }
  }

  toolCompleted(
    run: RunId,
    step: StepId,
    asked: ToolCall,
    result: string,
    fulfilledBy: FulfilledBy['kind'],
    causedBy?: EventId,
    endTurn?: string,
  ): ToolCallCompleted {
    return {
      ...this.#run(run, causedBy, { step, call: asked.toolCallId }),
      type: TOOL_CALL_COMPLETED,
      payload: {
        name: asked.name,
        result: inlineText(result, ['tool-io']),
        isError: false,
        durationMs: fulfilledBy === 'client' ? 0 : 184,
        fulfilledBy: { kind: fulfilledBy },
        ...(endTurn === undefined ? {} : { endTurn: inlineText(endTurn, ['model-output']) }),
      },
    }
  }

  toolFailed(run: RunId, step: StepId, asked: ToolCall, causedBy: EventId): ToolCallFailed {
    return {
      ...this.#run(run, causedBy, { step, call: asked.toolCallId }),
      type: TOOL_CALL_FAILED,
      payload: {
        code: 'timeout',
        message: 'the tool took longer than 30s',
        retriable: true,
        name: asked.name,
        durationMs: 30_000,
        fulfilledBy: { kind: 'tool' },
      },
    }
  }

  runPaused(
    run: RunId,
    step: StepId,
    waitingOn: ToolCallId,
    stepIndex: number,
    head: string,
    causedBy: EventId,
    waitingFor?: PauseReason,
  ): RunPaused {
    return {
      ...this.#run(run, causedBy, { step, call: waitingOn }),
      type: RUN_PAUSED,
      payload: {
        stepIndex,
        head: nodeId(head),
        ...(waitingFor === undefined ? {} : { waitingFor }),
      },
    }
  }

  runCompleted(
    run: RunId,
    stepCount: number,
    causedBy: EventId,
    endedBy?: ToolCallId,
  ): RunCompleted {
    return {
      ...this.#run(run, causedBy, {}),
      type: RUN_COMPLETED,
      payload: { stepCount, ...(endedBy === undefined ? {} : { endedBy }) },
    }
  }

  runFailed(
    run: RunId,
    causedBy: EventId,
    failure: { readonly code: string; readonly message: string; readonly retriable?: boolean },
  ): RunFailed {
    return { ...this.#run(run, causedBy, {}), type: RUN_FAILED, payload: failure }
  }

  runCancelled(run: RunId, partial: string, causedBy: EventId): RunCancelled {
    return {
      ...this.#run(run, causedBy, {}),
      type: RUN_CANCELLED,
      payload: {
        parts: [inlineText(partial, ['model-output'])],
        deltaCount: 3,
        usage: { normalized: { inputTokens: 300, outputTokens: 12 }, provider: {} },
      },
    }
  }

  compacted(
    run: RunId,
    causedBy: EventId,
    from: string,
    to: string,
    summary: string,
  ): ContextCompacted {
    return {
      ...this.#run(run, causedBy, {}),
      type: CONTEXT_COMPACTED,
      v: CONTEXT_COMPACTED_VERSION,
      payload: {
        substitutions: [
          { fromNodeId: nodeId(from), toNodeId: nodeId(to), summaryNodeId: nodeId(summary) },
        ],
        runId: runId(`${run}_compaction`),
      },
    }
  }
}

// ── Frames and expectations ──

export const CAUGHT_UP_FRAME: FixtureFrame = {
  event: 'caught-up',
  data: { protocol: CLIENT_PROTOCOL_VERSION },
}

/** A raw event as the frame the host would send, through the real projection. */
export function frame(event: WhorlEvent): FixtureFrame {
  const projected = toClientEvent(event)
  if (projected === undefined) throw new Error(`toClientEvent drops ${event.type}`)
  return {
    event: projected.type,
    ...(projected.seq === undefined ? {} : { id: projected.seq }),
    data: projected,
  }
}

/** The projected node a `message.appended` carries. */
export function nodeOf(event: MessageAppended): ClientMessageNode {
  const projected: ClientEvent | undefined = toClientEvent(event)
  if (projected === undefined) throw new Error('message.appended was dropped')
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- message.appended's client payload is a ClientMessageNode
  return projected.payload as ClientMessageNode
}

interface ExpectInput {
  readonly nodes: readonly MessageAppended[]
  readonly children?: Readonly<Record<string, readonly string[]>>
  readonly roots: readonly string[]
  readonly branches?: readonly { readonly fromNodeId: string; readonly reason: string }[]
  readonly head: string | null
  readonly currentPath: readonly string[]
  readonly deltas?: readonly ExpectedDelta[]
  readonly toolCalls?: readonly ExpectedToolCall[]
  readonly progress?: Expectation['provisional']['progress']
  readonly position: Expectation['position']
}

export function expectState(input: ExpectInput): Expectation {
  return {
    tree: {
      nodes: input.nodes.map(nodeOf),
      children: input.children ?? {},
      roots: input.roots,
      branches: input.branches ?? [],
      head: input.head,
    },
    currentPath: input.currentPath,
    provisional: {
      deltas: input.deltas ?? [],
      toolCalls: input.toolCalls ?? [],
      ...(input.progress === undefined ? {} : { progress: input.progress }),
    },
    position: input.position,
  }
}

const EMPTY: Expectation = {
  tree: { nodes: [], children: {}, roots: [], branches: [], head: null },
  currentPath: [],
  provisional: { deltas: [], toolCalls: [] },
  position: { conversationSeq: 0, runSeq: 0, runId: null },
}

// ── The fixtures ──

function simpleTurn(): Fixture {
  const raw = new RawEvents('conv_simple')
  const run = runId('run_1')
  const step = stepId('step_1')
  const u1 = raw.user('node_u1', 'What is the capital of France?')
  const running = raw.status(run, 'running', u1.id)
  const started = raw.runStarted(run, u1.id)
  const step0 = raw.stepStarted(run, step, 0, started.id)
  const anchor = raw.modelRequest(run)
  const d0 = raw.delta(run, step, anchor, 0, 'The capital ')
  const d1 = raw.delta(run, step, anchor, 1, 'of France ')
  const d2 = raw.delta(run, step, anchor, 2, 'is Paris.')
  const completed = raw.responseCompleted(run, step, anchor, 'end', 3)
  const a1 = raw.assistant('node_a1', 'node_u1', completed.id, {
    text: 'The capital of France is Paris.',
  })
  const stepDone = raw.stepCompleted(run, step, 0, a1.id)
  const runDone = raw.runCompleted(run, 1, stepDone.id)
  const finished = raw.status(run, 'finished', u1.id)

  const both = { nodes: [u1, a1], children: { node_u1: ['node_a1'] }, roots: ['node_u1'] }
  return {
    name: 'simple-turn',
    description:
      'One question and one streamed answer. The client opens the stream on an empty conversation, sends a message, and switches to watching the run the send started.',
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'The conversation is empty, so the host has nothing to replay and says so straight away.',
        request: {},
        frames: [CAUGHT_UP_FRAME],
        checkpoints: [{ after: 1, note: 'Nothing yet.', expect: EMPTY }],
      },
      {
        note: 'The send answered 202 with runId run_1. The client reconnects watching that run. The replay holds the user message and the run so far. Live, the deltas arrive first, then the conversation stream delivers the answer before the run stream delivers model.response.completed.',
        request: { runId: run },
        frames: [
          frame(u1),
          frame(running),
          frame(started),
          frame(step0),
          CAUGHT_UP_FRAME,
          frame(d0),
          frame(d1),
          frame(d2),
          frame(a1),
          frame(completed),
          frame(stepDone),
          frame(runDone),
          frame(finished),
        ],
        checkpoints: [
          {
            after: 8,
            note: 'Three deltas in. The streamed text is the whole answer so far.',
            expect: expectState({
              nodes: [u1],
              roots: ['node_u1'],
              head: 'node_u1',
              currentPath: ['node_u1'],
              deltas: [
                {
                  anchorId: anchor,
                  runId: run,
                  stepId: step,
                  text: 'The capital of France is Paris.',
                  lastIndex: 2,
                },
              ],
              position: { conversationSeq: 2, runSeq: 2, runId: run },
            }),
          },
          {
            after: 9,
            note: 'The answer is in the tree, and the streamed text has not cleared yet. It clears on model.response.completed, which travels on the other stream.',
            expect: expectState({
              ...both,
              head: 'node_a1',
              currentPath: ['node_u1', 'node_a1'],
              deltas: [
                {
                  anchorId: anchor,
                  runId: run,
                  stepId: step,
                  text: 'The capital of France is Paris.',
                  lastIndex: 2,
                },
              ],
              position: { conversationSeq: 3, runSeq: 2, runId: run },
            }),
          },
          {
            after: 13,
            note: 'Done. Nothing is in flight.',
            expect: expectState({
              ...both,
              head: 'node_a1',
              currentPath: ['node_u1', 'node_a1'],
              position: { conversationSeq: 4, runSeq: 7, runId: run },
            }),
          },
        ],
      },
      {
        note: 'The run finished, so the client stops watching it. Without a runId the run position is dropped, and only the conversation position is sent.',
        request: { sinceConversationSeq: 4 },
        frames: [CAUGHT_UP_FRAME],
        checkpoints: [
          {
            after: 1,
            note: 'Nothing new.',
            expect: expectState({
              ...both,
              head: 'node_a1',
              currentPath: ['node_u1', 'node_a1'],
              position: { conversationSeq: 4, runSeq: 0, runId: null },
            }),
          },
        ],
      },
    ],
  }
}

function toolCallTurn(): Fixture {
  const raw = new RawEvents('conv_tools')
  const run = runId('run_1')
  const step0 = stepId('step_1')
  const step1 = stepId('step_2')
  const step2 = stepId('step_3')
  const weather = call('call_weather', 'get_weather', '{"city":"Lisbon"}')
  const booking = call('call_booking', 'confirm_booking', '{"table":4,"time":"19:30"}')

  const u1 = raw.user('node_u1', 'Book a table on the terrace if it will be dry tonight.')
  const running = raw.status(run, 'running', u1.id)
  const started = raw.runStarted(run, u1.id)
  const s0 = raw.stepStarted(run, step0, 0, started.id)
  const anchor0 = raw.modelRequest(run)
  const d0 = raw.delta(run, step0, anchor0, 0, 'Let me check the weather.')
  const completed0 = raw.responseCompleted(run, step0, anchor0, 'tool-use', 1)
  const a1 = raw.assistant('node_a1', 'node_u1', completed0.id, {
    text: 'Let me check the weather.',
    toolCalls: [weather],
  })
  const requested0 = raw.toolRequested(run, step0, weather, a1.id)
  const started0 = raw.toolStarted(run, step0, weather, requested0.id)
  const done0 = raw.toolCompleted(
    run,
    step0,
    weather,
    '{"rain":false,"low":18}',
    'tool',
    started0.id,
  )
  const t1 = raw.toolResult('node_t1', 'node_a1', done0.id, weather, '{"rain":false,"low":18}')
  const s0done = raw.stepCompleted(run, step0, 0, t1.id)
  const s1 = raw.stepStarted(run, step1, 1, s0done.id)
  const anchor1 = raw.modelRequest(run)
  const d1 = raw.delta(run, step1, anchor1, 0, 'Dry and 18 degrees. Shall I book it?')
  const completed1 = raw.responseCompleted(run, step1, anchor1, 'tool-use', 1)
  const a2 = raw.assistant('node_a2', 'node_t1', completed1.id, {
    text: 'Dry and 18 degrees. Shall I book it?',
    toolCalls: [booking],
  })
  const requested1 = raw.toolRequested(run, step1, booking, a2.id)
  const started1 = raw.toolStarted(run, step1, booking, requested1.id, true)
  const paused = raw.runPaused(run, step1, booking.toolCallId, 1, 'node_a2', started1.id)
  const pausedStatus = raw.status(run, 'paused', u1.id, booking.toolCallId)
  const resumed = raw.status(run, 'running')
  const done1 = raw.toolCompleted(run, step1, booking, 'yes', 'client')
  const t2 = raw.toolResult('node_t2', 'node_a2', done1.id, booking, 'yes')
  const s1done = raw.stepCompleted(run, step1, 1, t2.id)
  const s2 = raw.stepStarted(run, step2, 2, s1done.id)
  const anchor2 = raw.modelRequest(run)
  const d2a = raw.delta(run, step2, anchor2, 0, 'Booked: ')
  const d2b = raw.delta(run, step2, anchor2, 1, 'table 4 at 19:30.')
  const completed2 = raw.responseCompleted(run, step2, anchor2, 'end', 2)
  const a3 = raw.assistant('node_a3', 'node_t2', completed2.id, {
    text: 'Booked: table 4 at 19:30.',
  })
  const s2done = raw.stepCompleted(run, step2, 2, a3.id)
  const runDone = raw.runCompleted(run, 3, s2done.id)
  const finished = raw.status(run, 'finished')

  const bookingArgs = nodeOf(a2).toolCalls?.[0]?.arguments
  return {
    name: 'tool-call',
    description:
      'A run that calls a host-side tool, then asks for a client-side tool and pauses until the client answers. The pending tool call is provisional state until its tool message lands in the tree.',
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'The client sent the message and watches the run it got back. The host-side tool runs at once. The client-side one pauses the run until POST /runs/run_1/tool-result answers it.',
        request: { runId: run },
        frames: [
          frame(u1),
          frame(running),
          frame(started),
          frame(s0),
          CAUGHT_UP_FRAME,
          frame(d0),
          frame(a1),
          frame(completed0),
          frame(requested0),
          frame(started0),
          frame(done0),
          frame(t1),
          frame(s0done),
          frame(s1),
          frame(d1),
          frame(a2),
          frame(completed1),
          frame(requested1),
          frame(started1),
          frame(paused),
          frame(pausedStatus),
          frame(resumed),
          frame(done1),
          frame(t2),
          frame(s1done),
          frame(s2),
          frame(d2a),
          frame(d2b),
          frame(a3),
          frame(completed2),
          frame(s2done),
          frame(runDone),
          frame(finished),
        ],
        checkpoints: [
          {
            after: 10,
            note: 'get_weather has started. It is pending until its tool message lands, even though the assistant message that asked for it already has.',
            expect: expectState({
              nodes: [u1, a1],
              children: { node_u1: ['node_a1'] },
              roots: ['node_u1'],
              head: 'node_a1',
              currentPath: ['node_u1', 'node_a1'],
              toolCalls: [
                {
                  toolCallId: weather.toolCallId,
                  runId: run,
                  name: 'get_weather',
                  status: 'started',
                  arguments: nodeOf(a1).toolCalls?.[0]?.arguments,
                },
              ],
              position: { conversationSeq: 3, runSeq: 7, runId: run },
            }),
          },
          {
            after: 21,
            note: 'Paused on confirm_booking. get_weather left the pending list when its tool message landed. This is what a client shows as "waiting for you".',
            expect: expectState({
              nodes: [u1, a1, t1, a2],
              children: { node_u1: ['node_a1'], node_a1: ['node_t1'], node_t1: ['node_a2'] },
              roots: ['node_u1'],
              head: 'node_a2',
              currentPath: ['node_u1', 'node_a1', 'node_t1', 'node_a2'],
              toolCalls: [
                {
                  toolCallId: booking.toolCallId,
                  runId: run,
                  name: 'confirm_booking',
                  status: 'started',
                  arguments: bookingArgs,
                },
              ],
              position: { conversationSeq: 6, runSeq: 16, runId: run },
            }),
          },
          {
            after: 33,
            note: 'The client answered, the run resumed and finished. Nothing is in flight.',
            expect: expectState({
              nodes: [u1, a1, t1, a2, t2, a3],
              children: {
                node_u1: ['node_a1'],
                node_a1: ['node_t1'],
                node_t1: ['node_a2'],
                node_a2: ['node_t2'],
                node_t2: ['node_a3'],
              },
              roots: ['node_u1'],
              head: 'node_a3',
              currentPath: ['node_u1', 'node_a1', 'node_t1', 'node_a2', 'node_t2', 'node_a3'],
              position: { conversationSeq: 10, runSeq: 24, runId: run },
            }),
          },
        ],
      },
    ],
  }
}

function progress(): Fixture {
  const raw = new RawEvents('conv_progress')
  const run = runId('run_1')
  const step = stepId('step_1')
  const answering = stepId('step_2')
  const papers = call('call_papers', 'search_papers', '{"topic":"tides"}')
  const clock = call('call_clock', 'current_time', '{}')

  const u1 = raw.user('node_u1', 'What is new on tides, and what time is it?')
  const running = raw.status(run, 'running', u1.id)
  const started = raw.runStarted(run, u1.id)
  const s0 = raw.stepStarted(run, step, 0, started.id)
  const p0 = raw.progress(run, step, 0, { phase: 'loading-notes' })
  const anchor0 = raw.modelRequest(run)
  const completed0 = raw.responseCompleted(run, step, anchor0, 'tool-use', 0)
  const a1 = raw.assistant('node_a1', 'node_u1', completed0.id, { toolCalls: [papers, clock] })
  const requested0 = raw.toolRequested(run, step, papers, a1.id)
  const started0 = raw.toolStarted(run, step, papers, requested0.id)
  const p1 = raw.progress(run, step, 1, { phase: 'searching' }, papers)
  const p2 = raw.progress(run, step, 2, { phase: 'reading', done: 1, of: 4 }, papers)
  const p4 = raw.progress(run, step, 4, { phase: 'summarizing' }, papers)
  const done0 = raw.toolCompleted(run, step, papers, 'four papers', 'tool', started0.id)
  const t1 = raw.toolResult('node_t1', 'node_a1', done0.id, papers, 'four papers')
  const requested1 = raw.toolRequested(run, step, clock, t1.id)
  const started1 = raw.toolStarted(run, step, clock, requested1.id)
  const late = raw.progress(run, step, 5, { phase: 'finishing' }, papers)
  const done1 = raw.toolCompleted(run, step, clock, '09:30', 'tool', started1.id)
  const t2 = raw.toolResult('node_t2', 'node_t1', done1.id, clock, '09:30')
  const s0Done = raw.stepCompleted(run, step, 0, t2.id)
  const s1 = raw.stepStarted(run, answering, 1, s0Done.id)
  const anchor1 = raw.modelRequest(run)
  const p6 = raw.progress(run, answering, 6, { phase: 'checking-links' })
  const completed1 = raw.responseCompleted(run, answering, anchor1, 'end', 0)
  const a2 = raw.assistant('node_a2', 'node_t2', completed1.id, {
    text: 'Four new papers on tides. It is 09:30.',
  })

  const [papersArgs, clockArgs] = nodeOf(a1).toolCalls?.map((asked) => asked.arguments) ?? []
  const asking = {
    nodes: [u1],
    roots: ['node_u1'],
    head: 'node_u1',
    currentPath: ['node_u1'],
    position: { conversationSeq: 2, runSeq: 2, runId: run },
  }
  const searching = {
    nodes: [u1, a1],
    children: { node_u1: ['node_a1'] },
    roots: ['node_u1'],
    head: 'node_a1',
    currentPath: ['node_u1', 'node_a1'],
    position: { conversationSeq: 3, runSeq: 5, runId: run },
  }
  const searched = {
    ...searching,
    nodes: [u1, a1, t1],
    children: { node_u1: ['node_a1'], node_a1: ['node_t1'] },
    head: 'node_t1',
    currentPath: ['node_u1', 'node_a1', 'node_t1'],
    position: { conversationSeq: 4, runSeq: 5, runId: run },
  }
  const answered = {
    ...searching,
    nodes: [u1, a1, t1, t2],
    children: { node_u1: ['node_a1'], node_a1: ['node_t1'], node_t1: ['node_t2'] },
    head: 'node_t2',
    currentPath: ['node_u1', 'node_a1', 'node_t1', 'node_t2'],
    position: { conversationSeq: 5, runSeq: 13, runId: run },
  }
  const pending = {
    toolCallId: papers.toolCallId,
    runId: run,
    name: 'search_papers',
    status: 'started',
    arguments: papersArgs,
  }
  return {
    name: 'progress',
    description:
      "The host says what it is doing: a hook before the model answers, then a tool while it runs, then a reply check. Progress is a hint. A tool's reaches the client before the events of the call it is about, some of it is lost, and none of it is sent again after a drop.",
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'A hook says it is loading notes. No toolCallId, so it is about the run. Then the connection drops.',
        request: { runId: run },
        frames: [frame(u1), frame(running), frame(started), frame(s0), CAUGHT_UP_FRAME, frame(p0)],
        checkpoints: [
          {
            after: 6,
            note: 'The run holds the progress, and no tool call is pending.',
            expect: expectState({
              ...asking,
              progress: { runId: run, data: { phase: 'loading-notes' } },
            }),
          },
        ],
      },
      {
        note: 'search_papers is read-only, so the host does not write its tool.call.requested and tool.call.started until later. Its progress arrives first. Then the connection drops again.',
        request: { runId: run, sinceConversationSeq: 2, sinceRunSeq: 2 },
        frames: [CAUGHT_UP_FRAME, frame(a1), frame(completed0), frame(p1), frame(p2)],
        checkpoints: [
          {
            after: 1,
            note: 'The client still watches the run, so what the run said last stays.',
            expect: expectState({
              ...asking,
              progress: { runId: run, data: { phase: 'loading-notes' } },
            }),
          },
          {
            after: 3,
            note: "The model asked for two calls, and its message took the place of the run's progress. Nothing has said that either call started.",
            expect: expectState(searching),
          },
          {
            after: 5,
            note: 'Progress with a toolCallId makes the call pending, and only the latest is kept. The name and arguments come from the assistant message.',
            expect: expectState({
              ...searching,
              toolCalls: [{ ...pending, progress: { phase: 'reading', done: 1, of: 4 } }],
            }),
          },
        ],
      },
      {
        note: 'Progress 3 went out while the client was away and is gone. Progress 4 is the next one.',
        request: { runId: run, sinceConversationSeq: 3, sinceRunSeq: 5 },
        frames: [
          CAUGHT_UP_FRAME,
          frame(p4),
          frame(t1),
          frame(late),
          frame(requested0),
          frame(started0),
          frame(done0),
          frame(requested1),
          frame(started1),
          frame(done1),
          frame(t2),
          frame(s0Done),
          frame(s1),
          frame(p6),
          frame(a2),
        ],
        checkpoints: [
          {
            after: 1,
            note: 'The call is still pending, and what it said last stays.',
            expect: expectState({
              ...searching,
              toolCalls: [{ ...pending, progress: { phase: 'reading', done: 1, of: 4 } }],
            }),
          },
          {
            after: 2,
            note: 'The index jumped from 2 to 4, which is how a client can tell one was lost.',
            expect: expectState({
              ...searching,
              toolCalls: [{ ...pending, progress: { phase: 'summarizing' } }],
            }),
          },
          {
            after: 4,
            note: 'The result settled the call. Progress that arrives after it changes nothing.',
            expect: expectState(searched),
          },
          {
            after: 9,
            note: 'current_time sent no progress, so its entry has none.',
            expect: expectState({
              ...searched,
              toolCalls: [
                {
                  toolCallId: clock.toolCallId,
                  runId: run,
                  name: 'current_time',
                  status: 'started',
                  arguments: clockArgs,
                },
              ],
              position: { ...searched.position, runSeq: 10 },
            }),
          },
          {
            after: 14,
            note: 'Both results are in the tree. The host held back the answer to check it, and says so.',
            expect: expectState({
              ...answered,
              progress: { runId: run, data: { phase: 'checking-links' } },
            }),
          },
          {
            after: 15,
            note: 'The checked answer took the place of the progress. Nothing is in flight.',
            expect: expectState({
              ...answered,
              nodes: [u1, a1, t1, t2, a2],
              children: { ...answered.children, node_t2: ['node_a2'] },
              head: 'node_a2',
              currentPath: [...answered.currentPath, 'node_a2'],
              position: { conversationSeq: 6, runSeq: 13, runId: run },
            }),
          },
        ],
      },
    ],
  }
}

function toolEndsTurn(): Fixture {
  const raw = new RawEvents('conv_ends')
  const run = runId('run_1')
  const step = stepId('step_1')
  const lookup = call('call_lookup', 'find_notes', '{"query":"tax return"}')
  const answer = 'I could not find any notes about that.'

  const u1 = raw.user('node_u1', 'Where did I put my notes on the tax return?')
  const running = raw.status(run, 'running', u1.id)
  const started = raw.runStarted(run, u1.id)
  const s0 = raw.stepStarted(run, step, 0, started.id)
  const anchor = raw.modelRequest(run)
  const d0 = raw.delta(run, step, anchor, 0, 'Searching your notes.')
  const completed = raw.responseCompleted(run, step, anchor, 'tool-use', 1)
  const a1 = raw.assistant('node_a1', 'node_u1', completed.id, {
    text: 'Searching your notes.',
    toolCalls: [lookup],
  })
  const requested = raw.toolRequested(run, step, lookup, a1.id)
  const toolStarted = raw.toolStarted(run, step, lookup, requested.id)
  const done = raw.toolCompleted(run, step, lookup, '[]', 'tool', toolStarted.id, answer)
  const t1 = raw.toolResult('node_t1', 'node_a1', done.id, lookup, '[]')
  const a2 = raw.assistant('node_a2', 'node_t1', t1.id, {
    text: answer,
    fromToolCall: lookup.toolCallId,
  })
  const stepDone = raw.stepCompleted(run, step, 0, a2.id)
  const runDone = raw.runCompleted(run, 1, stepDone.id, lookup.toolCallId)
  const finished = raw.status(run, 'finished', u1.id)

  const all = {
    nodes: [u1, a1, t1, a2],
    children: { node_u1: ['node_a1'], node_a1: ['node_t1'], node_t1: ['node_a2'] },
    roots: ['node_u1'],
    head: 'node_a2',
    currentPath: ['node_u1', 'node_a1', 'node_t1', 'node_a2'],
  }
  return {
    name: 'tool-ends-turn',
    description:
      'A tool result ends the run with text the host wrote. The model is asked once. The answer lands as an assistant message whose fromToolCall names the call, with no deltas and no model.response.completed of its own, and run.completed names the same call in endedBy.',
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'The client watches the run its send started. The second assistant message arrives straight after the tool message, with nothing streamed for it.',
        request: { runId: run },
        frames: [
          frame(u1),
          frame(running),
          frame(started),
          frame(s0),
          CAUGHT_UP_FRAME,
          frame(d0),
          frame(a1),
          frame(completed),
          frame(requested),
          frame(toolStarted),
          frame(done),
          frame(t1),
          frame(a2),
          frame(stepDone),
          frame(runDone),
          frame(finished),
        ],
        checkpoints: [
          {
            after: 13,
            note: 'The host-written answer is in the tree. Nothing is in flight, because no model was asked to write it.',
            expect: expectState({
              ...all,
              position: { conversationSeq: 5, runSeq: 8, runId: run },
            }),
          },
          {
            after: 16,
            note: 'Done after one step and one model call.',
            expect: expectState({
              ...all,
              position: { conversationSeq: 6, runSeq: 10, runId: run },
            }),
          },
        ],
      },
    ],
  }
}

function branchAndSwitch(): Fixture {
  const raw = new RawEvents('conv_branch')
  const run1 = runId('run_1')
  const run2 = runId('run_2')
  const u1 = raw.user('node_u1', 'Suggest a name for a grey cat.')
  const r1 = raw.status(run1, 'running', u1.id)
  const a1 = raw.assistant('node_a1', 'node_u1', eventId('evt_hidden_1'), {
    text: 'How about Miso?',
  })
  const f1 = raw.status(run1, 'finished', u1.id)
  const u2 = raw.user('node_u2', 'Something longer?', 'node_a1')
  const r2 = raw.status(run2, 'running', u2.id)
  const a2 = raw.assistant('node_a2', 'node_u2', eventId('evt_hidden_2'), {
    text: 'Sir Pounce-a-lot.',
  })
  const f2 = raw.status(run2, 'finished', u2.id)
  const branched = raw.branch('node_a1', 'edit')
  const u2b = raw.user('node_u2b', 'Something shorter?', 'node_a1')
  const moved = raw.path('node_a2', 'node_u2b')

  const all = [u1, a1, u2, a2, u2b]
  const shape = {
    children: { node_u1: ['node_a1'], node_a1: ['node_u2', 'node_u2b'], node_u2: ['node_a2'] },
    roots: ['node_u1'],
    branches: [{ fromNodeId: 'node_a1', reason: 'edit' }],
  }
  return {
    name: 'branch-and-switch',
    description:
      'A conversation opened after the fact, so everything arrives in the replay and no deltas appear. The user edited their second message, which forks the tree under node_a1, then switched back to the first branch. A regenerate, retry, or fork is the same write with a different reason.',
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'A conversation-only connection from the start. The run markers name finished runs, so a client adopts none of them.',
        request: {},
        frames: [
          frame(u1),
          frame(r1),
          frame(a1),
          frame(f1),
          frame(u2),
          frame(r2),
          frame(a2),
          frame(f2),
          frame(branched),
          frame(u2b),
          frame(moved),
          CAUGHT_UP_FRAME,
        ],
        checkpoints: [
          {
            after: 10,
            note: 'The edit landed. node_a1 has two children, and the head is on the new branch.',
            expect: expectState({
              ...shape,
              nodes: all,
              head: 'node_u2b',
              currentPath: ['node_u1', 'node_a1', 'node_u2b'],
              position: { conversationSeq: 10, runSeq: 0, runId: null },
            }),
          },
          {
            after: 12,
            note: 'path.moved switched back. The tree is unchanged, and only the head and the current path moved.',
            expect: expectState({
              ...shape,
              nodes: all,
              head: 'node_a2',
              currentPath: ['node_u1', 'node_a1', 'node_u2', 'node_a2'],
              position: { conversationSeq: 11, runSeq: 0, runId: null },
            }),
          },
        ],
      },
    ],
  }
}

function reconnectMidRun(): Fixture {
  const raw = new RawEvents('conv_reconnect')
  const run = runId('run_1')
  const step = stepId('step_1')
  const u1 = raw.user('node_u1', 'Write a haiku about rain.')
  const running = raw.status(run, 'running', u1.id)
  const started = raw.runStarted(run, u1.id)
  const s0 = raw.stepStarted(run, step, 0, started.id)
  const anchor = raw.modelRequest(run)
  const pieces = [
    'Soft rain ',
    'on the roof',
    ' / a quiet ',
    'drum in the dark',
    ' / the kettle ',
    'answers',
  ]
  const deltas = pieces.map((text, index) => raw.delta(run, step, anchor, index, text))
  const completed = raw.responseCompleted(run, step, anchor, 'end', pieces.length)
  const a1 = raw.assistant('node_a1', 'node_u1', completed.id, { text: pieces.join('') })
  const stepDone = raw.stepCompleted(run, step, 0, a1.id)
  const runDone = raw.runCompleted(run, 1, stepDone.id)
  const finished = raw.status(run, 'finished', u1.id)

  function delta(index: number): FixtureFrame {
    const event = deltas[index]
    if (event === undefined) throw new Error(`no delta ${index}`)
    return frame(event)
  }

  const streaming = (text: string, lastIndex: number): ExpectedDelta => ({
    anchorId: anchor,
    runId: run,
    stepId: step,
    text,
    lastIndex,
  })
  return {
    name: 'reconnect-mid-run',
    description:
      'The connection drops twice while the model streams. Durable events resume from the saved positions. Deltas never replay, so the streamed text after a reconnect starts wherever the next delta does, and the durable message is what makes the answer whole.',
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'Two deltas arrive, then the connection drops.',
        request: { runId: run },
        frames: [
          frame(u1),
          frame(running),
          frame(started),
          frame(s0),
          CAUGHT_UP_FRAME,
          delta(0),
          delta(1),
        ],
        checkpoints: [
          {
            after: 7,
            note: 'The first two deltas, joined.',
            expect: expectState({
              nodes: [u1],
              roots: ['node_u1'],
              head: 'node_u1',
              currentPath: ['node_u1'],
              deltas: [streaming('Soft rain on the roof', 1)],
              position: { conversationSeq: 2, runSeq: 2, runId: run },
            }),
          },
        ],
      },
      {
        note: 'The client resumes from conversation seq 2 and run seq 2. No durable event landed meanwhile, so the replay is empty. Delta 2 went out while the client was away and is gone. Delta 4 was dropped in transit, which the protocol allows. Then the connection drops again.',
        request: { runId: run, sinceConversationSeq: 2, sinceRunSeq: 2 },
        frames: [CAUGHT_UP_FRAME, delta(3), delta(5)],
        checkpoints: [
          {
            after: 3,
            note: 'The provisional layer was reset when this connection opened, so it holds only what this connection streamed, gaps included. deltaIndex jumping from 3 to 5 is how a client can tell.',
            expect: expectState({
              nodes: [u1],
              roots: ['node_u1'],
              head: 'node_u1',
              currentPath: ['node_u1'],
              deltas: [streaming('drum in the darkanswers', 5)],
              position: { conversationSeq: 2, runSeq: 2, runId: run },
            }),
          },
        ],
      },
      {
        note: 'Deltas moved no position, so the client asks for the same seqs again. The replay brings the whole answer. The host sends the assistant message twice here. Delivery is at-least-once, so a resend is legal, and the client drops the second copy by id.',
        request: { runId: run, sinceConversationSeq: 2, sinceRunSeq: 2 },
        frames: [
          frame(a1),
          frame(finished),
          frame(completed),
          frame(stepDone),
          frame(runDone),
          frame(a1),
          CAUGHT_UP_FRAME,
        ],
        checkpoints: [
          {
            after: 7,
            note: 'The tree holds the full haiku. Nothing is in flight.',
            expect: expectState({
              nodes: [u1, a1],
              children: { node_u1: ['node_a1'] },
              roots: ['node_u1'],
              head: 'node_a1',
              currentPath: ['node_u1', 'node_a1'],
              position: { conversationSeq: 4, runSeq: 7, runId: run },
            }),
          },
        ],
      },
    ],
  }
}

function interruptedStream(): Fixture {
  const raw = new RawEvents('conv_interrupted')
  const run = runId('run_1')
  const step = stepId('step_1')
  const u1 = raw.user('node_u1', 'Tell me a long story.')
  const running = raw.status(run, 'running', u1.id)
  const started = raw.runStarted(run, u1.id)
  const s0 = raw.stepStarted(run, step, 0, started.id)
  const anchor = raw.modelRequest(run)
  const d0 = raw.delta(run, step, anchor, 0, 'Once upon a time, ')
  const d1 = raw.delta(run, step, anchor, 1, 'a lighthouse keeper')
  const partial = 'Once upon a time, a lighthouse keeper'
  const cancelled = { code: 'cancelled', message: 'aborted' }
  const failed = raw.responseFailed(run, step, anchor, cancelled, partial, 2)
  const a1 = raw.assistant('node_a1', 'node_u1', failed.id, { text: partial, interrupted: true })
  const stepFailed = raw.stepFailed(run, 0, a1.id, { ...cancelled, retriable: false })
  const runFailed = raw.runFailed(run, stepFailed.id, { ...cancelled, retriable: false })
  const finished = raw.status(run, 'finished', u1.id)

  return {
    name: 'interrupted-stream',
    description:
      'The user cancels while the model streams. What already streamed is a fact, so it lands as an assistant message marked interrupted, and the run ends with run.failed and code cancelled. A model that fails part way produces the same shape with its own code.',
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'Two deltas arrive. Then POST /runs/run_1/cancel answers 202, and the host writes the outcome.',
        request: { runId: run },
        frames: [
          frame(u1),
          frame(running),
          frame(started),
          frame(s0),
          CAUGHT_UP_FRAME,
          frame(d0),
          frame(d1),
          frame(a1),
          frame(failed),
          frame(stepFailed),
          frame(runFailed),
          frame(finished),
        ],
        checkpoints: [
          {
            after: 7,
            note: 'Streaming, before the cancel.',
            expect: expectState({
              nodes: [u1],
              roots: ['node_u1'],
              head: 'node_u1',
              currentPath: ['node_u1'],
              deltas: [{ anchorId: anchor, runId: run, stepId: step, text: partial, lastIndex: 1 }],
              position: { conversationSeq: 2, runSeq: 2, runId: run },
            }),
          },
          {
            after: 12,
            note: 'The interrupted answer is in the tree. model.response.failed cleared the streamed text.',
            expect: expectState({
              nodes: [u1, a1],
              children: { node_u1: ['node_a1'] },
              roots: ['node_u1'],
              head: 'node_a1',
              currentPath: ['node_u1', 'node_a1'],
              position: { conversationSeq: 4, runSeq: 7, runId: run },
            }),
          },
        ],
      },
    ],
  }
}

function dropWhilePaused(): Fixture {
  const raw = new RawEvents('conv_paused')
  const run = runId('run_1')
  const step = stepId('step_1')
  const deletes = call('call_delete', 'delete_note', '{"title":"Groceries"}')

  const u1 = raw.user('node_u1', 'Delete my groceries note.')
  const running = raw.status(run, 'running', u1.id)
  const started = raw.runStarted(run, u1.id)
  const s0 = raw.stepStarted(run, step, 0, started.id)
  const anchor = raw.modelRequest(run)
  const d0 = raw.delta(run, step, anchor, 0, 'I will delete it.')
  const completed = raw.responseCompleted(run, step, anchor, 'tool-use', 1)
  const a1 = raw.assistant('node_a1', 'node_u1', completed.id, {
    text: 'I will delete it.',
    toolCalls: [deletes],
  })
  const requested = raw.toolRequested(run, step, deletes, a1.id)
  const paused = raw.runPaused(
    run,
    step,
    deletes.toolCallId,
    0,
    'node_a1',
    requested.id,
    'approval',
  )
  const pausedStatus = raw.status(run, 'paused', u1.id, deletes.toolCallId, 'approval')
  const stopped = {
    code: 'cancelled',
    message: 'the run was stopped before anyone approved delete_note, so it did not run',
  }
  const t1 = raw.toolResult(
    'node_t1',
    'node_a1',
    paused.id,
    deletes,
    `${stopped.code}: ${stopped.message}`,
    true,
  )
  const denied = raw.toolDenied(run, step, deletes, t1.id, stopped)
  const ended = { code: 'cancelled', message: 'the run was stopped while it was paused' }
  const stepFailed = raw.stepFailed(run, 0, denied.id, ended)
  const runFailed = raw.runFailed(run, stepFailed.id, ended)
  const finished = raw.status(run, 'finished')

  const waiting = {
    nodes: [u1, a1],
    children: { node_u1: ['node_a1'] },
    roots: ['node_u1'],
    head: 'node_a1',
    currentPath: ['node_u1', 'node_a1'],
    toolCalls: [
      {
        toolCallId: deletes.toolCallId,
        runId: run,
        name: 'delete_note',
        status: 'requested',
        arguments: nodeOf(a1).toolCalls?.[0]?.arguments,
      },
    ],
  }
  const over = {
    nodes: [u1, a1, t1],
    children: { node_u1: ['node_a1'], node_a1: ['node_t1'] },
    roots: ['node_u1'],
    head: 'node_t1',
    currentPath: ['node_u1', 'node_a1', 'node_t1'],
  }
  return {
    name: 'drop-while-paused',
    description:
      'The connection drops while a run waits for a person to approve a call. The call stays pending on the new connection, because the event that asked for it is not sent again. Then the user stops the run in place of answering.',
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'The run pauses on delete_note, which needs approval. Then the connection drops.',
        request: { runId: run },
        frames: [
          frame(u1),
          frame(running),
          frame(started),
          frame(s0),
          CAUGHT_UP_FRAME,
          frame(d0),
          frame(a1),
          frame(completed),
          frame(requested),
          frame(paused),
          frame(pausedStatus),
        ],
        checkpoints: [
          {
            after: 11,
            note: 'Waiting for a yes or a no. The call has not started.',
            expect: expectState({
              ...waiting,
              position: { conversationSeq: 4, runSeq: 7, runId: run },
            }),
          },
        ],
      },
      {
        note: 'The client reconnects from its two positions, so the host has nothing to resend. Live, POST /runs/run_1/cancel answers 202 and the run ends.',
        request: { runId: run, sinceConversationSeq: 4, sinceRunSeq: 7 },
        frames: [
          CAUGHT_UP_FRAME,
          frame(t1),
          frame(denied),
          frame(stepFailed),
          frame(runFailed),
          frame(finished),
        ],
        checkpoints: [
          {
            after: 1,
            note: 'The call is still pending, though this connection never mentioned it.',
            expect: expectState({
              ...waiting,
              position: { conversationSeq: 4, runSeq: 7, runId: run },
            }),
          },
          {
            after: 6,
            note: 'The stopped call has an error result in the tree, and the run failed with code cancelled.',
            expect: expectState({
              ...over,
              position: { conversationSeq: 6, runSeq: 10, runId: run },
            }),
          },
        ],
      },
    ],
  }
}

function deletion(): Fixture {
  const raw = new RawEvents('conv_deleted')
  const run = runId('run_1')
  const step = stepId('step_1')
  const u1 = raw.user('node_u1', 'Summarize the meeting notes.')
  const running = raw.status(run, 'running', u1.id)
  const started = raw.runStarted(run, u1.id)
  const s0 = raw.stepStarted(run, step, 0, started.id)
  const anchor = raw.modelRequest(run)
  const d0 = raw.delta(run, step, anchor, 0, 'The meeting ')
  const d1 = raw.delta(run, step, anchor, 1, 'covered three topics')
  const mark = raw.deletionMarked('user-request')
  if (toClientEvent(mark) !== undefined) throw new Error('the deletion mark reached the client')
  const completed = raw.responseCompleted(run, step, anchor, 'end', 2)
  const deleted = {
    code: 'conversation-deleted',
    message: 'the conversation was deleted while the model answered',
  }
  const stepFailed = raw.stepFailed(run, 0, completed.id, deleted)
  const runFailed = raw.runFailed(run, stepFailed.id, deleted)

  const onlyQuestion = {
    nodes: [u1],
    roots: ['node_u1'],
    head: 'node_u1',
    currentPath: ['node_u1'],
  }
  return {
    name: 'deletion',
    description:
      'Another device marks the conversation deleted while the model answers. The mark itself never reaches the client, because the client projection does not forward conversation.deletion.marked. The answer is refused, the run fails with code conversation-deleted, and no finished marker follows, because the conversation takes no more writes. The client learns of the deletion from the 410 its next write gets.',
    protocol: CLIENT_PROTOCOL_VERSION,
    conversationId: raw.conversationId,
    connections: [
      {
        note: 'The deletion mark took conversation seq 3 and was not sent. The run stream carries the failure.',
        request: { runId: run },
        frames: [
          frame(u1),
          frame(running),
          frame(started),
          frame(s0),
          CAUGHT_UP_FRAME,
          frame(d0),
          frame(d1),
          frame(completed),
          frame(stepFailed),
          frame(runFailed),
        ],
        checkpoints: [
          {
            after: 7,
            note: 'Streaming.',
            expect: expectState({
              ...onlyQuestion,
              deltas: [
                {
                  anchorId: anchor,
                  runId: run,
                  stepId: step,
                  text: 'The meeting covered three topics',
                  lastIndex: 1,
                },
              ],
              position: { conversationSeq: 2, runSeq: 2, runId: run },
            }),
          },
          {
            after: 10,
            note: 'The answer never landed. model.response.completed cleared the streamed text, so the question is all that is left.',
            expect: expectState({
              ...onlyQuestion,
              position: { conversationSeq: 2, runSeq: 7, runId: run },
            }),
          },
        ],
      },
      {
        note: 'The run failed, so the client stops watching it. The stream still opens and stays silent. Nothing on it says the conversation is gone.',
        request: { sinceConversationSeq: 2 },
        frames: [CAUGHT_UP_FRAME],
        checkpoints: [
          {
            after: 1,
            note: 'Unchanged.',
            expect: expectState({
              ...onlyQuestion,
              position: { conversationSeq: 2, runSeq: 0, runId: null },
            }),
          },
        ],
      },
    ],
  }
}

export function buildFixtures(): readonly Fixture[] {
  return [
    simpleTurn(),
    toolCallTurn(),
    progress(),
    toolEndsTurn(),
    branchAndSwitch(),
    reconnectMidRun(),
    dropWhilePaused(),
    interruptedStream(),
    deletion(),
  ]
}

/**
 * One raw event of every type the client projection forwards, so the schema
 * check covers types no fixture and no recorded run reaches.
 */
export function everyForwardedType(): readonly WhorlEvent[] {
  const raw = new RawEvents('conv_catalog')
  const run = runId('run_1')
  const step = stepId('step_1')
  const asked = call('call_1', 'search', '{"q":"tides"}')
  const u1 = raw.user('node_u1', 'hello')
  const anchor = raw.modelRequest(run)
  const started = raw.runStarted(run, u1.id)
  const completed = raw.responseCompleted(run, step, anchor, 'tool-use', 1)
  const a1 = raw.assistant('node_a1', 'node_u1', completed.id, {
    text: 'looking',
    toolCalls: [asked],
  })
  return [
    u1,
    a1,
    raw.toolResult('node_t1', 'node_a1', completed.id, asked, 'found'),
    raw.branch('node_u1', 'fork'),
    raw.path('node_u1', 'node_a1'),
    raw.status(run, 'paused', u1.id, asked.toolCallId),
    raw.expired(run, 'search'),
    started,
    raw.stepStarted(run, step, 0, started.id),
    raw.delta(run, step, anchor, 0, 'looking'),
    completed,
    raw.responseFailed(run, step, anchor, { code: 'overloaded', message: 'busy' }, 'look', 1),
    raw.toolRequested(run, step, asked, a1.id),
    raw.toolAuthorized(run, step, asked, a1.id),
    raw.toolDenied(run, step, asked, a1.id),
    raw.toolStarted(run, step, asked, a1.id),
    raw.progress(run, step, 0, { phase: 'reading' }, asked),
    raw.toolCompleted(run, step, asked, 'found', 'tool', a1.id),
    raw.toolFailed(run, step, asked, a1.id),
    raw.runPaused(run, step, asked.toolCallId, 0, 'node_a1', a1.id),
    raw.stepCompleted(run, step, 0, a1.id),
    raw.stepFailed(run, 0, a1.id, { code: 'boom', message: 'it broke' }),
    raw.compacted(run, a1.id, 'node_u1', 'node_a1', 'node_s1'),
    raw.runCompleted(run, 1, a1.id),
    raw.runFailed(run, a1.id, { code: 'boom', message: 'it broke', retriable: false }),
    raw.runCancelled(run, 'look', a1.id),
  ]
}
