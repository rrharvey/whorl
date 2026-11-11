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
    ).toBe('end · 1.8k in, 96 out')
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

describe('eventFacts', () => {
  it('names a node id by the message it points at', () => {
    expect(
      eventFacts('context.assembled', { headNodeId: 'n1', model: 'fake-model' }, nameNode),
    ).toEqual([
      { label: 'built from', value: 'user · Plan two days in Kyoto' },
      { label: 'model', value: 'fake-model' },
    ])
  })

  it('falls back to the id when the node is not on the loaded tree', () => {
    const facts = eventFacts('branch.created', { fromNodeId: 'n9', reason: 'edit' }, nameNode)
    expect(facts).toEqual([
      { label: 'why', value: 'edit' },
      { label: 'splits after', value: 'n9' },
    ])
  })

  it('says why the model stopped in words, and counts its tokens', () => {
    expect(
      eventFacts(
        'model.response.completed',
        {
          stopReason: 'tool-use',
          usage: { normalized: { inputTokens: 1800, outputTokens: 96 } },
          deltaCount: 4,
        },
        nameNode,
      ),
    ).toEqual([
      { label: 'stopped because', value: 'it called a tool' },
      { label: 'tokens sent', value: '1.8k' },
      { label: 'tokens back', value: '96' },
      { label: 'arrived in', value: '4 pieces' },
    ])
  })

  it('reads a tool result out of its content part', () => {
    expect(
      eventFacts(
        'tool.call.completed',
        {
          name: 'weather',
          isError: false,
          result: { kind: 'inline', data: '18C and clear', mediaType: 'text/plain', bytes: 13 },
          fulfilledBy: { kind: 'tool' },
        },
        nameNode,
      ),
    ).toEqual([
      { label: 'tool', value: 'weather' },
      { label: 'answered', value: '18C and clear' },
      { label: 'ran by', value: 'tool' },
    ])
  })

  it('says where a restated field lives when the step only pointed at it', () => {
    const pointed = eventFacts(
      'context.assembled',
      { model: 'm', systemPrompt: { hash: 'sha256:abc', seq: 4 }, toolSchemaVersions: [] },
      nameNode,
    )
    expect(pointed).toContainEqual({
      label: 'system prompt',
      value: 'unchanged since an earlier step of this run',
    })
    const blob = eventFacts(
      'context.assembled',
      { model: 'm', systemPrompt: { hash: 'sha256:abc', uri: 'blob:1' } },
      nameNode,
    )
    expect(blob).toContainEqual({
      label: 'system prompt',
      value: 'kept outside the log, beside this event',
    })
  })

  it('reads a failure the same way wherever it was written', () => {
    expect(
      eventFacts(
        'step.failed',
        { stepIndex: 2, code: 'stale-head', message: 'the head moved', retriable: true },
        nameNode,
      ),
    ).toEqual([
      { label: 'step', value: '2' },
      { label: 'what went wrong', value: 'the head moved' },
      { label: 'code', value: 'stale-head' },
      { label: 'worth retrying', value: 'yes' },
    ])
    expect(
      eventFacts(
        'tool.call.failed',
        { name: 'weather', code: 'timeout', message: 'took too long' },
        nameNode,
      ),
    ).toEqual([
      { label: 'tool', value: 'weather' },
      { label: 'what went wrong', value: 'took too long' },
      { label: 'code', value: 'timeout' },
    ])
  })

  it('leaves out anything the event did not record', () => {
    expect(eventFacts('run.completed', {}, nameNode)).toEqual([])
    expect(eventFacts('something.new', { anything: 1 }, nameNode)).toEqual([])
    expect(eventFacts('run.started', undefined, nameNode)).toEqual([])
  })

  it('says what a retry saw and how long it waited', () => {
    expect(
      eventFacts(
        'model.request.retried',
        {
          attempt: 1,
          code: 'rate_limit_error',
          message: 'rate limited',
          status: 429,
          retryAfterMs: 1200,
          delayMs: 1200,
        },
        nameNode,
      ),
    ).toEqual([
      { label: 'code', value: 'rate_limit_error' },
      { label: 'what went wrong', value: 'rate limited' },
      { label: 'attempt that failed', value: '1' },
      { label: 'http status', value: '429' },
      { label: 'provider asked to wait', value: '1.2s' },
      { label: 'waited', value: '1.2s' },
    ])
    // A connection error names no status and no asked-for wait, and neither
    // line appears.
    expect(
      eventFacts(
        'model.request.retried',
        { attempt: 2, code: 'connection-error', message: 'connection lost', delayMs: 500 },
        nameNode,
      ),
    ).toEqual([
      { label: 'code', value: 'connection-error' },
      { label: 'what went wrong', value: 'connection lost' },
      { label: 'attempt that failed', value: '2' },
      { label: 'waited', value: '500ms' },
    ])
  })

  it('counts the retries a response survived', () => {
    const facts = eventFacts(
      'model.response.completed',
      { stopReason: 'end', deltaCount: 2, retries: 2 },
      nameNode,
    )
    expect(facts).toContainEqual({ label: 'attempts retried first', value: '2' })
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
