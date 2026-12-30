import {
  BRANCH_CREATED,
  MESSAGE_APPENDED,
  type BranchCreatedPayload,
  type MessageNode,
} from '../conversation/index.js'
import {
  conversationId,
  nodeId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  type ConversationScopedEvent,
  type RunScopedEvent,
  type TransientEvent,
} from '../events/index.js'
import { eventId } from '../events/ids.js'
import { type ContentTag } from '../events/tags.js'
import {
  CONTEXT_ASSEMBLED,
  inlineText,
  MODEL_REASONING_DELTA,
  MODEL_RESPONSE_COMPLETED,
  MODEL_REQUEST_STARTED,
  MODEL_OUTPUT_DELTA,
  RUN_CANCELLED,
  RUN_STARTED,
  RUN_STATUS_CHANGED,
  TOOL_ARGUMENTS_DELTA,
  TOOL_PROGRESS,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  type ModelDeltaPayload,
  type ToolProgressPayload,
  type ModelRequestStartedPayload,
  type ModelResponseCompletedPayload,
  type RunCancelledPayload,
  type RunStartedPayload,
  type RunStatusChangedPayload,
  type ToolCallCompletedPayload,
  type ToolCallFailedPayload,
  type ToolCallRequestedPayload,
} from '../run/index.js'
import { describe, expect, it } from 'vitest'
import { toClientEvent } from './project.js'

const CONVERSATION_ID = conversationId('conv_1')
const TENANT_ID = tenantId('tenant_1')
const TRACE_ID = traceId('trace_1')
const PRINCIPAL = principalId('usr_1')
const RUN_ID = runId('run_1')

function runEvent<TType extends string, TPayload>(
  type: TType,
  payload: TPayload,
): RunScopedEvent<TType, TPayload> {
  return {
    id: eventId('evt_run'),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq: 3,
    ts: 1000,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'system',
    principal: PRINCIPAL,
    runId: RUN_ID,
    durability: 'durable',
    payload,
  }
}

function transientEvent<TType extends string, TPayload>(
  type: TType,
  payload: TPayload,
): TransientEvent<TType, TPayload> {
  return {
    id: eventId('evt_transient'),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    ts: 1000,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'model',
    principal: PRINCIPAL,
    runId: RUN_ID,
    durability: 'transient',
    payload,
  }
}

function conversationEvent<TType extends string, TPayload>(
  type: TType,
  payload: TPayload,
): ConversationScopedEvent<TType, TPayload> {
  return {
    id: eventId('evt_conv'),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq: 5,
    ts: 1000,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'user',
    principal: PRINCIPAL,
    durability: 'durable',
    payload,
  }
}

describe('toClientEvent — the type allowlist', () => {
  it('drops context.assembled — the internal assembly recipe, never client surface', () => {
    expect(toClientEvent(runEvent(CONTEXT_ASSEMBLED, {}))).toBeUndefined()
  })

  it('drops model.request.started, including a request body an older log recorded on it', () => {
    const payload: ModelRequestStartedPayload = {
      providerId: 'anthropic',
      model: 'claude-haiku-5-5',
      renderedBytes: 36,
    }
    // Logs from whorl 0.3 and 0.4 can carry a request body on a tool's own model
    // call, and logs from 0.4 a purpose.
    const older = Object.assign({}, payload, {
      request: inlineText('{"system":"Rank the forecasts."}', ['internal'], 'application/json'),
      purpose: 'rerank',
    })
    expect(toClientEvent(runEvent(MODEL_REQUEST_STARTED, older))).toBeUndefined()
  })

  it('passes a call run from an older log through as one, with nothing but its kind', () => {
    // Logs from whorl 0.3 and 0.4 can hold a run of kind call.
    const client = toClientEvent(runEvent(RUN_STARTED, { runKind: 'call' }))
    expect(client?.payload).toStrictEqual({ runKind: 'call' })
  })

  it('drops model.request.retried — an operator fact, read in devtools', () => {
    expect(toClientEvent(runEvent('model.request.retried', { attempt: 1 }))).toBeUndefined()
  })

  it('drops an event type this build has never heard of', () => {
    // Simulates a newer producer's type. The safe default at a redaction
    // boundary is to exclude what's unrecognized, not forward it.
    expect(toClientEvent(runEvent('future.thing', { anything: 'at all' }))).toBeUndefined()
  })

  it('carries the envelope fields a client needs, and only those', () => {
    const event = runEvent(RUN_STARTED, { runKind: 'conversation' } satisfies RunStartedPayload)
    const client = toClientEvent(event)
    expect(client).toStrictEqual({
      id: event.id,
      type: RUN_STARTED,
      durability: 'durable',
      ts: 1000,
      conversationId: CONVERSATION_ID,
      runId: RUN_ID,
      seq: 3,
      payload: { runKind: 'conversation' },
    })
  })
})

describe('toClientEvent — deltas', () => {
  it('passes model.output.delta straight through — the one delta always visible', () => {
    const payload: ModelDeltaPayload = {
      anchorId: eventId('evt_anchor'),
      deltaIndex: 0,
      text: 'hi',
    }
    const client = toClientEvent(transientEvent(MODEL_OUTPUT_DELTA, payload))
    expect(client?.payload).toStrictEqual(payload)
    expect(client?.durability).toBe('transient')
    expect(client?.seq).toBeUndefined()
  })

  it('drops model.reasoning.delta by default — reasoning is internal-tagged', () => {
    const payload: ModelDeltaPayload = {
      anchorId: eventId('evt_anchor'),
      deltaIndex: 0,
      text: 'thinking...',
    }
    expect(toClientEvent(transientEvent(MODEL_REASONING_DELTA, payload))).toBeUndefined()
  })

  it('drops tool.arguments.delta by default — same tool-io redaction as the durable events', () => {
    const payload: ModelDeltaPayload = {
      anchorId: eventId('evt_anchor'),
      deltaIndex: 0,
      text: '{"query":',
    }
    expect(toClientEvent(transientEvent(TOOL_ARGUMENTS_DELTA, payload))).toBeUndefined()
  })

  it('passes tool.progress through as written, because the handler wrote it for the client', () => {
    const payload: ToolProgressPayload = { index: 2, data: { phase: 'reading', done: [1, null] } }
    const client = toClientEvent(transientEvent(TOOL_PROGRESS, payload))
    expect(client?.payload).toStrictEqual(payload)
    expect(client?.durability).toBe('transient')
    expect(client?.seq).toBeUndefined()
  })
})

describe('toClientEvent — run.started', () => {
  it('drops the eval provenance block', () => {
    const payload: RunStartedPayload = {
      runKind: 'eval',
      eval: { sourceCaseRef: 'case_1', experimentRef: 'exp_1', variantId: 'v1', trialIndex: 2 },
    }
    const client = toClientEvent(runEvent(RUN_STARTED, payload))
    expect(client?.payload).toStrictEqual({ runKind: 'eval' })
  })
})

describe('toClientEvent — model.response.completed', () => {
  it('carries normalized usage and drops the raw provider object', () => {
    const payload: ModelResponseCompletedPayload = {
      stopReason: 'end',
      usage: {
        normalized: { inputTokens: 100, outputTokens: 20 },
        provider: { some_internal_field: 'raw-provider-shape', account_id: 'acct_secret' },
      },
      firstTokenAt: 1001,
      lastTokenAt: 1050,
      deltaCount: 12,
    }
    const client = toClientEvent(runEvent(MODEL_RESPONSE_COMPLETED, payload))
    expect(client?.payload).toStrictEqual({
      stopReason: 'end',
      usage: { inputTokens: 100, outputTokens: 20 },
      firstTokenAt: 1001,
      lastTokenAt: 1050,
      deltaCount: 12,
    })
  })
})

describe('toClientEvent — a response body an older log recorded', () => {
  it('drops it, even with internal revealed', () => {
    const current: ModelResponseCompletedPayload = {
      stopReason: 'end',
      usage: { normalized: { inputTokens: 10, outputTokens: 2 }, provider: {} },
      deltaCount: 0,
    }
    // Logs from whorl 0.4 can carry one on a tool's own model call.
    const payload = Object.assign({}, current, {
      response: inlineText('{"levels":["close","far"]}', ['internal'], 'application/json'),
    })
    for (const revealTags of [undefined, new Set<ContentTag>(['internal', 'tool-io'])]) {
      const client = toClientEvent(
        runEvent(MODEL_RESPONSE_COMPLETED, payload),
        revealTags === undefined ? {} : { revealTags },
      )
      expect(client?.payload).toStrictEqual({
        stopReason: 'end',
        usage: { inputTokens: 10, outputTokens: 2 },
        deltaCount: 0,
      })
      expect(JSON.stringify(client)).not.toContain('levels')
    }
  })
})

describe('toClientEvent — run.cancelled', () => {
  it('carries what the cancelled turn cost, with the raw provider object dropped', () => {
    const payload: RunCancelledPayload = {
      parts: [inlineText('half an ans', ['model-output'])],
      deltaCount: 4,
      usage: {
        normalized: { inputTokens: 90, outputTokens: 3 },
        provider: { account_id: 'acct_secret' },
      },
      firstTokenAt: 1001,
      lastTokenAt: 1004,
    }
    const client = toClientEvent(runEvent(RUN_CANCELLED, payload))
    expect(client?.payload).toMatchObject({
      deltaCount: 4,
      usage: { inputTokens: 90, outputTokens: 3 },
      firstTokenAt: 1001,
      lastTokenAt: 1004,
    })
    expect(JSON.stringify(client)).not.toContain('acct_secret')
  })

  it('leaves the three out when the provider reported nothing', () => {
    const payload: RunCancelledPayload = { parts: [], deltaCount: 0 }
    const client = toClientEvent(runEvent(RUN_CANCELLED, payload))
    // Absent, not zero. A cancelled turn nobody can price and one that cost
    // nothing are different facts, and a defaulted 0 would merge them.
    expect(client?.payload).toStrictEqual({ parts: [], deltaCount: 0 })
  })
})

function toolCallCompletedPayload(): ToolCallCompletedPayload {
  return {
    name: 'search',
    result: inlineText('{"results":["a","b"]}', ['tool-io']),
    isError: false,
    durationMs: 42,
    fulfilledBy: {
      kind: 'tool',
      fixture: {
        sourceRunId: runId('run_source'),
        sourceToolCallId: toolCallId('call_source'),
        matchTier: 'exact',
      },
    },
  }
}

describe('toClientEvent — tool.call.completed', () => {
  it('hides the result by default and drops the eval fixture block', () => {
    const client = toClientEvent(runEvent(TOOL_CALL_COMPLETED, toolCallCompletedPayload()))
    expect(client?.payload).toStrictEqual({
      name: 'search',
      result: {
        kind: 'redacted',
        mediaType: 'text/plain',
        bytes: toolCallCompletedPayload().result.bytes,
        hash: toolCallCompletedPayload().result.hash,
        tags: ['tool-io'],
      },
      isError: false,
      durationMs: 42,
      fulfilledBy: { kind: 'tool' },
    })
  })

  it('drops a detail an older log recorded, even when tool-io and internal are revealed', () => {
    // Logs from whorl 0.4 can carry one on a tool call's completion.
    const payload = Object.assign({}, toolCallCompletedPayload(), {
      detail: inlineText('{"candidates":["r1","r2"]}', ['internal'], 'application/json'),
    })
    const client = toClientEvent(runEvent(TOOL_CALL_COMPLETED, payload), {
      revealTags: new Set<ContentTag>(['tool-io', 'internal']),
    })
    expect(client?.payload).not.toHaveProperty('detail')
    expect(JSON.stringify(client)).not.toContain('candidates')
  })

  it('shows an ending tagged model-output, and redacts one a guardrail has yet to check', () => {
    const ending = (tags: readonly ContentTag[]) =>
      toClientEvent(
        runEvent(TOOL_CALL_COMPLETED, {
          ...toolCallCompletedPayload(),
          endTurn: inlineText('None found.', tags),
        }),
      )?.payload
    expect(ending(['model-output'])).toMatchObject({
      endTurn: { kind: 'inline', data: 'None found.' },
    })
    expect(ending(['internal'])).toMatchObject({ endTurn: { kind: 'redacted' } })
    expect(JSON.stringify(ending(['internal']))).not.toContain('None found.')
  })

  it('reveals the result when revealTags includes tool-io', () => {
    const client = toClientEvent(runEvent(TOOL_CALL_COMPLETED, toolCallCompletedPayload()), {
      revealTags: new Set<ContentTag>(['tool-io']),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const resultPayload = client?.payload as { result: { kind: string; data?: string } }
    expect(resultPayload.result.kind).toBe('inline')
    expect(resultPayload.result.data).toBe('{"results":["a","b"]}')
  })
})

describe('toClientEvent — tool.call.failed', () => {
  it('keeps the failure and drops the eval fixture block', () => {
    const payload: ToolCallFailedPayload = {
      code: 'timeout',
      message: 'the tool took too long',
      retriable: true,
      name: 'search',
      durationMs: 30_000,
      fulfilledBy: toolCallCompletedPayload().fulfilledBy,
    }
    const client = toClientEvent(runEvent(TOOL_CALL_FAILED, payload))
    expect(client?.payload).toStrictEqual({
      code: 'timeout',
      message: 'the tool took too long',
      retriable: true,
      name: 'search',
      durationMs: 30_000,
      fulfilledBy: { kind: 'tool' },
    })
  })

  it('leaves fulfilledBy out when the raw event has none', () => {
    const payload: ToolCallFailedPayload = {
      code: 'boom',
      message: 'it broke',
      name: 'search',
      durationMs: 3,
    }
    expect(toClientEvent(runEvent(TOOL_CALL_FAILED, payload))?.payload).toStrictEqual(payload)
  })
})

describe('toClientEvent — message.appended', () => {
  it('redacts parts, a tool call’s arguments, and a reasoning block, and leaves the rest of the node alone', () => {
    const node: MessageNode = {
      nodeId: nodeId('node_1'),
      parentNodeId: nodeId('node_0'),
      role: 'assistant',
      parts: [inlineText('here is my answer', ['model-output'])],
      interrupted: false,
      reasoning: {
        provider: 'anthropic',
        block: inlineText('internal chain of thought', ['internal']),
      },
      toolCalls: [
        {
          toolCallId: toolCallId('call_1'),
          name: 'search',
          arguments: inlineText('{"query":"weather"}', ['tool-io']),
        },
      ],
      isError: false,
    }
    const client = toClientEvent(conversationEvent(MESSAGE_APPENDED, node))
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const projected = client?.payload as {
      nodeId: string
      parentNodeId?: string
      role: string
      parts: readonly { kind: string }[]
      interrupted?: boolean
      isError?: boolean
      reasoning?: { provider: string; block: { kind: string } }
      toolCalls?: readonly { name: string; arguments: { kind: string } }[]
    }

    expect(projected.nodeId).toBe(node.nodeId)
    expect(projected.parentNodeId).toBe(node.parentNodeId)
    expect(projected.role).toBe('assistant')
    expect(projected.interrupted).toBe(false)
    expect(projected.isError).toBe(false)
    expect(projected.parts[0]?.kind).toBe('inline')
    expect(projected.reasoning?.provider).toBe('anthropic')
    expect(projected.reasoning?.block.kind).toBe('redacted')
    expect(projected.toolCalls?.[0]?.name).toBe('search')
    expect(projected.toolCalls?.[0]?.arguments.kind).toBe('redacted')
  })
})

describe('toClientEvent — branch.created (reused unchanged)', () => {
  it('passes the payload straight through — no content, nothing internal', () => {
    const payload: BranchCreatedPayload = { fromNodeId: nodeId('node_1'), reason: 'edit' }
    const client = toClientEvent(conversationEvent(BRANCH_CREATED, payload))
    expect(client?.payload).toStrictEqual(payload)
  })
})

describe('toClientEvent — run.status.changed (reused unchanged)', () => {
  it('passes the marker through — it exists precisely so clients can see it', () => {
    const payload: RunStatusChangedPayload = {
      runId: RUN_ID,
      status: 'paused',
      toolCallId: toolCallId('call_1'),
    }
    const client = toClientEvent(conversationEvent(RUN_STATUS_CHANGED, payload))
    expect(client?.payload).toStrictEqual(payload)
  })
})

const showArguments = (name: string): boolean => name === 'delete_note'

describe('a tool that shows its arguments', () => {
  const requested = (name: string, tags: readonly ContentTag[]) =>
    runEvent<typeof TOOL_CALL_REQUESTED, ToolCallRequestedPayload>(TOOL_CALL_REQUESTED, {
      name,
      arguments: inlineText('{"title":"Taxes"}', tags, 'application/json'),
    })
  const shown = (event: ReturnType<typeof requested>, reveal?: ReadonlySet<ContentTag>): boolean =>
    JSON.stringify(
      toClientEvent(event, {
        showArguments,
        ...(reveal === undefined ? {} : { revealTags: reveal }),
      }),
    ).includes('Taxes')

  it('reveals that tool and no other', () => {
    expect(shown(requested('delete_note', ['tool-io']))).toBe(true)
    expect(shown(requested('search', ['tool-io']))).toBe(false)
  })

  it('keeps arguments that also carry a more restricted tag hidden', () => {
    expect(shown(requested('delete_note', ['tool-io', 'internal']))).toBe(false)
    expect(shown(requested('delete_note', ['tool-io', 'secret']))).toBe(false)
    expect(shown(requested('delete_note', []))).toBe(false)
  })

  it('leaves what revealTags reveals as it was', () => {
    expect(shown(requested('search', ['tool-io']), new Set<ContentTag>(['tool-io']))).toBe(true)
  })
})
