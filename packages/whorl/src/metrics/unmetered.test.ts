import { conversationId, principalId, tenantId, traceId } from '../events/index.js'
import { eventId } from '../events/ids.js'
import { describe, expect, it } from 'vitest'
import type { ModelCallMetrics } from './record.js'
import { totalUp } from './store.js'

/** A model call that reported no usage, with only the fields these tests vary. */
function call(
  id: string,
  outcome: ModelCallMetrics['outcome'],
  deltaCount: number | undefined,
): ModelCallMetrics {
  return {
    id: eventId(id),
    reader: 'test',
    metricsVersion: 1,
    seq: 1,
    ts: 0,
    tenantId: tenantId('tenant'),
    conversationId: conversationId('conversation'),
    traceId: traceId('trace'),
    principal: principalId('person'),
    kind: 'model-call',
    outcome,
    ...(deltaCount === undefined ? {} : { deltaCount }),
    usageBasis: 'absent',
    cost: { state: 'unpriced', reason: 'no-usage' },
  }
}

describe('unmetered model calls', () => {
  it('counts a failed call that streamed output and reported no usage', () => {
    expect(totalUp([call('a', 'failed', 12)]).unmetered).toBe(1)
  })

  it('leaves out a failed call that streamed nothing', () => {
    expect(totalUp([call('a', 'failed', 0)]).unmetered).toBe(0)
  })

  it('counts an abandoned request', () => {
    expect(totalUp([call('a', 'abandoned', undefined)]).unmetered).toBe(1)
  })
})
