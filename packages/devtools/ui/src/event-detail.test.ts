import { EVENT_TYPES } from '@rharvey/whorl/events'
import { describe, expect, it } from 'vitest'
import {
  clockTime,
  describeEvent,
  eventOwner,
  eventSentence,
  fieldHint,
  formatGap,
} from './event-detail.js'

const nodeLabel = (nodeId: string): string | undefined =>
  nodeId === 'n1' ? 'user: Plan two days in Kyoto' : undefined

describe('describeEvent', () => {
  // Each row is a type, its payload and what its row in the stream says.
  it.each<[string, unknown, string]>([
    ['run.started', { runKind: 'turn' }, 'turn'],
    ['run.started', { runKind: 'conversation', agent: 'weather' }, 'conversation · weather'],
    ['run.completed', { stepCount: 1 }, '1 step'],
    ['run.completed', { stepCount: 3 }, '3 steps'],
    ['run.failed', { code: 'timeout', message: 'took too long' }, 'took too long'],
    ['run.recovered', { action: 'ended', calls: [{}, {}] }, 'ended · 2 unfinished calls'],
    ['run.recovered', { action: 'carried-on', calls: [] }, 'carried-on'],
    ['conversation.agent.bound', { agent: 'weather' }, 'weather'],
    ['guardrail.evaluated', { verdict: 'allow' }, 'allow'],
    [
      'guardrail.evaluated',
      { verdict: 'replace', reasons: ['link', 'phone'] },
      'replace · link, phone',
    ],
    [
      'guardrail.evaluated',
      { verdict: 'error', durationMs: 40 },
      'error · the check threw · 40 ms',
    ],
    ['context.assembled', { model: 'fake-model' }, 'built the request for fake-model'],
    [
      'model.request.started',
      { model: 'fake-model', renderedBytes: 1244 },
      'sent 1,244 B to fake-model',
    ],
    [
      'model.request.retried',
      { code: 'overloaded_error', attempt: 1, delayMs: 500 },
      'overloaded_error · attempt 1 · waited 500 ms to send it again',
    ],
    [
      'model.response.completed',
      { stopReason: 'tool-use', usage: { normalized: { inputTokens: 1800, outputTokens: 96 } } },
      'called a tool · 1,800 tokens in, 96 out',
    ],
    ['model.response.completed', { stopReason: 'end' }, 'finished'],
    [
      'tool.call.requested',
      { name: 'forecast', arguments: { kind: 'inline', data: '{"place":"Kyoto","days":2}' } },
      'forecast · place: Kyoto, days: 2',
    ],
    [
      'tool.call.started',
      { name: 'forecast', batch: { toolCallIds: ['a', 'b'] } },
      'forecast · with 1 more',
    ],
    ['tool.call.completed', { name: 'clock', isError: true }, 'clock · answered with an error'],
    ['context.state.appended', { op: 'set', slot: 'notes', key: 'k1' }, 'set notes · k1'],
  ])('%s %j reads "%s"', (type, payload, said) => {
    expect(describeEvent(type, payload)).toBe(said)
  })

  it('names the tool where only the request recorded it', () => {
    const known = { tool: 'send_note' }
    expect(describeEvent('tool.call.authorized', { decidedBy: 'human' }, known)).toBe(
      'a person approved send_note',
    )
    expect(describeEvent('tool.call.authorized', { decidedBy: 'policy' }, known)).toBe(
      'send_note needed no approval',
    )
    expect(describeEvent('run.paused', { waitingFor: 'approval' }, known)).toBe(
      'waiting for approval of send_note',
    )
    expect(describeEvent('run.paused', {}, known)).toBe('waiting for the answer of send_note')
  })

  it('names the message a branch was cut after, or its id when it is not loaded', () => {
    const branch = (fromNodeId: string) =>
      describeEvent('branch.created', { fromNodeId, reason: 'edit' }, { nodeLabel })
    expect(branch('n1')).toBe('edit · after user: Plan two days in Kyoto')
    expect(branch('n9')).toBe('edit · after n9')
  })

  it('says nothing rather than guessing when the payload is not what it expected', () => {
    expect(describeEvent('run.started', undefined)).toBe('')
    expect(describeEvent('something.new', { anything: 1 })).toBe('')
  })
})

describe('eventSentence', () => {
  it('has a sentence for every type Whorl defines', () => {
    expect(
      EVENT_TYPES.filter(({ type }) => eventSentence(type, {}) === '').map(({ type }) => type),
    ).toEqual([])
  })

  it('adds why the model stopped, where that is not simply the end', () => {
    expect(eventSentence('model.response.completed', { stopReason: 'tool-use' })).toBe(
      'The model finished answering. It stopped to call a tool.',
    )
    expect(eventSentence('model.response.completed', { stopReason: 'end' })).toBe(
      'The model finished answering.',
    )
    expect(eventSentence('model.response.completed', { stopReason: 'odd' })).toBe(
      'The model finished answering. It stopped with odd.',
    )
  })

  it('is empty for a type this build does not know', () => {
    expect(eventSentence('something.new', {})).toBe('')
  })
})

describe('fieldHint', () => {
  it('explains a field by its path, however deep it sits', () => {
    expect(
      fieldHint('model.response.completed', 'usage.normalized.outputTokens', 48, nodeLabel),
    ).toBe('Tokens the model wrote.')
    expect(fieldHint('model.response.completed', 'outputTokens', 48, nodeLabel)).toBeUndefined()
  })

  it('explains a name two types share by its own type', () => {
    const status = (type: string) => fieldHint(type, 'status', 'paused', nodeLabel)
    expect(status('run.status.changed')).toBe('The state the run is in now.')
    expect(status('model.request.retried')).toBe("The provider's HTTP status.")
  })

  it('names the message an id stands for', () => {
    expect(fieldHint('context.assembled', 'headNodeId', 'n1', nodeLabel)).toBe(
      'The message the request was built from. It is “user: Plan two days in Kyoto”.',
    )
    expect(fieldHint('context.assembled', 'headNodeId', 'n9', nodeLabel)).toBe(
      'The message the request was built from.',
    )
  })
})

describe('eventOwner', () => {
  const runs = new Map([['r1', { sequence: 1 }]])

  it('names the run and the step inside it', () => {
    expect(eventOwner({ type: 'model.request.started', runId: 'r1', stepIndex: 2 }, runs)).toBe(
      'run 1, step 2',
    )
  })

  it('leaves the step off an event that brackets the whole run', () => {
    expect(eventOwner({ type: 'run.completed', runId: 'r1', stepIndex: 2 }, runs)).toBe('run 1')
  })

  it('gives a message the run that wrote it, and the conversation the rest', () => {
    expect(eventOwner({ type: 'message.appended', causedByRunId: 'r1' }, runs)).toBe('run 1')
    expect(eventOwner({ type: 'message.appended' }, runs)).toBe('conversation')
  })

  it('falls back to the run id when the run is not in the listing', () => {
    expect(eventOwner({ type: 'run.started', runId: 'r9' }, runs)).toBe('run r9')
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
