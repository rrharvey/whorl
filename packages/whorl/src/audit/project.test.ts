import {
  conversationId,
  principalId,
  runId,
  stepId,
  tenantId,
  toolCallId,
  traceId,
  type ConversationScopedEvent,
  type RunScopedEvent,
} from '../events/index.js'
import { eventId } from '../events/ids.js'
import {
  inlineText,
  MODEL_RESPONSE_COMPLETED,
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type Failure,
  type ToolCallAuthorizedPayload,
  type ToolCallCompletedPayload,
  type ToolCallExpiredPayload,
  type ToolCallRequestedPayload,
  type ToolCallStartedPayload,
} from '../run/index.js'
import { CONVERSATION_DELETION_MARKED } from '../conversation/index.js'
import { describe, expect, it } from 'vitest'
import {
  APPROVAL_PREFIX,
  AUDIT_FILTER_VERSION,
  createAuditFilter,
  DEFAULT_AUDIT_TYPES,
} from './filter.js'
import { toAuditRecord } from './project.js'

const CONVERSATION_ID = conversationId('conv_1')
const TENANT_ID = tenantId('tenant_1')
const TRACE_ID = traceId('trace_1')
const PRINCIPAL = principalId('usr_1')
const RUN_ID = runId('run_1')
const PARENT_RUN_ID = runId('run_parent')
const STEP_ID = stepId('step_1')
const TOOL_CALL_ID = toolCallId('call_1')

function runEvent<TType extends string, TPayload>(
  type: TType,
  payload: TPayload,
): RunScopedEvent<TType, TPayload> {
  return {
    id: eventId('evt_1'),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq: 7,
    ts: 1000,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'model',
    principal: PRINCIPAL,
    runId: RUN_ID,
    parentRunId: PARENT_RUN_ID,
    stepId: STEP_ID,
    toolCallId: TOOL_CALL_ID,
    durability: 'durable',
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
    seq: 2,
    ts: 2000,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'system',
    principal: PRINCIPAL,
    durability: 'durable',
    payload,
  }
}

describe('the default filter', () => {
  it('keeps tool calls and leaves the rest of the loop out', () => {
    const started: ToolCallStartedPayload = {
      name: 'send_email',
      idempotencyKey: 'key_1',
      effectful: true,
      honorsIdempotencyKey: true,
    }
    expect(toAuditRecord(runEvent(TOOL_CALL_STARTED, started))).toBeDefined()
    expect(toAuditRecord(runEvent(MODEL_RESPONSE_COMPLETED, { stopReason: 'end' }))).toBeUndefined()
  })

  it('keeps read-only tool calls too, and says which was which', () => {
    const readOnly: ToolCallStartedPayload = {
      name: 'search',
      idempotencyKey: 'key_2',
      effectful: false,
      honorsIdempotencyKey: false,
    }
    const record = toAuditRecord(runEvent(TOOL_CALL_STARTED, readOnly))
    expect(record?.details).toEqual({
      kind: 'tool.call.started',
      name: 'search',
      idempotencyKey: 'key_2',
      effectful: false,
      honorsIdempotencyKey: false,
    })
  })

  it('matches approvals on their prefix, whatever the rest of the name turns out to be', () => {
    const record = toAuditRecord(runEvent(`${APPROVAL_PREFIX}granted`, { who: 'someone' }))
    expect(record?.type).toBe('approval.granted')
    // Nothing writes one yet, so there is no payload reader — the envelope is
    // still recorded rather than the event being dropped.
    expect(record?.details).toBeUndefined()
  })

  it('drops a type nobody put in scope', () => {
    expect(toAuditRecord(runEvent('something.new', {}))).toBeUndefined()
  })
})

describe('a record', () => {
  it('carries the whole chain of actors, not just the person at the end', () => {
    const record = toAuditRecord(
      runEvent(TOOL_CALL_AUTHORIZED, { decidedBy: 'human' } satisfies ToolCallAuthorizedPayload),
    )
    expect(record).toMatchObject({
      id: eventId('evt_1'),
      reader: 'audit',
      auditFilterVersion: AUDIT_FILTER_VERSION,
      type: TOOL_CALL_AUTHORIZED,
      seq: 7,
      tenantId: TENANT_ID,
      conversationId: CONVERSATION_ID,
      traceId: TRACE_ID,
      runId: RUN_ID,
      parentRunId: PARENT_RUN_ID,
      stepId: STEP_ID,
      toolCallId: TOOL_CALL_ID,
      initiator: 'model',
      principal: PRINCIPAL,
    })
  })

  it('keeps content as proof, never as content', () => {
    const payload: ToolCallRequestedPayload = {
      name: 'send_email',
      arguments: inlineText('{"to":"someone@example.com"}', ['tool-io']),
    }
    const record = toAuditRecord(runEvent(TOOL_CALL_REQUESTED, payload))
    expect(record?.details).toEqual({
      kind: 'tool.call.requested',
      name: 'send_email',
      arguments: {
        mediaType: 'text/plain',
        bytes: payload.arguments.bytes,
        hash: payload.arguments.hash,
        tags: ['tool-io'],
      },
    })
    expect(JSON.stringify(record)).not.toContain('someone@example.com')
  })

  it('keeps a result the same way, down to the tool answering "no"', () => {
    const payload: ToolCallCompletedPayload = {
      name: 'send_email',
      result: inlineText('mailbox full', ['tool-io']),
      isError: true,
      durationMs: 12,
      fulfilledBy: { kind: 'tool' },
    }
    const record = toAuditRecord(runEvent(TOOL_CALL_COMPLETED, payload))
    expect(record?.details).toMatchObject({
      kind: 'tool.call.completed',
      isError: true,
      durationMs: 12,
      fulfilledBy: 'tool',
    })
    expect(JSON.stringify(record)).not.toContain('mailbox full')
  })

  it('records a denial with the reason it was refused', () => {
    const payload: Failure = { code: 'unknown-tool', message: 'nothing declared it' }
    expect(toAuditRecord(runEvent(TOOL_CALL_DENIED, payload))?.details).toEqual({
      kind: 'tool.call.denied',
      code: 'unknown-tool',
      message: 'nothing declared it',
    })
  })

  it('records an expiry off the conversation stream, where it actually lands', () => {
    const payload: ToolCallExpiredPayload = {
      name: 'ask_user',
      runId: RUN_ID,
      waitedMs: 90_000,
      timeoutMs: 60_000,
    }
    const record = toAuditRecord(conversationEvent(TOOL_CALL_EXPIRED, payload))
    expect(record?.runId).toBeUndefined()
    expect(record?.details).toEqual({
      kind: 'tool.call.expired',
      name: 'ask_user',
      runId: RUN_ID,
      waitedMs: 90_000,
      timeoutMs: 60_000,
    })
  })
})

describe('a deleted conversation', () => {
  it('records who deleted it and why', () => {
    // This record outlives the conversation. Once the bytes are destroyed it
    // is the only thing that says the conversation existed at all, so it has
    // to be in the default scope rather than something a host opts into.
    const record = toAuditRecord(
      conversationEvent(CONVERSATION_DELETION_MARKED, { reason: 'user-request' }),
    )

    expect(record?.type).toBe(CONVERSATION_DELETION_MARKED)
    expect(record?.principal).toBe(PRINCIPAL)
    expect(record?.details).toEqual({
      kind: 'conversation.deletion.marked',
      reason: 'user-request',
    })
    expect(record?.auditFilterVersion).toBe(AUDIT_FILTER_VERSION)
  })

  it('keeps a reason this build has never heard of', () => {
    // Dropping it would lose the only thing that tells an erasure request
    // apart from a retention clock running out.
    const record = toAuditRecord(
      conversationEvent(CONVERSATION_DELETION_MARKED, { reason: 'court-order' }),
    )
    expect(record?.details).toEqual({ kind: 'conversation.deletion.marked', reason: 'court-order' })
  })
})

describe('widening the filter', () => {
  it('stamps the widened version, so a later reader can tell the two apart', () => {
    // One past whatever this build ships, so the test keeps meaning "a caller
    // widened the scope and said so" however many times the default moves.
    const widened = AUDIT_FILTER_VERSION + 1
    const wider = createAuditFilter({
      version: widened,
      types: [...DEFAULT_AUDIT_TYPES, MODEL_RESPONSE_COMPLETED],
      typePrefixes: [APPROVAL_PREFIX],
    })
    const record = toAuditRecord(runEvent(MODEL_RESPONSE_COMPLETED, { stopReason: 'end' }), {
      filter: wider,
    })
    expect(record?.auditFilterVersion).toBe(widened)
    expect(record?.auditFilterVersion).not.toBe(AUDIT_FILTER_VERSION)
  })

  it('lets a rebuild write under its own reader name', () => {
    const started: ToolCallStartedPayload = {
      name: 'send_email',
      idempotencyKey: 'key_3',
      effectful: true,
      honorsIdempotencyKey: false,
    }
    const record = toAuditRecord(runEvent(TOOL_CALL_STARTED, started), { reader: 'audit@2' })
    expect(record?.reader).toBe('audit@2')
  })
})
