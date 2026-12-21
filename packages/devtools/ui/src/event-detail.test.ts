import { describe, expect, it } from 'vitest'
import { clockTime, describeEvent, eventFacts, eventOwner, formatGap } from './event-detail.js'

const nameNode = (nodeId: string): string | undefined =>
  nodeId === 'n1' ? 'user · Plan two days in Kyoto' : undefined

describe('describeEvent', () => {
  it('reads the facts that matter out of each payload', () => {
    expect(describeEvent('run.started', { runKind: 'turn' })).toBe('turn')
    expect(describeEvent('run.started', { runKind: 'conversation', agent: 'weather' })).toBe(
      'conversation · weather',
    )
    expect(describeEvent('conversation.agent.bound', { agent: 'weather' })).toBe('weather')
    expect(describeEvent('guardrail.evaluated', { verdict: 'allow' })).toBe('allow')
    expect(
      describeEvent('guardrail.evaluated', { verdict: 'replace', reasons: ['link', 'phone'] }),
    ).toBe('replace · link, phone')
    expect(describeEvent('guardrail.evaluated', { verdict: 'error', durationMs: 40 })).toBe(
      'error · the check threw · 40ms',
    )
    expect(describeEvent('run.completed', { stepCount: 3 })).toBe('3 steps')
    expect(describeEvent('step.started', { stepIndex: 0 })).toBe('step 0')
    expect(describeEvent('context.assembled', { model: 'fake-model', headNodeId: 'n1' })).toBe(
      'fake-model · from n1',
    )
    expect(
      describeEvent('model.request.retried', {
        code: 'overloaded_error',
        attempt: 1,
        delayMs: 500,
      }),
    ).toBe('overloaded_error · attempt 1 · waiting 500ms')
    expect(describeEvent('model.request.started', { model: 'm', renderedBytes: 2048 })).toBe(
      'm · 2.0KB sent',
    )
    expect(
      describeEvent('model.response.completed', {
        stopReason: 'end',
        usage: { normalized: { inputTokens: 1800, outputTokens: 96 } },
      }),
    ).toBe('end · 1,800 in, 96 out')
    expect(describeEvent('tool.call.completed', { name: 'clock', isError: true })).toBe(
      'clock · error',
    )
    expect(describeEvent('branch.created', { fromNodeId: 'n2', reason: 'edit' })).toBe(
      'edit · from n2',
    )
  })

  it('says nothing rather than guessing when the payload is not what it expected', () => {
    expect(describeEvent('run.started', undefined)).toBe('')
    expect(describeEvent('model.response.completed', { stopReason: 'end' })).toBe('end')
    expect(describeEvent('something.new', { anything: 1 })).toBe('')
  })
})

/** The label and value of each fact, without the hover text. */
const rows = (type: string, payload: unknown): { label: string; value: string }[] =>
  eventFacts(type, payload, nameNode).map(({ label, value }) => ({ label, value }))

describe('eventFacts', () => {
  it('says what recovery did with a run and with each unfinished call', () => {
    const payload = {
      action: 'ended',
      stepIndex: 2,
      calls: [
        {
          toolCallId: 'call_1',
          name: 'send_note',
          reconciliation: 'unknown-outcome',
          action: 'failed',
        },
        { toolCallId: 'call_2', name: 'forecast', reconciliation: 're-execute', action: 'failed' },
      ],
    }
    expect(describeEvent('run.recovered', payload)).toBe('ended · 2 unfinished calls')
    expect(describeEvent('run.recovered', { action: 'carried-on', calls: [] })).toBe('carried-on')
    expect(rows('run.recovered', payload)).toEqual([
      { label: 'action', value: 'ended' },
      { label: 'stepIndex', value: '2' },
      {
        label: 'calls',
        value: 'send_note: unknown-outcome, failed · forecast: re-execute, failed',
      },
    ])
  })

  it('names the calls a started call ran beside, and how many could run at once', () => {
    const payload = {
      name: 'forecast',
      effectful: false,
      honorsIdempotencyKey: false,
      batch: { toolCallIds: ['call_1', 'call_2'], concurrency: 4 },
    }
    expect(describeEvent('tool.call.started', payload)).toBe('forecast · with 1 more')
    expect(rows('tool.call.started', payload).slice(-2)).toEqual([
      { label: 'batch', value: 'call_1, call_2' },
      { label: 'concurrency', value: '4' },
    ])
  })

  it('labels each line with the field it was read from', () => {
    expect(rows('context.assembled', { headNodeId: 'n1', model: 'fake-model' })).toEqual([
      { label: 'headNodeId', value: 'user · Plan two days in Kyoto' },
      { label: 'model', value: 'fake-model' },
    ])
  })

  it('falls back to the id when the node is not on the loaded tree', () => {
    expect(rows('branch.created', { fromNodeId: 'n9', reason: 'edit' })).toEqual([
      { label: 'reason', value: 'edit' },
      { label: 'fromNodeId', value: 'n9' },
    ])
  })

  it('shows the stop reason as recorded and the token counts in full', () => {
    expect(
      rows('model.response.completed', {
        stopReason: 'tool-use',
        usage: {
          normalized: {
            inputTokens: 1800,
            outputTokens: 96,
            cacheReadTokens: 12_400,
            cacheWriteTokens: 0,
          },
        },
        deltaCount: 4,
      }),
    ).toEqual([
      { label: 'stopReason', value: 'tool-use' },
      { label: 'usage.normalized.inputTokens', value: '1,800' },
      { label: 'usage.normalized.outputTokens', value: '96' },
      { label: 'usage.normalized.cacheReadTokens', value: '12,400' },
      { label: 'usage.normalized.cacheWriteTokens', value: '0' },
      { label: 'deltaCount', value: '4' },
    ])
  })

  it('keeps the plain sentence for the hover', () => {
    const [stop] = eventFacts('model.response.completed', { stopReason: 'tool-use' }, nameNode)
    expect(stop?.hint).toBe('The model stopped because it called a tool.')
  })

  it('reads a tool result out of its content part', () => {
    expect(
      rows('tool.call.completed', {
        name: 'weather',
        isError: false,
        result: { kind: 'inline', data: '18C and clear', mediaType: 'text/plain', bytes: 13 },
        durationMs: 1204,
        fulfilledBy: { kind: 'tool' },
      }),
    ).toEqual([
      { label: 'name', value: 'weather' },
      { label: 'isError', value: 'false' },
      { label: 'result', value: '18C and clear' },
      { label: 'durationMs', value: '1,204 ms' },
      { label: 'fulfilledBy', value: 'tool' },
    ])
  })

  it('says where a restated field lives when the step only pointed at it', () => {
    const pointed = rows('context.assembled', {
      model: 'm',
      systemPrompt: { hash: 'sha256:abc', seq: 4 },
      toolSchemaVersions: [],
    })
    expect(pointed).toContainEqual({
      label: 'systemPrompt',
      value: 'unchanged since an earlier step of this run',
    })
    const blob = rows('context.assembled', {
      model: 'm',
      systemPrompt: { hash: 'sha256:abc', uri: 'blob:1' },
    })
    expect(blob).toContainEqual({
      label: 'systemPrompt',
      value: 'kept outside the log, beside this event',
    })
  })

  it('reads a failure the same way wherever it was written', () => {
    expect(
      rows('step.failed', {
        stepIndex: 2,
        code: 'stale-head',
        message: 'the head moved',
        retriable: true,
      }),
    ).toEqual([
      { label: 'stepIndex', value: '2' },
      { label: 'code', value: 'stale-head' },
      { label: 'message', value: 'the head moved' },
      { label: 'retriable', value: 'true' },
    ])
    expect(
      rows('tool.call.failed', { name: 'weather', code: 'timeout', message: 'took too long' }),
    ).toEqual([
      { label: 'name', value: 'weather' },
      { label: 'code', value: 'timeout' },
      { label: 'message', value: 'took too long' },
    ])
  })

  it('leaves out anything the event did not record', () => {
    expect(rows('run.completed', {})).toEqual([])
    expect(rows('something.new', { anything: 1 })).toEqual([])
    expect(rows('run.started', undefined)).toEqual([])
  })

  it('says what a retry saw and how long it waited', () => {
    expect(
      rows('model.request.retried', {
        attempt: 1,
        code: 'rate_limit_error',
        message: 'rate limited',
        status: 429,
        retryAfterMs: 1200,
        delayMs: 1200,
      }),
    ).toEqual([
      { label: 'attempt', value: '1' },
      { label: 'code', value: 'rate_limit_error' },
      { label: 'message', value: 'rate limited' },
      { label: 'status', value: '429' },
      { label: 'retryAfterMs', value: '1,200 ms' },
      { label: 'delayMs', value: '1,200 ms' },
    ])
    // A failure with no HTTP response has no status and no wait the provider
    // asked for, so neither line appears.
    expect(
      rows('model.request.retried', {
        attempt: 2,
        code: 'connection-error',
        message: 'connection lost',
        delayMs: 500,
      }),
    ).toEqual([
      { label: 'attempt', value: '2' },
      { label: 'code', value: 'connection-error' },
      { label: 'message', value: 'connection lost' },
      { label: 'delayMs', value: '500 ms' },
    ])
  })

  it('counts the retries a response survived', () => {
    expect(
      rows('model.response.completed', { stopReason: 'end', deltaCount: 2, retries: 2 }),
    ).toContainEqual({ label: 'retries', value: '2' })
  })
})

describe('eventOwner', () => {
  const runs = new Map([
    ['r1', { sequence: 1, modelCalls: 3 }],
    ['r2', { sequence: 2, modelCalls: 1 }],
  ])

  it('names the run and the step inside it', () => {
    expect(eventOwner({ type: 'model.request.started', runId: 'r1', stepIndex: 2 }, runs)).toBe(
      'run 1 s2',
    )
  })

  it('leaves the step off a run that only called the model once', () => {
    expect(eventOwner({ type: 'step.started', runId: 'r2', stepIndex: 0 }, runs)).toBe('run 2')
  })

  it('leaves the step off an event that brackets the whole run', () => {
    expect(eventOwner({ type: 'run.completed', runId: 'r1', stepIndex: 2 }, runs)).toBe('run 1')
  })

  it('gives a message the run that wrote it, and the conversation the rest', () => {
    expect(eventOwner({ type: 'message.appended', causedByRunId: 'r1' }, runs)).toBe('run 1')
    expect(eventOwner({ type: 'message.appended' }, runs)).toBe('conversation')
  })

  it('falls back to the run id when the run is not in the listing', () => {
    expect(eventOwner({ type: 'run.started', runId: 'r9' }, runs)).toBe('r9')
  })
})

describe('formatGap', () => {
  it('scales the unit to the gap', () => {
    expect(formatGap(400)).toBe('400ms later')
    expect(formatGap(4200)).toBe('4s later')
    expect(formatGap(240_000)).toBe('4m later')
    expect(formatGap(7_200_000)).toBe('2h later')
    expect(formatGap(172_800_000)).toBe('2d later')
  })
})

describe('clockTime', () => {
  it('is the time of day, to the millisecond', () => {
    expect(clockTime(Date.UTC(2026, 0, 1, 12, 4, 1, 220))).toBe('12:04:01.220')
  })
})
