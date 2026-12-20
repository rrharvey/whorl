import { describe, expect, it } from 'vitest'
import { createResumeState, parseSseFrame } from './resume.js'

function frame(data: Record<string, unknown>, event = String(data['type'])): string {
  const id = typeof data['seq'] === 'number' ? `id: ${data['seq']}\n` : ''
  return `event: ${event}\n${id}data: ${JSON.stringify(data)}`
}

function durable(id: string, seq: number, runId?: string): Record<string, unknown> {
  return {
    id,
    type: runId === undefined ? 'message.appended' : 'step.started',
    durability: 'durable',
    ts: 0,
    conversationId: 'c1',
    seq,
    ...(runId === undefined ? {} : { runId }),
    payload: {},
  }
}

describe('parseSseFrame', () => {
  it('reads the event name and joins data lines', () => {
    expect(parseSseFrame('event: x\ndata: {"a":\ndata: 1}')).toStrictEqual({
      event: 'x',
      data: { a: 1 },
    })
  })

  it('names a frame with no event line "message", per the SSE standard', () => {
    expect(parseSseFrame('data: {}')?.event).toBe('message')
  })

  it('skips a frame with no data, or data that is not JSON', () => {
    expect(parseSseFrame('event: x')).toBeUndefined()
    expect(parseSseFrame('event: x\ndata: {nope')).toBeUndefined()
  })
})

describe('createResumeState', () => {
  it('moves each stream position from the event seq, never from the id line', () => {
    const resume = createResumeState()
    resume.watchRun('run_1')
    resume.accept(`event: message.appended\nid: 99\ndata: ${JSON.stringify(durable('e1', 3))}`)
    resume.accept(frame(durable('e2', 7, 'run_1')))
    expect(resume.query()).toStrictEqual({
      runId: 'run_1',
      sinceConversationSeq: 3,
      sinceRunSeq: 7,
    })
  })

  it('ignores the seq of a run it is not watching', () => {
    const resume = createResumeState()
    resume.watchRun('run_1')
    resume.accept(frame(durable('e1', 5, 'run_other')))
    expect(resume.position().runSeq).toBe(0)
  })

  it('drops a second copy of an id', () => {
    const resume = createResumeState()
    const raw = frame(durable('e1', 1))
    expect(resume.accept(raw).kind).toBe('event')
    expect(resume.accept(raw).kind).toBe('skipped')
  })

  it('reports caught-up', () => {
    expect(createResumeState().accept('event: caught-up\ndata: {}').kind).toBe('caught-up')
  })

  it('resets the run position when the watched run changes, and keeps the conversation one', () => {
    const resume = createResumeState()
    resume.watchRun('run_1')
    resume.accept(frame(durable('e1', 4)))
    resume.accept(frame(durable('e2', 9, 'run_1')))
    expect(resume.watchRun('run_1')).toBe(false)
    expect(resume.watchRun('run_2')).toBe(true)
    expect(resume.query()).toStrictEqual({ runId: 'run_2', sinceConversationSeq: 4 })
  })

  it('leaves positions of zero out of the query', () => {
    expect(createResumeState().query()).toStrictEqual({})
  })
})
