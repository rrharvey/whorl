import {
  conversationId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
} from '../events/index.js'
import { eventId } from '../events/ids.js'
import type { TransientRunEvent } from '../run/index.js'
import { describe, expect, it } from 'vitest'
import { deltaAt, faultAt } from './narrow.test-support.js'
import { sampleRate } from './sample.js'
import { MemoryDiagnosticSink } from './sink.js'
import { deltaSink, tee } from './tee.js'

function delta(text: string, index = 0, trace = 'trace_1'): TransientRunEvent {
  return {
    id: eventId(`evt_${index}`),
    type: 'model.output.delta',
    ev: 1,
    v: 1,
    conversationId: conversationId('conv_1'),
    ts: 1000 + index,
    traceId: traceId(trace),
    tenantId: tenantId('tenant_1'),
    initiator: 'model',
    principal: principalId('usr_1'),
    runId: runId('run_1'),
    durability: 'transient',
    payload: { anchorId: eventId('evt_anchor'), deltaIndex: index, text },
  }
}

describe('tee', () => {
  it('gives every sink the event', () => {
    const first: TransientRunEvent[] = []
    const second: TransientRunEvent[] = []
    const sink = tee([(event) => first.push(event), (event) => second.push(event)])

    sink(delta('hello'))

    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
  })

  /**
   * The answer a list on `RunWriterOptions.sink` would have had to pick, and
   * the reason the field stays singular: this is composition logic, not writing
   * logic.
   */
  it('calls the later sinks even when an earlier one throws', () => {
    const seen: string[] = []
    const sink = tee([
      () => {
        throw new Error('the client went away')
      },
      () => seen.push('second'),
    ])

    expect(() => sink(delta('hello'))).not.toThrow()
    expect(seen).toStrictEqual(['second'])
  })

  /**
   * The run writer swallows what a sink throws, because a sink taking a model
   * call down with it would be worse. Before the tee, swallowed meant nobody
   * ever heard about it.
   */
  it('reports a sink that threw as a fault', () => {
    const diagnostics = new MemoryDiagnosticSink()
    const sink = tee(
      [
        () => {
          throw new Error('the client went away')
        },
      ],
      { diagnostics },
    )

    sink(delta('hello'))

    expect(diagnostics.records).toHaveLength(1)
    const fault = faultAt(diagnostics.records, 0)
    expect(fault.kind).toBe('fault')
    expect(fault.detail).toStrictEqual({
      kind: 'sink-threw',
      message: 'the client went away',
    })
    expect(fault.traceId).toBe('trace_1')
  })

  it('drops a throw when no destination was given, as the writer does', () => {
    const sink = tee([
      () => {
        throw new Error('nowhere to say so')
      },
    ])
    expect(() => sink(delta('hello'))).not.toThrow()
  })
})

describe('deltaSink', () => {
  it('records that a delta arrived and how big it was', () => {
    const diagnostics = new MemoryDiagnosticSink()
    const sink = deltaSink({ sink: diagnostics, now: () => 5000 })

    sink(delta('hello', 3))

    const record = deltaAt(diagnostics.records, 0)
    expect(record.kind).toBe('delta')
    expect(record.deltaIndex).toBe(3)
    expect(record.length).toBe(5)
    expect(record.at).toBe(5000)
    expect(record.ts).toBe(1003)
  })

  /**
   * Deltas are the largest thing diagnostics could produce, and almost all of
   * their value is in the timing. What they said is restated by the durable
   * event that follows.
   */
  it('records a tool’s progress by its index and its size as JSON, never its data', () => {
    const diagnostics = new MemoryDiagnosticSink()
    const { payload: _payload, ...common } = delta('')
    deltaSink({ sink: diagnostics, now: () => 5000 })({
      ...common,
      type: 'tool.progress',
      toolCallId: toolCallId('call_1'),
      payload: { index: 3, data: { phase: 'reading' } },
    })

    const record = deltaAt(diagnostics.records, 0)
    expect(record).toMatchObject({
      type: 'tool.progress',
      toolCallId: 'call_1',
      deltaIndex: 3,
      length: '{"phase":"reading"}'.length,
    })
    expect(JSON.stringify(record)).not.toContain('reading')
  })

  it('never carries the text', () => {
    const diagnostics = new MemoryDiagnosticSink()
    const sink = deltaSink({ sink: diagnostics })

    sink(delta('the secret answer is 42'))

    expect(JSON.stringify(diagnostics.records)).not.toContain('secret answer')
  })

  it('drops a delta whose trace missed the rate', () => {
    const diagnostics = new MemoryDiagnosticSink()
    const sink = deltaSink({ sink: diagnostics, sample: sampleRate(0.7) })

    sink(delta('kept', 0, 'trace_kept'))
    sink(delta('dropped', 1, 'trace_drop'))

    expect(diagnostics.records).toHaveLength(1)
    expect(deltaAt(diagnostics.records, 0).traceId).toBe('trace_kept')
  })
})
