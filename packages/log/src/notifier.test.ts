import { conversationId, runId, tenantId } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { LocalLogNotifier } from './notifier.js'
import type { StreamId } from './stream.js'

const RUN_STREAM: StreamId = {
  scope: 'run',
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
  runId: runId('run_1'),
}

const OTHER_RUN: StreamId = { ...RUN_STREAM, runId: runId('run_2') }

const CONVERSATION_STREAM: StreamId = {
  scope: 'conversation',
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

describe('LocalLogNotifier', () => {
  it('delivers a hint to every watcher of that stream', () => {
    const notifier = new LocalLogNotifier()
    const seen: number[] = []
    notifier.watch(RUN_STREAM, (tailSeq) => seen.push(tailSeq))
    notifier.watch(RUN_STREAM, (tailSeq) => seen.push(tailSeq * 10))

    notifier.notify(RUN_STREAM, 3)
    expect(seen).toStrictEqual([3, 30])
  })

  it('keeps streams separate, including run versus conversation scope', () => {
    const notifier = new LocalLogNotifier()
    const seen: string[] = []
    notifier.watch(RUN_STREAM, () => seen.push('run_1'))
    notifier.watch(OTHER_RUN, () => seen.push('run_2'))
    notifier.watch(CONVERSATION_STREAM, () => seen.push('conversation'))

    notifier.notify(RUN_STREAM, 1)
    expect(seen).toStrictEqual(['run_1'])
  })

  it('stops delivering after unsubscribe', () => {
    const notifier = new LocalLogNotifier()
    const seen: number[] = []
    const unsubscribe = notifier.watch(RUN_STREAM, (tailSeq) => seen.push(tailSeq))

    notifier.notify(RUN_STREAM, 1)
    unsubscribe()
    notifier.notify(RUN_STREAM, 2)
    expect(seen).toStrictEqual([1])
  })

  it('never throws, even when a listener does', () => {
    const notifier = new LocalLogNotifier()
    const seen: number[] = []
    notifier.watch(RUN_STREAM, () => {
      throw new Error('bad listener')
    })
    notifier.watch(RUN_STREAM, (tailSeq) => seen.push(tailSeq))

    expect(() => notifier.notify(RUN_STREAM, 5)).not.toThrow()
    // The listener after the throwing one still hears the hint.
    expect(seen).toStrictEqual([5])
  })

  it('is silent for a stream nobody watches', () => {
    const notifier = new LocalLogNotifier()
    expect(() => notifier.notify(RUN_STREAM, 1)).not.toThrow()
  })
})
