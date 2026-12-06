import { describe, expect, it } from 'vitest'
import {
  argumentsLine,
  buildChat,
  firstEventOf,
  guardrailBadge,
  previousCall,
  textsOf,
} from './chat.js'
import { event, node } from './fixtures.test-support.js'
import type { StreamItem } from './stream.js'
import type { TimelineEvent } from '@rrharvey/whorl-devtools'

const items = (events: readonly TimelineEvent[]): StreamItem<TimelineEvent>[] =>
  events.map((each) => ({ kind: 'event', event: each }))

const asks = {
  ...node('n2', 'assistant', 'n1'),
  parts: [],
  toolCalls: [
    {
      toolCallId: 't1',
      name: 'forecast',
      arguments: {
        kind: 'inline' as const,
        mediaType: 'application/json',
        bytes: 20,
        hash: 'sha256:00',
        tags: [],
        text: '{"place":"Cedar Ridge","days":2}',
      },
    },
  ],
}
const answer = { ...node('n3', 'tool', 'n2'), toolCallId: 't1' }
const nodes = new Map(
  [node('n1', 'user'), asks, answer, node('n4', 'assistant', 'n3')].map(
    (each) => [each.nodeId, each] as const,
  ),
)

// One turn: a question, a step that calls a tool, and a step that answers.
const turn: readonly TimelineEvent[] = [
  event(1, 100, 'message.appended', { nodeId: 'n1', role: 'user' }),
  event(1, 110, 'run.started', { runId: 'r1' }),
  event(2, 120, 'step.started', { runId: 'r1', stepIndex: 0 }),
  event(3, 130, 'model.request.retried', { runId: 'r1', stepIndex: 0 }),
  event(4, 140, 'model.response.completed', { runId: 'r1', stepIndex: 0 }),
  event(2, 150, 'message.appended', { nodeId: 'n2', role: 'assistant', causedByRunId: 'r1' }),
  event(5, 160, 'tool.call.requested', {
    runId: 'r1',
    stepIndex: 0,
    toolCallId: 't1',
    name: 'forecast',
  }),
  event(6, 170, 'tool.call.started', { runId: 'r1', stepIndex: 0, toolCallId: 't1' }),
  {
    ...event(7, 180, 'tool.call.completed', { runId: 'r1', stepIndex: 0, toolCallId: 't1' }),
    payload: { durationMs: 12, isError: false },
  },
  event(3, 190, 'message.appended', { nodeId: 'n3', role: 'tool', causedByRunId: 'r1' }),
  event(8, 200, 'step.started', { runId: 'r1', stepIndex: 1 }),
  event(9, 210, 'model.response.completed', { runId: 'r1', stepIndex: 1 }),
  event(4, 220, 'message.appended', { nodeId: 'n4', role: 'assistant', causedByRunId: 'r1' }),
  event(10, 230, 'run.completed', { runId: 'r1' }),
]

describe('buildChat', () => {
  const chat = buildChat(items(turn), nodes)

  it('lays a turn out as messages, the tool call between them, then the run line', () => {
    expect(chat.map((item) => item.kind)).toEqual(['message', 'message', 'tool', 'message', 'run'])
  })

  it('folds the result message into the tool call it answers', () => {
    const tool = chat.find((item) => item.kind === 'tool')
    expect(tool?.kind === 'tool' ? tool.call : undefined).toMatchObject({
      toolCallId: 't1',
      name: 'forecast',
      status: 'completed',
      durationMs: 12,
      runId: 'r1',
      stepIndex: 0,
      result: { nodeId: 'n3' },
    })
  })

  it('sums the run up in one line that knows its steps', () => {
    const line = chat.at(-1)
    expect(line?.kind === 'run' ? line.run : undefined).toMatchObject({
      runId: 'r1',
      lastIndex: turn.length - 1,
      retries: 1,
      troubledTools: 0,
      steps: [
        { stepIndex: 0, index: 4, toolCalls: 1, retries: 1 },
        { stepIndex: 1, index: 11, toolCalls: 0, retries: 0 },
      ],
    })
  })

  it('marks a call that ended badly, and counts it against its run', () => {
    const failed = turn.map((each) =>
      each.type === 'tool.call.completed'
        ? { ...each, type: 'tool.call.failed', payload: { message: 'no such place' } }
        : each,
    )
    const built = buildChat(items(failed), nodes)
    const tool = built.find((item) => item.kind === 'tool')
    expect(tool?.kind === 'tool' ? tool.call : undefined).toMatchObject({
      status: 'failed',
      problem: 'no such place',
    })
    const line = built.at(-1)
    expect(line?.kind === 'run' ? line.run.troubledTools : undefined).toBe(1)
  })

  it('leaves a call open while nothing has answered it', () => {
    const waiting = turn.slice(0, 7)
    const tool = buildChat(items(waiting), nodes).find((item) => item.kind === 'tool')
    expect(tool?.kind === 'tool' ? tool.call.status : undefined).toBe('open')
  })

  it('keeps a fork where the stream put it', () => {
    const fork: StreamItem<TimelineEvent> = { kind: 'fork', atNodeId: 'n1', options: [] }
    const [first, ...rest] = items(turn)
    if (first === undefined) throw new Error('no first event')
    const built = buildChat([first, fork, ...rest], nodes)
    expect(built[1]).toEqual({ kind: 'fork', atNodeId: 'n1', options: [] })
  })
})

describe('firstEventOf', () => {
  it('finds where each kind of thing starts in the stream', () => {
    expect(firstEventOf(turn, { kind: 'message', nodeId: 'n4' })?.ts).toBe(220)
    expect(firstEventOf(turn, { kind: 'tool', toolCallId: 't1' })?.ts).toBe(160)
    expect(firstEventOf(turn, { kind: 'call', runId: 'r1', stepIndex: 1 })?.ts).toBe(200)
    expect(firstEventOf(turn, { kind: 'run', runId: 'r1' })?.ts).toBe(110)
  })
})

describe('previousCall', () => {
  // A second run of one step, after the turn above.
  const later: readonly TimelineEvent[] = [
    ...turn,
    event(1, 300, 'run.started', { runId: 'r2' }),
    event(2, 310, 'step.started', { runId: 'r2', stepIndex: 0 }),
    event(3, 320, 'model.response.completed', { runId: 'r2', stepIndex: 0 }),
    event(4, 330, 'run.completed', { runId: 'r2' }),
  ]
  const chat = buildChat(items(later), nodes)

  it('is the step before, inside a run', () => {
    expect(previousCall(chat, 'r1', 1)).toStrictEqual({ runId: 'r1', stepIndex: 0 })
  })

  it("is the last step of the run before, for a run's first step", () => {
    expect(previousCall(chat, 'r2', 0)).toStrictEqual({ runId: 'r1', stepIndex: 1 })
  })

  it('is nothing for the first model call on the path, or a run the path does not hold', () => {
    expect(previousCall(chat, 'r1', 0)).toBeUndefined()
    expect(previousCall(chat, 'r9', 0)).toBeUndefined()
  })
})

const checked = (
  verdict: string,
  reasons: readonly string[] = [],
  guardrailId = 'no-links',
): TimelineEvent => ({
  ...event(9, 215, 'guardrail.evaluated', { runId: 'r1', stepIndex: 1 }),
  payload: { guardrailId, verdict, reasons },
})

describe('a guardrail check in the chat', () => {
  // The check is written on the run stream before the reply it judged lands
  // on the conversation stream.
  // The server gives a reply the step of the run event that caused it.
  const replied = event(4, 220, 'message.appended', {
    nodeId: 'n4',
    role: 'assistant',
    causedByRunId: 'r1',
    stepIndex: 1,
  })
  const ended = turn.at(-1) ?? replied
  const withCheck = (check: TimelineEvent): readonly TimelineEvent[] => [
    ...turn.slice(0, -2),
    check,
    replied,
    ended,
  ]

  it('puts the verdict on the reply the checked step wrote', () => {
    const chat = buildChat(items(withCheck(checked('replace', ['link']))), nodes)
    const reply = chat.find((item) => item.kind === 'message' && item.node.nodeId === 'n4')
    expect(reply?.kind === 'message' ? reply.guardrail : undefined).toStrictEqual({
      verdict: 'replace',
      reasons: ['link'],
      checks: [{ guardrailId: 'no-links', verdict: 'replace', reasons: ['link'] }],
    })
    const question = chat.find((item) => item.kind === 'message' && item.node.nodeId === 'n1')
    expect(question?.kind === 'message' ? question.guardrail : 'absent').toBeUndefined()
  })

  it('finds the reply whichever stream came first', () => {
    const late = [...turn.slice(0, -2), replied, checked('allow'), ended]
    const chat = buildChat(items(late), nodes)
    const reply = chat.find((item) => item.kind === 'message' && item.node.nodeId === 'n4')
    expect(reply?.kind === 'message' ? reply.guardrail?.verdict : undefined).toBe('allow')
  })

  it('puts the verdict on the run line step too, for a check that left no reply', () => {
    const chat = buildChat(items(withCheck(checked('error'))), nodes)
    const line = chat.at(-1)
    const steps = line?.kind === 'run' ? line.run.steps : []
    expect(steps.map((step) => step.guardrail?.verdict)).toStrictEqual([undefined, 'error'])
  })

  it('keeps every check on a step, and shows the verdict that changed the reply most', () => {
    const both = [
      ...turn.slice(0, -2),
      checked('edit', ['phone'], 'no-phones'),
      checked('allow', [], 'polite'),
      replied,
      ended,
    ]
    const chat = buildChat(items(both), nodes)
    const reply = chat.find((item) => item.kind === 'message' && item.node.nodeId === 'n4')
    expect(reply?.kind === 'message' ? reply.guardrail : undefined).toStrictEqual({
      verdict: 'edit',
      reasons: ['phone'],
      checks: [
        { guardrailId: 'no-phones', verdict: 'edit', reasons: ['phone'] },
        { guardrailId: 'polite', verdict: 'allow', reasons: [] },
      ],
    })
  })

  it('shows a verdict a newer build wrote over an allow', () => {
    const both = [
      ...turn.slice(0, -2),
      checked('allow', [], 'first'),
      checked('quarantine', [], 'second'),
      replied,
      ended,
    ]
    const chat = buildChat(items(both), nodes)
    const reply = chat.find((item) => item.kind === 'message' && item.node.nodeId === 'n4')
    expect(reply?.kind === 'message' ? reply.guardrail?.verdict : undefined).toBe('quarantine')
  })

  it('counts the retries before a reply, and weighs a fallback by the verdict it applied', () => {
    const retried: TimelineEvent = {
      ...event(9, 205, 'guardrail.evaluated', { runId: 'r1', stepIndex: 0 }),
      payload: { guardrailId: 'no-links', verdict: 'retry', retry: { outcome: 'retried' } },
    }
    const fellBack: TimelineEvent = {
      ...event(9, 215, 'guardrail.evaluated', { runId: 'r1', stepIndex: 1 }),
      payload: {
        guardrailId: 'no-links',
        verdict: 'retry',
        retry: { outcome: 'fallback', applied: 'replace', fallbackReason: 'limit' },
      },
    }
    const chat = buildChat(items([...turn.slice(0, -2), retried, fellBack, replied, ended]), nodes)
    const reply = chat.find((item) => item.kind === 'message' && item.node.nodeId === 'n4')
    expect(reply?.kind === 'message' ? reply.askedAgain : undefined).toStrictEqual([0])
    expect(reply?.kind === 'message' ? reply.guardrail?.verdict : undefined).toBe('replace')
    const line = chat.at(-1)
    const steps = line?.kind === 'run' ? line.run.steps : []
    expect(steps.map((step) => step.guardrail?.verdict)).toStrictEqual(['retry', 'replace'])
    expect(guardrailBadge('retry').word).toBe('held back, asked again')
  })

  it('marks a check of a tool’s ending apart from a reply check', () => {
    const ending: TimelineEvent = {
      ...event(9, 215, 'guardrail.evaluated', { runId: 'r1', stepIndex: 1 }),
      payload: { guardrailId: 'no-links', verdict: 'allow', subject: 'ending', fromToolCall: 't1' },
    }
    const chat = buildChat(items(withCheck(ending)), nodes)
    const reply = chat.find((item) => item.kind === 'message' && item.node.nodeId === 'n4')
    expect(reply?.kind === 'message' ? reply.guardrail?.checks : undefined).toStrictEqual([
      { guardrailId: 'no-links', verdict: 'allow', reasons: [], ending: true },
    ])
  })

  it('puts an ending check on the ending, not on the message that asked for the tool', () => {
    // One step: the model asks for the tool (n2), and the tool's result ends
    // the turn with n4. Both messages carry step 0.
    const toolEnded: readonly TimelineEvent[] = [
      event(1, 100, 'message.appended', { nodeId: 'n1', role: 'user' }),
      event(1, 110, 'run.started', { runId: 'r1' }),
      event(2, 150, 'message.appended', {
        nodeId: 'n2',
        role: 'assistant',
        causedByRunId: 'r1',
        stepIndex: 0,
      }),
      {
        ...event(5, 195, 'guardrail.evaluated', { runId: 'r1', stepIndex: 0 }),
        payload: { guardrailId: 'no-links', verdict: 'replace', subject: 'ending' },
      },
      event(4, 220, 'message.appended', {
        nodeId: 'n4',
        role: 'assistant',
        causedByRunId: 'r1',
        stepIndex: 0,
      }),
      event(10, 230, 'run.completed', { runId: 'r1' }),
    ]
    const chat = buildChat(items(toolEnded), nodes)
    const badge = (id: string) => {
      const found = chat.find((item) => item.kind === 'message' && item.node.nodeId === id)
      return found?.kind === 'message' ? found.guardrail?.verdict : 'missing'
    }
    expect(badge('n2')).toBeUndefined()
    expect(badge('n4')).toBe('replace')
  })

  it('gives each verdict a badge', () => {
    expect(guardrailBadge('allow')).toStrictEqual({ kind: 'muted', word: 'checked' })
    expect(guardrailBadge('replace').word).toBe('replaced')
    expect(guardrailBadge('edit').word).toBe('edited')
    expect(guardrailBadge('error')).toStrictEqual({ kind: 'error', word: 'check failed' })
    expect(guardrailBadge('quarantine').word).toBe('quarantine')
  })
})

describe('reading a message for the chat', () => {
  it('gives each text part of a message that is all text, kept apart', () => {
    expect(textsOf(node('n1', 'user'))).toEqual(['said by user'])
    expect(textsOf(asks)).toBeUndefined()
  })

  it('puts JSON arguments on one line', () => {
    expect(argumentsLine(asks.toolCalls[0]?.arguments)).toBe('place: Cedar Ridge, days: 2')
  })
})
