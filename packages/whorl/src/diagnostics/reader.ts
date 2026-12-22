/**
 * The log side of diagnostics: a reader that keeps nothing.
 *
 * **This is not a `Projection`, and the difference is the point.** A projection
 * writes records to a store and then moves a checkpoint, in that order, because
 * two-phase deletion destroys a record once every reader has passed it.
 * Diagnostics has no store — it hands everything to a destination and forgets
 * it — so there is no checkpoint to move and nothing whose durability one would
 * be claiming. It subscribes to the shared hub directly.
 *
 * **Diagnostics must never be listed in the deletion register.** A registered
 * reader with no checkpoint counts as position 0 and holds everything, so
 * listing this one would freeze the destruction of every conversation in the
 * tenant, quietly, with each stream showing its full length as lag. The gate
 * cannot tell that from a real reader that has never got started, because from
 * the driver's side the two are the same missing row. Nothing here can enforce
 * that; the register is host configuration. `watchReaderLag` is how the mistake
 * becomes visible.
 *
 * **Where a stream starts depends on which kind it is.** A conversation stream
 * is long-lived and its history is not what anyone is debugging, so this joins
 * at the end and drops what came before without decoding it. A run stream is
 * short and lives once, so it starts at seq 1: joining a run part-way would
 * hand over half a trace, which is the same half-kept trace that sampling on
 * `traceId` exists to avoid. A run stream found by discovery has barely
 * anything in it yet, so starting at the beginning is both cheap and complete.
 *
 * Stream discovery here is the second implementation of it — `followConversation`
 * on `createProjection` is the first. Duplicating it keeps this package from
 * dragging in the checkpoint machinery it exists to avoid. A third one should
 * push the shared part down into `packages/log` rather than copy this.
 */

import { decodeEvent } from '../events/codec.js'
import type {
  ConversationScope,
  LogRecord,
  StorageDriver,
  StreamHub,
  StreamId,
  StreamSubscription,
} from '../log/index.js'
import { streamKey } from '../log/stream.js'
import { classifyReaderFault, messageOf } from './fault.js'
import type { Sampler } from './sample.js'
import { SAMPLE_ALL } from './sample.js'
import type { DiagnosticSink } from './sink.js'
import { safeSink } from './sink.js'
import { traceRecord } from './trace.js'

const DEFAULT_DISCOVERY_INTERVAL_MS = 1000
const READER_NAME = 'diagnostics'

/**
 * What the diagnostics reader needs: the driver, the shared hub, the sink, and
 * an optional sampler.
 *
 * @stable
 */
export interface DiagnosticsReaderConfig {
  readonly driver: StorageDriver
  readonly hub: StreamHub
  readonly sink: DiagnosticSink
  /** Defaults to keeping every trace. */
  readonly sample?: Sampler
  /**
   * Whether a failure's trace record carries the error's message beside its
   * code. Defaults to false, because a message can quote content, such as the
   * start of a reply that was not valid JSON or whatever a tool put in its
   * error.
   */
  readonly revealErrorMessages?: boolean
  /** How often a followed conversation asks for new run streams. Defaults to 1s. */
  readonly discoveryIntervalMs?: number
  /** Injectable so a test gets fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * The diagnostics reader. It follows streams through the shared hub and hands
 * trace records to the sink.
 *
 * @stable
 */
export interface DiagnosticsReader {
  /** Starts reading one stream. Resolves once everything it will replay has been handed over. */
  follow(stream: StreamId): Promise<void>
  /**
   * Follows a conversation's own stream and every run stream under it,
   * including runs that start later. Resolves once the streams that exist right
   * now have been picked up; keeps looking until {@link
   * DiagnosticsReader.unfollowConversation} or {@link DiagnosticsReader.stop}.
   *
   * Asking again for a conversation already followed starts nothing new. It
   * looks for new streams once and resolves when they are picked up.
   */
  followConversation(scope: ConversationScope): Promise<void>
  /**
   * Stops looking for new streams in a conversation and closes every stream of
   * it this reader follows. A conversation not being followed is left alone.
   *
   * Following it again later starts fresh. This reader keeps no checkpoint, so
   * each run stream starts over at seq 1 and the sink can see a past run's
   * trace a second time, the same as after a restart.
   *
   * A host that follows a conversation only while it matters calls this when it
   * stops mattering. Each followed conversation otherwise keeps a discovery loop
   * for as long as the reader runs.
   */
  unfollowConversation(scope: ConversationScope): Promise<void>
  stop(): Promise<void>
}

interface Follower {
  readonly stream: StreamId
  readonly subscription: StreamSubscription
  readonly ready: Promise<void>
  /**
   * Resolves `ready`. Closing a subscription does not call its `onEnd`, so a
   * stream closed before it caught up needs this, or whoever awaits `ready`
   * waits forever.
   */
  readonly settle: () => void
}

/** One conversation whose streams are being looked for. */
interface Followed {
  readonly abort: AbortController
  /** Aborts when the conversation is unfollowed or the reader stops. */
  readonly signal: AbortSignal
  /** Every pass started by a repeat call, so an unfollow can wait them out. */
  readonly passes: Set<Promise<void>>
  loop: Promise<void>
}

/**
 * Creates the diagnostics reader. It keeps no store and saves no position, so a
 * host must never list it as a reader a deletion waits for.
 *
 * @stable
 */
export function createDiagnosticsReader(config: DiagnosticsReaderConfig): DiagnosticsReader {
  const sink = safeSink(config.sink)
  const sample = config.sample ?? SAMPLE_ALL
  const revealErrorMessages = config.revealErrorMessages ?? false
  const now = config.now ?? Date.now
  const discoveryIntervalMs = config.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS
  const followers = new Map<string, Follower>()
  const discoveries = new Set<Promise<void>>()
  const conversations = new Map<string, Followed>()
  const controller = new AbortController()
  let stopped = false

  function reportFault(error: unknown, stream?: StreamId): void {
    sink.emit({
      kind: 'fault',
      at: now(),
      severity: 'error',
      detail: classifyReaderFault(error, READER_NAME),
      ...(stream === undefined ? {} : { stream }),
      error,
    })
  }

  function follow(stream: StreamId): Promise<void> {
    if (stopped) return Promise.resolve()
    const key = streamKey(stream)
    const existing = followers.get(key)
    if (existing !== undefined) return existing.ready

    // A conversation stream joins at the end; a run stream joins at its start.
    // The hub reports `onCaughtUp` once a subscriber holds everything the log
    // had when it joined, which is exactly the point history stops and live
    // begins — so "skip history" needs no tail lookup, just a flag that flips.
    const skipHistory = stream.scope === 'conversation'
    let live = !skipHistory
    // Assigned by the executor, which runs before this line finishes.
    let settle: (() => void) | undefined
    const ready = new Promise<void>((resolve) => {
      settle = resolve
    })

    const subscription = config.hub.subscribe(stream, {
      fromSeq: 1,
      onRecords: (records) => {
        // Dropped without decoding. History on a conversation stream is bytes
        // this sink has no use for, and decoding it to throw it away would be
        // the cost that starting at the tail exists to avoid.
        if (!live) return
        for (const record of records) handle(record, stream)
      },
      onCaughtUp: () => {
        live = true
        settle?.()
      },
      onEnd: (reason) => {
        followers.delete(key)
        if (reason.kind === 'failed') reportFault(reason.error, stream)
        settle?.()
      },
    })

    followers.set(key, { stream, subscription, ready, settle: () => settle?.() })
    return ready
  }

  function handle(record: LogRecord, stream: StreamId): void {
    const decoded = decodeEvent(record.bytes)
    if (!decoded.ok) {
      // A record this build cannot read is a fault, and unlike a projection
      // this reader does not stop for it: there is no checkpoint behind it to
      // protect, and stopping would cost the rest of the trace.
      sink.emit({
        kind: 'fault',
        at: now(),
        severity: 'error',
        stream,
        detail: {
          kind: 'unreadable-record',
          reader: READER_NAME,
          seq: record.seq,
          issues: decoded.issues,
        },
      })
      return
    }
    const event = decoded.value
    if (event.durability !== 'durable') {
      // Transient events never enter the log, so one here means the driver
      // handed back something that was never written.
      sink.emit({
        kind: 'fault',
        at: now(),
        severity: 'error',
        stream,
        traceId: event.traceId,
        detail: {
          kind: 'unreadable-record',
          reader: READER_NAME,
          seq: record.seq,
          issues: ['a transient event was stored in the durable log'],
        },
      })
      return
    }
    if (!sample(event.traceId)) return
    sink.emit(traceRecord({ event, stream, at: now(), revealErrorMessages }))
  }

  function followConversation(scope: ConversationScope): Promise<void> {
    if (stopped) return Promise.resolve()
    const key = conversationKey(scope)
    const existing = conversations.get(key)
    if (existing !== undefined) {
      const pass = discover(scope, existing.signal)
      existing.passes.add(pass)
      void pass.finally(() => existing.passes.delete(pass))
      return pass
    }

    const abort = new AbortController()
    const followed: Followed = {
      abort,
      signal: AbortSignal.any([controller.signal, abort.signal]),
      passes: new Set(),
      loop: Promise.resolve(),
    }
    conversations.set(key, followed)
    const first = discover(scope, followed.signal)
    const loop = first.then(() => poll(scope, followed.signal))
    followed.loop = loop
    discoveries.add(loop)
    void loop.finally(() => discoveries.delete(loop))
    // Resolves on the first sweep. The loop behind it keeps running, so a run
    // that starts in a minute is picked up without the caller waiting for it.
    return first
  }

  async function unfollowConversation(scope: ConversationScope): Promise<void> {
    const key = conversationKey(scope)
    const followed = conversations.get(key)
    if (followed !== undefined) {
      conversations.delete(key)
      followed.abort.abort()
      // A sweep already in flight checks the signal before it follows
      // anything, so once these settle no stream of this conversation appears.
      await Promise.allSettled([followed.loop, ...followed.passes])
    }
    // Every stream of the conversation, however it came to be followed.
    for (const [followerKey, follower] of followers) {
      if (
        follower.stream.tenantId !== scope.tenantId ||
        follower.stream.conversationId !== scope.conversationId
      ) {
        continue
      }
      followers.delete(followerKey)
      follower.subscription.close()
      follower.settle()
    }
  }

  async function discover(scope: ConversationScope, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    let streams: readonly StreamId[]
    try {
      streams = await config.driver.listStreams(scope)
    } catch (error) {
      sink.emit({
        kind: 'fault',
        at: now(),
        severity: 'error',
        detail: { kind: 'other', message: `stream discovery failed: ${messageOf(error)}` },
        error,
      })
      return
    }
    // Unfollowed while the listing was out. Following now would bring back
    // streams the unfollow has already let go of.
    if (signal.aborted) return
    await Promise.all(streams.map((stream) => follow(stream)))
  }

  async function poll(scope: ConversationScope, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one sweep at a time, by design
      await sleep(discoveryIntervalMs, signal)
      if (signal.aborted) return
      // oxlint-disable-next-line eslint/no-await-in-loop
      await discover(scope, signal)
    }
  }

  return {
    follow,
    followConversation,
    unfollowConversation,
    async stop(): Promise<void> {
      stopped = true
      controller.abort()
      for (const follower of followers.values()) {
        follower.subscription.close()
        follower.settle()
      }
      followers.clear()
      conversations.clear()
      await Promise.all(discoveries)
    },
  }
}

function conversationKey(scope: ConversationScope): string {
  return `${scope.tenantId}\u0000${scope.conversationId}`
}

/** Sleeps, waking early when the signal aborts, and never holding the process open. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const settle = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', settle)
      // oxlint-disable-next-line promise/no-multiple-resolved -- timer and abort listener each cancel the other
      resolve()
    }
    const timer = setTimeout(settle, ms)
    timer.unref()
    signal.addEventListener('abort', settle, { once: true })
  })
}
