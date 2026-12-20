/**
 * A conversation's run streams appear as its runs start, so the thing to get
 * right is noticing one that did not exist when the watch began. A run whose
 * stream is never picked up goes entirely unseen on a live screen, and nothing
 * says so — the screen just stops moving.
 *
 * The hub and the driver are stood in for here, because the test needs a
 * stream to appear at an exact moment and a record to land on that stream and
 * no other. Neither is possible to arrange with real ones.
 */

import type {
  ConversationScope,
  LogRecord,
  StorageDriver,
  StreamHub,
  StreamId,
  StreamSubscription,
  SubscribeOptions,
} from '@rrharvey/whorl/log'
import { streamKey } from '@rrharvey/whorl/log/advanced'
import { describe, expect, it, vi } from 'vitest'
import { watchConversation } from './watch.js'

const SCOPE: ConversationScope = {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- branded ids, and nothing here reads them as anything but keys
  tenantId: 'acme' as ConversationScope['tenantId'],
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
  conversationId: 'conv_1' as ConversationScope['conversationId'],
}

const CONVERSATION_STREAM: StreamId = { scope: 'conversation', ...SCOPE }
const RUN_STREAM: StreamId = {
  scope: 'run',
  ...SCOPE,
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above
  runId: 'run_1' as Extract<StreamId, { scope: 'run' }>['runId'],
}

const RECORD: LogRecord = { seq: 1, bytes: new Uint8Array([1]) }

/** A hub that watches nothing and lets the test decide when a stream grows. */
class FakeHub {
  readonly watching = new Map<string, SubscribeOptions>()

  subscribe(stream: StreamId, options: SubscribeOptions): StreamSubscription {
    const key = streamKey(stream)
    this.watching.set(key, options)
    return { close: () => this.watching.delete(key) }
  }

  /** Says that one stream grew, as the real hub would once it had read. */
  grow(stream: StreamId): void {
    this.watching.get(streamKey(stream))?.onRecords([RECORD])
  }

  isWatching(stream: StreamId): boolean {
    return this.watching.has(streamKey(stream))
  }
}

/** A driver that holds only the stream list, which a test moves on. */
class FakeDriver {
  streams: readonly StreamId[] = []
  listStreams(): Promise<readonly StreamId[]> {
    return Promise.resolve(this.streams)
  }
}

function start(hub: FakeHub, driver: FakeDriver, onChanged: () => void) {
  const stop = new AbortController()
  const watching = watchConversation({
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the watch uses only `listStreams`, which this answers
    driver: driver as unknown as StorageDriver,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the watch uses only `subscribe`, which this answers
    hub: hub as unknown as StreamHub,
    scope: SCOPE,
    signal: stop.signal,
    onChanged,
  })
  return { stop, watching }
}

describe('watchConversation', () => {
  it('picks up a run stream that did not exist when it started', async () => {
    const hub = new FakeHub()
    const driver = new FakeDriver()
    const onChanged = vi.fn<() => void>()
    const { stop, watching } = start(hub, driver, onChanged)

    expect(hub.isWatching(CONVERSATION_STREAM)).toBe(true)
    expect(hub.isWatching(RUN_STREAM)).toBe(false)

    // A run starts: the conversation records it, and only then does the run's
    // own stream exist.
    driver.streams = [CONVERSATION_STREAM, RUN_STREAM]
    hub.grow(CONVERSATION_STREAM)

    await vi.waitFor(() => {
      expect(hub.isWatching(RUN_STREAM)).toBe(true)
    })

    // What the run itself writes never touches the conversation's stream, so
    // this is the growth that would go unnoticed if the run were not watched.
    onChanged.mockClear()
    hub.grow(RUN_STREAM)
    await vi.waitFor(() => {
      expect(onChanged).toHaveBeenCalled()
    })

    stop.abort()
    await watching
  })

  it('gathers a burst into one telling', async () => {
    const hub = new FakeHub()
    const driver = new FakeDriver()
    const onChanged = vi.fn<() => void>()
    const { stop, watching } = start(hub, driver, onChanged)

    for (let i = 0; i < 10; i += 1) hub.grow(CONVERSATION_STREAM)

    await vi.waitFor(() => {
      expect(onChanged).toHaveBeenCalled()
    })
    expect(onChanged).toHaveBeenCalledTimes(1)

    stop.abort()
    await watching
  })

  it('stops when the hub shuts down, without waiting to be aborted', async () => {
    const hub = new FakeHub()
    const driver = new FakeDriver()
    const { stop, watching } = start(hub, driver, () => undefined)

    hub.watching.get(streamKey(CONVERSATION_STREAM))?.onEnd?.({ kind: 'closed' })

    await watching
    expect(stop.signal.aborted).toBe(false)
  })

  it('says nothing more once it has been stopped', async () => {
    const hub = new FakeHub()
    const driver = new FakeDriver()
    const onChanged = vi.fn<() => void>()
    const { stop, watching } = start(hub, driver, onChanged)

    const stream = hub.watching.get(streamKey(CONVERSATION_STREAM))
    stop.abort()
    await watching

    // The hub would have to be quick off the mark to do this, but a change
    // told to a reader that has gone is a write to a closed response.
    stream?.onRecords([RECORD])
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(onChanged).not.toHaveBeenCalled()
  })
})
