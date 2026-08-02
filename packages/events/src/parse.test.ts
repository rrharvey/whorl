import { describe, expect, it } from 'vitest'
import { ENVELOPE_VERSION } from './envelope.js'
import type { ConversationScopedEvent, RunScopedEvent, TransientEvent } from './envelope.js'
import { conversationId, principalId, runId, tenantId, traceId } from './ids.js'
import { parseEnvelope } from './parse.js'
import { newEventId } from './ulid.js'

function baseFields() {
  return {
    id: newEventId(),
    ev: ENVELOPE_VERSION,
    v: 1,
    conversationId: conversationId('conv_1'),
    ts: 1_786_579_200_123,
    traceId: traceId('trace_1'),
    tenantId: tenantId('acme'),
    initiator: 'user',
    principal: principalId('usr_8f3k2'),
  }
}

function runScopedEvent(overrides: Record<string, unknown> = {}) {
  return {
    ...baseFields(),
    type: 'step.started',
    durability: 'durable',
    seq: 1,
    runId: runId('run_1'),
    payload: {},
    ...overrides,
  }
}

function conversationScopedEvent(overrides: Record<string, unknown> = {}) {
  return {
    ...baseFields(),
    type: 'message.appended',
    durability: 'durable',
    seq: 1,
    payload: {},
    ...overrides,
  }
}

function transientEvent(overrides: Record<string, unknown> = {}) {
  return {
    ...baseFields(),
    type: 'model.output.delta',
    durability: 'transient',
    runId: runId('run_1'),
    payload: { anchorId: 'req_1', deltaIndex: 0 },
    ...overrides,
  }
}

function issuesOf(value: unknown): readonly string[] {
  const result = parseEnvelope(value)
  return result.ok ? [] : result.issues
}

describe('parseEnvelope', () => {
  it('accepts a run-scoped event', () => {
    expect(parseEnvelope(runScopedEvent()).ok).toBe(true)
  })

  it('accepts a conversation-scoped event', () => {
    expect(parseEnvelope(conversationScopedEvent()).ok).toBe(true)
  })

  it('accepts a transient event', () => {
    expect(parseEnvelope(transientEvent()).ok).toBe(true)
  })

  it('rejects a non-object', () => {
    expect(issuesOf(null)).toEqual(['event must be an object'])
    expect(issuesOf([])).toEqual(['event must be an object'])
    expect(issuesOf('{}')).toEqual(['event must be an object'])
  })

  it('reports every problem at once', () => {
    const issues = issuesOf({ ...runScopedEvent(), id: '', traceId: 42, durability: 'loud' })
    expect(issues).toHaveLength(3)
  })

  it.each(['id', 'type', 'conversationId', 'traceId', 'tenantId', 'principal'])(
    'requires %s',
    (field) => {
      const event: Record<string, unknown> = runScopedEvent()
      delete event[field]
      expect(issuesOf(event)).toEqual([`${field} must be a non-empty string`])
    },
  )

  it('requires a payload object', () => {
    expect(issuesOf(runScopedEvent({ payload: undefined }))).toEqual(['payload must be an object'])
    expect(issuesOf(runScopedEvent({ payload: 'text' }))).toEqual(['payload must be an object'])
  })

  it('requires v to be a version number, not a string', () => {
    expect(issuesOf(runScopedEvent({ v: '1' }))).toEqual(['v must be an integer >= 1'])
    expect(issuesOf(runScopedEvent({ v: 0 }))).toEqual(['v must be an integer >= 1'])
  })

  it('allows ts to be zero but not negative or fractional', () => {
    expect(parseEnvelope(runScopedEvent({ ts: 0 })).ok).toBe(true)
    expect(issuesOf(runScopedEvent({ ts: -1 }))).toEqual(['ts must be an integer >= 0'])
    expect(issuesOf(runScopedEvent({ ts: 1.5 }))).toEqual(['ts must be an integer >= 0'])
  })

  it('accepts a well-formed fulfilledBy and rejects a malformed one', () => {
    const fulfilled = { kind: 'user', principal: 'usr_9k2' }
    expect(parseEnvelope(conversationScopedEvent({ fulfilledBy: fulfilled })).ok).toBe(true)
    expect(issuesOf(conversationScopedEvent({ fulfilledBy: { kind: 'user' } }))).toEqual([
      'principal must be a non-empty string',
    ])
    expect(issuesOf(conversationScopedEvent({ fulfilledBy: 'usr_9k2' }))).toEqual([
      'fulfilledBy must be an object when present',
    ])
  })

  describe('sequencing', () => {
    it('requires seq on durable events', () => {
      expect(issuesOf(runScopedEvent({ seq: undefined }))).toEqual(['seq must be an integer >= 1'])
    })

    it('numbers scopes from 1', () => {
      expect(issuesOf(runScopedEvent({ seq: 0 }))).toEqual(['seq must be an integer >= 1'])
    })

    it('rejects seq on transient events, which never enter the durable log', () => {
      expect(issuesOf(transientEvent({ seq: 1 }))).toHaveLength(1)
    })
  })

  describe('scopes', () => {
    it('rejects stepId on conversation-scoped events', () => {
      expect(issuesOf(conversationScopedEvent({ stepId: 'step_1' }))).toHaveLength(1)
    })

    it('rejects parentRunId on conversation-scoped events', () => {
      expect(issuesOf(conversationScopedEvent({ parentRunId: 'run_0' }))).toHaveLength(1)
    })

    it('allows toolCallId on conversation-scoped events, for suspensions that outlive their run', () => {
      const expired = conversationScopedEvent({ type: 'tool.call.expired', toolCallId: 'call_1' })
      expect(parseEnvelope(expired).ok).toBe(true)
    })

    it('requires runId on transient events', () => {
      expect(issuesOf(transientEvent({ runId: undefined }))).toEqual([
        'runId is required on transient events',
      ])
    })
  })

  describe('ev, the envelope version', () => {
    it('is required', () => {
      expect(issuesOf(runScopedEvent({ ev: undefined }))).toEqual([
        'ev (envelope version) must be an integer >= 1',
      ])
    })

    it('refuses a version newer than this reader knows', () => {
      // Must-ignore does not cover this. A bump means the rules below may not apply.
      const issues = issuesOf(runScopedEvent({ ev: ENVELOPE_VERSION + 1 }))
      expect(issues).toEqual([`ev (envelope version) 2 is newer than this reader's 1`])
    })

    it('refuses before complaining about anything else', () => {
      const unreadable = { ev: 99, id: '', type: '', durability: 'loud' }
      expect(issuesOf(unreadable)).toHaveLength(1)
    })
  })

  describe('must-ignore', () => {
    it('accepts a type it has never heard of', () => {
      expect(parseEnvelope(runScopedEvent({ type: 'quantum.entangled' })).ok).toBe(true)
    })

    it('returns the same object, so fields from a newer producer survive', () => {
      const event = runScopedEvent({ somethingNew: 'from the future' })
      const result = parseEnvelope(event)
      expect(result.ok).toBe(true)
      expect(result.ok && result.value).toBe(event)
    })
  })
})

describe('scope types', () => {
  it('will not compile a conversation-scoped event carrying a run', () => {
    const event: ConversationScopedEvent = {
      ...baseFields(),
      initiator: 'user',
      type: 'message.appended',
      durability: 'durable',
      seq: 1,
      payload: {},
      // @ts-expect-error conversation-scoped events have no run
      runId: runId('run_1'),
    }
    expect(event.seq).toBe(1)
  })

  it('will not compile a transient event carrying a seq', () => {
    const event: TransientEvent = {
      ...baseFields(),
      initiator: 'model',
      type: 'model.output.delta',
      durability: 'transient',
      runId: runId('run_1'),
      payload: {},
      // @ts-expect-error transient events never take a sequence number
      seq: 1,
    }
    expect(event.runId).toBe('run_1')
  })

  it('will not compile a run-scoped event without a run', () => {
    // @ts-expect-error runId is required on run-scoped events
    const event: RunScopedEvent = {
      ...baseFields(),
      initiator: 'model',
      type: 'step.started',
      durability: 'durable',
      seq: 1,
      payload: {},
    }
    expect(event.seq).toBe(1)
  })
})
