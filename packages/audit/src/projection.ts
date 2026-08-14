/**
 * The audit projection: the first reader in this codebase that saves its place.
 *
 * It tails a stream through the shared hub, folds each record through the
 * filter, makes the resulting records durable, and only then moves its
 * checkpoint. That order is the whole point — see `store.ts`.
 *
 * A conversation's tool calls are spread over several streams: the
 * conversation's own, one per run, and one per sub-agent run under those. The
 * chain audit exists to record runs through sub-agents, so following only the
 * conversation would miss most of it. Which streams exist is the one question a
 * fold cannot answer about itself — it would have to read a stream to learn the
 * stream is there — so {@link AuditProjection.followConversation} asks the
 * driver, and keeps asking, because a run that starts in a minute has no stream
 * yet.
 *
 * A record it cannot read stops it where it stands. Everything before the bad
 * record is made durable and checkpointed, and the stream advances no further.
 * A gap in an audit trail is nobody's problem to fix, because nothing knows it
 * is there; a stalled reader shows up in {@link readerLag} within a minute.
 */

import { decodeEvent } from '@rharvey/whorl-events'
import {
  streamKey,
  type ConversationScope,
  type LogRecord,
  type StorageDriver,
  type StreamHub,
  type StreamId,
  type StreamSubscription,
} from '@rharvey/whorl-log'
import { DEFAULT_AUDIT_FILTER, type AuditFilter } from './filter.js'
import { DEFAULT_AUDIT_READER, toAuditRecord } from './project.js'
import type { AuditRecord } from './record.js'
import type { AuditStore } from './store.js'

const DEFAULT_DISCOVERY_INTERVAL_MS = 1000

/** A record the projection refused to fold, and the position it stopped at. */
export class UnreadableRecordError extends Error {
  override readonly name = 'UnreadableRecordError'
  readonly stream: StreamId
  readonly seq: number
  readonly issues: readonly string[]

  constructor(stream: StreamId, seq: number, issues: readonly string[]) {
    super(`audit stopped at seq ${seq} of ${streamKey(stream)}: ${issues.join('; ')}`)
    this.stream = stream
    this.seq = seq
    this.issues = issues
  }
}

/**
 * Thrown by {@link AuditProjection.waitFor} when the projection stopped before
 * reaching the position asked for.
 *
 * Resolving instead would be a claim that audit has the event durably, which is
 * the one thing a caller uses `waitFor` to find out.
 */
export class AuditStoppedError extends Error {
  override readonly name = 'AuditStoppedError'

  constructor(stream: StreamId, seq: number) {
    super(`audit stopped before folding ${streamKey(stream)} through seq ${seq}`)
  }
}

export interface AuditProjectionConfig {
  readonly driver: StorageDriver
  readonly hub: StreamHub
  readonly store: AuditStore
  /** Defaults to {@link DEFAULT_AUDIT_READER}. Give a rebuild its own name. */
  readonly reader?: string
  /** Defaults to {@link DEFAULT_AUDIT_FILTER}. */
  readonly filter?: AuditFilter
  /** How often a followed conversation asks for new run streams. Defaults to 1s. */
  readonly discoveryIntervalMs?: number
  /**
   * Called when a stream stops advancing. A failure also rejects whatever
   * {@link AuditProjection.follow} or {@link AuditProjection.waitFor} promise
   * is outstanding, so this is how a caller hears about one that arrives after
   * everything has been awaited.
   */
  readonly onError?: (error: unknown, stream?: StreamId) => void
}

export interface AuditProjection {
  /** The name this projection checkpoints under. */
  readonly reader: string
  /**
   * Starts folding `stream`. Resolves once everything the log held when it
   * joined is durable in the store and checkpointed.
   */
  follow(stream: StreamId): Promise<void>
  /**
   * Follows a conversation's own stream and every run stream under it,
   * including runs that start later. Resolves once the streams that exist right
   * now are caught up; keeps looking for new ones until {@link
   * AuditProjection.stop}.
   */
  followConversation(scope: ConversationScope): Promise<void>
  /**
   * Resolves once this projection has folded and checkpointed `stream` through
   * `seq`. Starts following the stream if it is not already.
   *
   * This is read-your-writes for a projection: a writer knows the `seq` it
   * wrote, so a caller that needs audit to have seen it can wait for exactly
   * that much and no more.
   *
   * Rejects with {@link AuditStoppedError} if the projection stops first, and
   * with whatever stopped the stream if the fold failed. Resolving in those
   * cases would say audit holds an event it does not.
   */
  waitFor(stream: StreamId, seq: number): Promise<void>
  /** The highest `seq` checkpointed on `stream` by this process, or 0. */
  position(stream: StreamId): number
  stop(): Promise<void>
}

interface Waiter {
  readonly seq: number
  readonly resolve: () => void
  readonly reject: (error: unknown) => void
}

interface Follower {
  readonly stream: StreamId
  subscription: StreamSubscription | undefined
  pending: LogRecord[]
  draining: boolean
  /** The last position made durable, both in the store and as a checkpoint. */
  checkpointSeq: number
  hubCaughtUp: boolean
  readyFired: boolean
  ready: Promise<void>
  settleReady: (error?: unknown) => void
  waiters: Waiter[]
  failure: unknown
}

function makeFollower(stream: StreamId, checkpointSeq: number): Follower {
  const follower: Follower = {
    stream,
    subscription: undefined,
    pending: [],
    draining: false,
    checkpointSeq,
    hubCaughtUp: false,
    readyFired: false,
    ready: Promise.resolve(),
    settleReady: () => {},
    waiters: [],
    failure: undefined,
  }
  follower.ready = new Promise<void>((resolve, reject) => {
    follower.settleReady = (error?: unknown) => {
      if (follower.readyFired) return
      follower.readyFired = true
      if (error === undefined) resolve()
      else if (error instanceof Error) reject(error)
      else reject(new Error('the audit projection stopped', { cause: error }))
    }
  })
  // Nothing may await `ready` yet, and a failure before something does would
  // otherwise surface as an unhandled rejection.
  follower.ready.catch(() => {})
  return follower
}

function settleWaiters(follower: Follower): void {
  if (follower.waiters.length === 0) return
  const remaining: Waiter[] = []
  for (const waiter of follower.waiters) {
    if (waiter.seq <= follower.checkpointSeq) waiter.resolve()
    else remaining.push(waiter)
  }
  follower.waiters = remaining
}

function maybeReady(follower: Follower): void {
  if (follower.failure !== undefined) return
  if (!follower.hubCaughtUp || follower.draining || follower.pending.length > 0) return
  follower.settleReady()
}

export function createAuditProjection(config: AuditProjectionConfig): AuditProjection {
  const reader = config.reader ?? DEFAULT_AUDIT_READER
  const filter = config.filter ?? DEFAULT_AUDIT_FILTER
  const discoveryIntervalMs = config.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS
  const followers = new Map<string, Follower>()
  const starting = new Map<string, Promise<void>>()
  const drains = new Set<Promise<void>>()
  const discoveries = new Set<Promise<void>>()
  const stopping = new AbortController()

  function report(error: unknown, stream?: StreamId): void {
    try {
      config.onError?.(error, stream)
    } catch {
      // A broken error callback must not take the projection with it.
    }
  }

  function failFollower(follower: Follower, error: unknown): void {
    if (follower.failure !== undefined) return
    follower.failure = error
    follower.subscription?.close()
    follower.subscription = undefined
    for (const waiter of follower.waiters) waiter.reject(error)
    follower.waiters = []
    follower.settleReady(error)
    report(error, follower.stream)
  }

  /**
   * Folds everything queued, in batches, one batch at a time. Records first,
   * then the checkpoint, so a crash between them re-folds rather than skips.
   */
  async function drain(follower: Follower): Promise<void> {
    if (follower.draining || follower.failure !== undefined) return
    follower.draining = true
    try {
      while (follower.pending.length > 0 && !stopping.signal.aborted) {
        const batch = follower.pending
        follower.pending = []

        const records: AuditRecord[] = []
        let throughSeq = follower.checkpointSeq
        let unreadable: UnreadableRecordError | undefined
        for (const record of batch) {
          const decoded = decodeEvent(record.bytes)
          if (!decoded.ok) {
            unreadable = new UnreadableRecordError(follower.stream, record.seq, decoded.issues)
            break
          }
          const event = decoded.value
          if (event.durability !== 'durable') {
            // Transient events never enter the log, so one here means the
            // driver handed back something that was never written. It has no
            // `seq` of its own, so audit cannot say where it belongs.
            unreadable = new UnreadableRecordError(follower.stream, record.seq, [
              'a transient event was stored in the durable log',
            ])
            break
          }
          const projected = toAuditRecord(event, { reader, filter })
          if (projected !== undefined) records.push(projected)
          throughSeq = record.seq
        }

        if (records.length > 0 || throughSeq > follower.checkpointSeq) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- the checkpoint must be durable before the next batch is read
          await config.store.append({ stream: follower.stream, reader, records, throughSeq })
          if (config.store.savesCheckpoint !== true) {
            // oxlint-disable-next-line eslint/no-await-in-loop
            await config.driver.saveCheckpoint(reader, follower.stream, throughSeq)
          }
          follower.checkpointSeq = throughSeq
          settleWaiters(follower)
        }

        if (unreadable !== undefined) throw unreadable
      }
    } catch (error) {
      failFollower(follower, error)
    } finally {
      follower.draining = false
    }
    maybeReady(follower)
  }

  function kickDrain(follower: Follower): void {
    const promise = drain(follower)
    drains.add(promise)
    void promise.finally(() => drains.delete(promise))
  }

  async function startFollowing(stream: StreamId, key: string): Promise<void> {
    const from = await config.driver.loadCheckpoint(reader, stream)
    if (stopping.signal.aborted) return
    // Another caller may have finished starting this stream while we awaited.
    const existing = followers.get(key)
    if (existing !== undefined) return existing.ready

    const follower = makeFollower(stream, from)
    followers.set(key, follower)
    follower.subscription = config.hub.subscribe(stream, {
      fromSeq: from + 1,
      onRecords: (records) => {
        follower.pending.push(...records)
        kickDrain(follower)
      },
      onCaughtUp: () => {
        follower.hubCaughtUp = true
        maybeReady(follower)
      },
      onEnd: (reason) => {
        follower.subscription = undefined
        if (reason.kind === 'failed') failFollower(follower, reason.error)
        // A clean close is the hub shutting down. Whatever was folded stays
        // checkpointed, and `stop()` is already waiting on the drains.
        else maybeReady(follower)
      },
    })
    return follower.ready
  }

  function follow(stream: StreamId): Promise<void> {
    if (stopping.signal.aborted) return Promise.resolve()
    const key = streamKey(stream)
    const existing = followers.get(key)
    if (existing !== undefined) return existing.ready
    const inFlight = starting.get(key)
    if (inFlight !== undefined) return inFlight
    const started = startFollowing(stream, key).finally(() => starting.delete(key))
    starting.set(key, started)
    return started
  }

  async function discoverOnce(scope: ConversationScope): Promise<void> {
    // The conversation's own stream, whether or not the driver holds one yet —
    // a caller may be following ahead of the first write.
    const own: StreamId = {
      scope: 'conversation',
      tenantId: scope.tenantId,
      conversationId: scope.conversationId,
    }
    const streams = await config.driver.listStreams(scope)
    const all = streams.some((stream) => stream.scope === 'conversation')
      ? streams
      : [own, ...streams]
    await Promise.all(all.map((stream) => follow(stream)))
  }

  function followConversation(scope: ConversationScope): Promise<void> {
    const first = discoverOnce(scope)
    const loop = (async () => {
      try {
        await first
      } catch (error) {
        report(error)
      }
      while (!stopping.signal.aborted) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one pass at a time, on purpose
        await sleep(discoveryIntervalMs, stopping.signal)
        if (stopping.signal.aborted) return
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop
          await discoverOnce(scope)
        } catch (error) {
          // A driver hiccup costs one discovery pass, not the loop.
          report(error)
        }
      }
    })()
    discoveries.add(loop)
    void loop.finally(() => discoveries.delete(loop))
    return first
  }

  async function waitFor(stream: StreamId, seq: number): Promise<void> {
    await follow(stream)
    const follower = followers.get(streamKey(stream))
    if (follower !== undefined && follower.failure !== undefined) throw follower.failure
    if (follower !== undefined && follower.checkpointSeq >= seq) return
    // Nothing is folding any more, so this position is never going to be
    // reached. Saying otherwise is the one answer a caller must not get.
    if (stopping.signal.aborted || follower === undefined) {
      throw new AuditStoppedError(stream, seq)
    }
    return new Promise<void>((resolve, reject) => {
      follower.waiters.push({ seq, resolve, reject })
    })
  }

  async function stop(): Promise<void> {
    stopping.abort()
    for (const follower of followers.values()) {
      follower.subscription?.close()
      follower.subscription = undefined
      follower.settleReady()
      // A waiter is a claim about a position this projection will never reach
      // now, so it is refused rather than granted.
      for (const waiter of follower.waiters) {
        waiter.reject(new AuditStoppedError(follower.stream, waiter.seq))
      }
      follower.waiters = []
    }
    await Promise.allSettled(starting.values())
    await Promise.allSettled(discoveries)
    await Promise.allSettled(drains)
  }

  return {
    reader,
    follow,
    followConversation,
    waitFor,
    position: (stream) => followers.get(streamKey(stream))?.checkpointSeq ?? 0,
    stop,
  }
}

/** Sleeps, waking early when `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const settle = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', settle)
      // oxlint-disable-next-line promise/no-multiple-resolved -- timer and abort listener each cancel the other before resolving
      resolve()
    }
    const timer = setTimeout(settle, ms)
    // A forgotten discovery loop must not hold the process open.
    timer.unref()
    signal.addEventListener('abort', settle, { once: true })
  })
}
