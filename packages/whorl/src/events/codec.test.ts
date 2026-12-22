import { describe, expect, it } from 'vitest'
import { decodeEvent, encodeEvent } from './codec.js'
import type { ConversationScopedEvent } from './envelope.js'
import { conversationId, eventId, principalId, tenantId, traceId } from './ids.js'

const EVENT: ConversationScopedEvent<'message.appended', { text: string }> = {
  id: eventId('01J0000000000000000000000A'),
  type: 'message.appended',
  ev: 1,
  v: 1,
  conversationId: conversationId('conv_1'),
  ts: 1_700_000_000_000,
  traceId: traceId('trace_1'),
  tenantId: tenantId('acme'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
  durability: 'durable',
  seq: 1,
  payload: { text: 'hello' },
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('encodeEvent and decodeEvent', () => {
  it('round trips an event', () => {
    const result = decodeEvent(encodeEvent(EVENT))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toStrictEqual(EVENT)
  })

  it('keeps a field this build does not know about', () => {
    // Must-ignore, from the reader's side: a newer producer's field survives a
    // round trip through this build rather than being quietly dropped.
    const withExtra = { ...EVENT, futureField: 'kept' }
    const result = decodeEvent(encodeEvent(withExtra))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toHaveProperty('futureField', 'kept')
  })

  describe('an event an earlier version wrote', () => {
    const old = {
      ...EVENT,
      type: 'context.assembled',
      runId: 'run_1',
      payload: { model: 'small-model', sampling: { maxOutputTokens: 64 }, deviations: [] },
    }

    it('comes back with its model settings under their current name, in the same place', () => {
      const result = decodeEvent(bytes(JSON.stringify(old)))
      if (!result.ok) throw new Error(result.issues.join())
      expect(result.value.v).toBe(2)
      expect(JSON.stringify(result.value.payload)).toBe(
        '{"model":"small-model","modelSettings":{"maxOutputTokens":64},"deviations":[]}',
      )
    })

    it('leaves a field of the same name alone on any other event', () => {
      const other = { ...old, type: 'host.recorded' }
      const result = decodeEvent(bytes(JSON.stringify(other)))
      if (!result.ok) throw new Error(result.issues.join())
      expect(result.value).toStrictEqual(other)
    })
  })

  it('reports malformed JSON rather than throwing', () => {
    const result = decodeEvent(bytes('{ not json'))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues[0]).toContain('not JSON')
  })

  it('reports an envelope that decodes but does not check out', () => {
    const result = decodeEvent(bytes('{"ev":1,"type":"message.appended"}'))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.length).toBeGreaterThan(1)
  })
})
