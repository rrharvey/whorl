import type { ClientEvent } from '../client/index.js'
import { conversationId } from '../events/index.js'
import { eventId } from '../events/ids.js'
import { describe, expect, it } from 'vitest'
import { RunBus } from './run-bus.js'

function fakeEvent(type: string): ClientEvent {
  return {
    id: eventId('evt_1'),
    type,
    durability: 'transient',
    ts: 1000,
    conversationId: conversationId('conv_1'),
    payload: {},
  }
}

describe('RunBus', () => {
  it('delivers a published event to a subscriber on the same key', () => {
    const bus = new RunBus()
    const received: ClientEvent[] = []
    bus.subscribe('conv_1', (event) => received.push(event))

    bus.publish('conv_1', fakeEvent('model.output.delta'))

    expect(received).toHaveLength(1)
    expect(received[0]?.type).toBe('model.output.delta')
  })

  it('never delivers to a subscriber on a different key', () => {
    const bus = new RunBus()
    const received: ClientEvent[] = []
    bus.subscribe('conv_2', (event) => received.push(event))

    bus.publish('conv_1', fakeEvent('model.output.delta'))

    expect(received).toHaveLength(0)
  })

  it('publishing to a key with no subscribers is a no-op, not an error', () => {
    const bus = new RunBus()
    expect(() => bus.publish('conv_nobody', fakeEvent('model.output.delta'))).not.toThrow()
  })

  it('delivers to every subscriber on a key', () => {
    const bus = new RunBus()
    const a: ClientEvent[] = []
    const b: ClientEvent[] = []
    bus.subscribe('conv_1', (event) => a.push(event))
    bus.subscribe('conv_1', (event) => b.push(event))

    bus.publish('conv_1', fakeEvent('model.output.delta'))

    expect(a).toHaveLength(1)
    expect(b).toHaveLength(1)
  })

  it('stops delivering once unsubscribed', () => {
    const bus = new RunBus()
    const received: ClientEvent[] = []
    const unsubscribe = bus.subscribe('conv_1', (event) => received.push(event))

    unsubscribe()
    bus.publish('conv_1', fakeEvent('model.output.delta'))

    expect(received).toHaveLength(0)
  })

  it('unsubscribing one listener leaves a sibling on the same key intact', () => {
    const bus = new RunBus()
    const a: ClientEvent[] = []
    const b: ClientEvent[] = []
    const unsubscribeA = bus.subscribe('conv_1', (event) => a.push(event))
    bus.subscribe('conv_1', (event) => b.push(event))

    unsubscribeA()
    bus.publish('conv_1', fakeEvent('model.output.delta'))

    expect(a).toHaveLength(0)
    expect(b).toHaveLength(1)
  })
})
