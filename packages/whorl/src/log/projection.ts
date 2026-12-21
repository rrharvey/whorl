/**
 * The machinery every checkpointing reader of the log needs.
 *
 * A projection tails a stream through the shared hub, hands each record to a
 * fold, makes whatever the fold produced durable, and only then moves its
 * checkpoint. That order is the whole point: two-phase deletion destroys a
 * record once every reader has passed it, so a checkpoint that runs ahead of
 * the work it claims destroys data nobody ever read.
 *
 * A conversation's events are spread over several streams — the conversation's
 * own, one per run, and one per sub-agent run under those. Which streams exist
 * is the one question a fold cannot answer about itself, since it would have to
 * read a stream to learn the stream is there. So {@link
 * Projection.followConversation} asks the driver, and keeps asking, because a
 * run that starts in a minute has no stream yet.
 *
 * **This is the one place in the package that reads an event.** Everywhere else
 * the log moves ordered bytes and never looks inside them — that is why
 * `LogWriter.append` takes a `(seq) => Uint8Array` callback rather than an
 * event. The read side is different: a record this build cannot decode has one
 * right answer, which is to stop the stream there, and that answer is the same
 * for every reader. One implementation of it beats one per reader.
 *
 * Two things a fold deliberately cannot ask for:
 *
 * - **It controls where reading starts, never where the checkpoint stops.** A
 *   hold-back knob would be one line of host configuration away from pinning
 *   the deletion watermark forever — a reader waiting on a span that never
 *   closes would stop a conversation being deleted, for as long as the process
 *   lived. A fold that needs state from before its checkpoint rewinds instead,
 *   which costs a re-read and blocks nothing.
 * - **There is no hook for "this stream is ending".** A fold told that would
 *   want to emit something for work still open, which means guessing whether a
 *   run that stopped writing is dead or merely waiting. Nothing can answer that.
 */

import { type DurableEvent } from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import type { LogRecord, StorageDriver } from './driver.js'
import type { StreamHub, StreamSubscription } from './hub.js'
import { streamKey, type ConversationScope, type StreamId } from './stream.js'

const DEFAULT_DISCOVERY_INTERVAL_MS = 1000
/** Streams started at once on a discovery pass. A restart finds every stream a conversation has had. */
const DISCOVERY_CONCURRENCY = 16
/**
 * How many of the newest streams a conversation's discovery remembers, which is
 * also how far back each pass looks again. Two streams opened at once can commit
 * in the other order, and only a few can be in flight at a time, so a stream that
 * shows up late is always among the last few.
 */
const DISCOVERY_WINDOW = 17

/**
 * A record the fold refused, and the position it stopped at.
 *
 * @advanced
 */
export class UnreadableRecordError extends Error {
  override readonly name = 'UnreadableRecordError'
  readonly reader: string
  readonly stream: StreamId
  readonly seq: number
  readonly issues: readonly string[]

  constructor(reader: string, stream: StreamId, seq: number, issues: readonly string[]) {
    super(`${reader} stopped at seq ${seq} of ${streamKey(stream)}: ${issues.join('; ')}`)
    this.reader = reader
    this.stream = stream
    this.seq = seq
    this.issues = issues
  }
}

/**
 * Thrown by {@link Projection.waitFor} when the projection stopped before
 * reaching the position asked for.
 *
 * Resolving instead would be a claim that the reader holds the event durably,
 * which is the one thing a caller uses `waitFor` to find out.
 *
 * @stable
 */
export class ProjectionStoppedError extends Error {
  override readonly name = 'ProjectionStoppedError'

  constructor(reader: string, stream: StreamId, seq: number) {
    super(`${reader} stopped before folding ${streamKey(stream)} through seq ${seq}`)
  }
}

/**
 * One stream's fold. Built once per stream, and free to keep whatever state it needs.
 *
 * @advanced
 */
export interface StreamFold<TRecord> {
  /**
   * First `seq` to read, inclusive. Defaults to the checkpoint plus one.
   *
   * Anything below the checkpoint is replay: those records are folded for the
   * state they carry, and whatever they produce is dropped, because a record at
   * that position was already made durable before the checkpoint moved past it.
   * A stateless fold leaves this alone and replays nothing.
   */
  readonly fromSeq?: number
  /** Folds one durable event. Empty when this event produces nothing. */
  fold(event: DurableEvent): readonly TRecord[]
}

/**
 * A fold that sometimes has to wait, such as one that reads a blob before it can
 * say what an event comes to.
 *
 * The projection folds one event at a time on a stream, so a wait holds that
 * stream's later events back and keeps them in order. A rejection stops the
 * stream the way an unwritable record does. The checkpoint stays put, and the
 * next start folds the event again.
 *
 * @advanced
 */
export interface AsyncStreamFold<TRecord> extends Omit<StreamFold<TRecord>, 'fold'> {
  fold(event: DurableEvent): readonly TRecord[] | Promise<readonly TRecord[]>
}

/**
 * What a fold is told about the stream it is about to read.
 *
 * @advanced
 */
export interface StreamStart {
  readonly stream: StreamId
  /** Where this reader left off. 0 when it never has. */
  readonly checkpointSeq: number
  /** For a fold that has to look outside its own window — a probe, or seq 1. */
  readonly driver: StorageDriver
  /** Aborts when the projection stops, so a slow open does not outlive it. */
  readonly signal: AbortSignal
}

/**
 * The records one batch of events produced, with the position to save once they are stored.
 *
 * @stable
 */
export interface ProjectionBatch<TRecord> {
  readonly stream: StreamId
  /** The projection's name, for a store that writes the checkpoint row itself. */
  readonly reader: string
  /** May be empty. A batch where nothing was in scope still moves the checkpoint. */
  readonly records: readonly TRecord[]
  /**
   * The highest `seq` this batch covers, whether or not it produced a record.
   * This is where the checkpoint goes once the records are durable, and it
   * never moves backwards.
   */
  readonly throughSeq: number
}

/**
 * Where a projection's records go. Writing the same batch twice must leave one
 * copy of each record.
 *
 * @stable
 */
export interface ProjectionStore<TRecord> {
  /**
   * Makes `batch.records` durable, returning only once they are. Keyed so that
   * folding the same event twice leaves one record.
   */
  append(batch: ProjectionBatch<TRecord>): Promise<void>
  /**
   * Set when {@link ProjectionStore.append} also makes `batch.throughSeq`
   * durable as this reader's checkpoint, in the same write. Absent or false and
   * the projection saves the checkpoint itself, after the append returns.
   *
   * The projection takes this at its word and never checks. A store that sets
   * it and does not write the row loses nothing, but never advances either, so
   * every restart folds the whole stream again.
   */
  readonly savesCheckpoint?: boolean
}

/**
 * What a projection needs: the driver, the shared hub, its store, its name, and
 * how to fold a stream.
 *
 * @advanced
 */
export interface ProjectionConfig<TRecord> {
  readonly driver: StorageDriver
  readonly hub: StreamHub
  readonly store: ProjectionStore<TRecord>
  /** The name checkpoints are saved under. Give a rebuild its own. */
  readonly reader: string
  /** Builds the fold for one stream, once, when the projection starts following it. */
  openStream(start: StreamStart): Promise<AsyncStreamFold<TRecord>> | AsyncStreamFold<TRecord>
  /** How often a followed conversation asks for new run streams. Defaults to 1s. */
  readonly discoveryIntervalMs?: number
  /**
   * Whether `event` is the last a stream will ever hold, such as a run ending.
   * Left out, every stream is followed until the projection stops.
   *
   * A follower that has folded and checkpointed such an event is released: its
   * hub subscription closes and the projection forgets it, and the checkpoint
   * stays in the store. Without this, a conversation that takes a run stream per
   * model call would hold a follower, and a poll loop, for every call it ever
   * made.
   *
   * It must only say yes for an event nothing is ever appended after. A record
   * written to a released stream is never read, and the checkpoint would stay
   * behind the tail, which holds that conversation's deletion for good.
   */
  readonly endsStream?: (event: DurableEvent) => boolean
  /**
   * Called when a stream stops advancing, and when a record below the
   * checkpoint could not be read. A failure also rejects whatever {@link
   * Projection.follow} or {@link Projection.waitFor} promise is outstanding, so
   * this is how a caller hears about one that arrives after everything has been
   * awaited.
   */
  readonly onError?: (error: unknown, stream?: StreamId) => void
}

/**
 * A reader that folds the log into records in a store and saves its position as it goes.
 *
 * @stable
 */
export interface Projection {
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
   * Projection.unfollowConversation} or {@link Projection.stop}.
   *
   * Asking again for a conversation already followed starts nothing new. It
   * looks for new streams once and resolves when they are caught up.
   */
  followConversation(scope: ConversationScope): Promise<void>
  /**
   * Stops looking for new streams in a conversation and releases every stream
   * of it this projection follows. What was folded stays checkpointed, and a
   * fold already running finishes first.
   *
   * A call waiting on one of those streams is refused with {@link
   * ProjectionStoppedError}, because nothing will fold it now. A conversation
   * not being followed is left alone, and following it again later starts from
   * the checkpoints.
   *
   * A host that follows a conversation only while it matters calls this when it
   * stops mattering. Each followed conversation otherwise keeps a discovery loop
   * for as long as the projection runs.
   */
  unfollowConversation(scope: ConversationScope): Promise<void>
  /**
   * Resolves once this projection has folded and checkpointed `stream` through
   * `seq`. Starts following the stream if it is not already.
   *
   * This is read-your-writes for a projection: a writer knows the `seq` it
   * wrote, so a caller that needs the reader to have seen it can wait for
   * exactly that much and no more.
   *
   * Rejects with {@link ProjectionStoppedError} if the projection stops first,
   * and with whatever stopped the stream if the fold failed. Resolving in those
   * cases would say the reader holds an event it does not.
   */
  waitFor(stream: StreamId, seq: number): Promise<void>
  /**
   * The highest `seq` checkpointed on `stream` by this process while it is
   * followed, or 0. A stream released at its end reads 0.
   */
  position(stream: StreamId): number
  stop(): Promise<void>
}

interface Waiter {
  readonly seq: number
  readonly resolve: () => void
  readonly reject: (error: unknown) => void
}

interface Follower<TRecord> {
  readonly stream: StreamId
  readonly fold: AsyncStreamFold<TRecord>
  /**
   * The checkpoint as it stood when this stream was opened, frozen. Records at
   * or below it are folded for their state and their output dropped.
   */
  readonly replayThroughSeq: number
  subscription: StreamSubscription | undefined
  pending: LogRecord[]
  draining: boolean
  /** The last position made durable, both in the store and as a checkpoint. */
  checkpointSeq: number
  /**
   * The `seq` of the last event folded, when that event ended the stream.
   * Cleared by any record after it, so only a stream that really ended counts.
   */
  endedAtSeq: number | undefined
  hubCaughtUp: boolean
  readyFired: boolean
  ready: Promise<void>
  settleReady: (error?: unknown) => void
  waiters: Waiter[]
  failure: unknown
}

/** What joining a stream came to: a follower, or nothing to follow. */
type Joined<TRecord> =
  | { readonly follower: Follower<TRecord> }
  /** The stream ended and this reader folded it to the end, through this `seq`. */
  | { readonly finishedThrough: number }
  /** The projection, or the conversation asking, stopped first. */
  | { readonly stopped: true }

/** One conversation whose streams are being looked for. */
interface Followed {
  readonly scope: ConversationScope
  readonly abort: AbortController
  /** Aborts when the conversation is unfollowed or the projection stops. */
  readonly signal: AbortSignal
  /** Where the next listing starts, strictly after. Absent until a window fills. */
  cursor: StreamId | undefined
  /** The newest streams seen, oldest first, so a late-committing one is not missed. */
  window: StreamId[]
  /** Whether the first pass has run, which also covers the conversation's own stream. */
  started: boolean
  passing: Promise<void>
  loop: Promise<void>
}

function makeFollower<TRecord>(
  stream: StreamId,
  fold: AsyncStreamFold<TRecord>,
  checkpointSeq: number,
): Follower<TRecord> {
  const follower: Follower<TRecord> = {
    stream,
    fold,
    replayThroughSeq: checkpointSeq,
    subscription: undefined,
    pending: [],
    draining: false,
    checkpointSeq,
    endedAtSeq: undefined,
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
      else reject(new Error('the projection stopped', { cause: error }))
    }
  })
  // Nothing may await `ready` yet, and a failure before something does would
  // otherwise surface as an unhandled rejection.
  follower.ready.catch(() => {})
  return follower
}

function settleWaiters<TRecord>(follower: Follower<TRecord>): void {
  if (follower.waiters.length === 0) return
  const remaining: Waiter[] = []
  for (const waiter of follower.waiters) {
    if (waiter.seq <= follower.checkpointSeq) waiter.resolve()
    else remaining.push(waiter)
  }
  follower.waiters = remaining
}

function maybeReady<TRecord>(follower: Follower<TRecord>): void {
  if (follower.failure !== undefined) return
  if (!follower.hubCaughtUp || follower.draining || follower.pending.length > 0) return
  follower.settleReady()
}

/**
 * Creates a projection from a fold and a store. It follows each conversation's
 * streams, writes each batch's records, then saves its position.
 *
 * @advanced
 */
export function createProjection<TRecord>(config: ProjectionConfig<TRecord>): Projection {
  const reader = config.reader
  const discoveryIntervalMs = config.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS
  const followers = new Map<string, Follower<TRecord>>()
  const starting = new Map<string, Promise<Joined<TRecord>>>()
  const drains = new Set<Promise<void>>()
  const discoveries = new Set<Promise<void>>()
  const conversations = new Map<string, Followed>()
  const stopping = new AbortController()

  function report(error: unknown, stream?: StreamId): void {
    try {
      config.onError?.(error, stream)
    } catch {
      // A broken error callback must not take the projection with it.
    }
  }

  function failFollower(follower: Follower<TRecord>, error: unknown): void {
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
  async function drain(follower: Follower<TRecord>): Promise<void> {
    if (follower.draining || follower.failure !== undefined) return
    follower.draining = true
    try {
      while (follower.pending.length > 0 && !stopping.signal.aborted) {
        const batch = follower.pending
        follower.pending = []

        const records: TRecord[] = []
        // A running maximum, so a batch that starts below the checkpoint — the
        // first one after a rewinding restart — can never drag it backwards. A
        // store that writes the checkpoint row itself would otherwise hand the
        // deletion gate a position nothing has folded.
        let throughSeq = follower.checkpointSeq
        let unreadable: UnreadableRecordError | undefined
        for (const record of batch) {
          const replaying = record.seq <= follower.replayThroughSeq
          const decoded = decodeEvent(record.bytes)
          if (!decoded.ok) {
            const error = new UnreadableRecordError(
              reader,
              follower.stream,
              record.seq,
              decoded.issues,
            )
            // Below the checkpoint there is nothing left to write, so stopping
            // would only wedge the reader on ground it has already covered.
            if (replaying) {
              report(error, follower.stream)
              continue
            }
            unreadable = error
            break
          }
          const event = decoded.value
          if (event.durability !== 'durable') {
            // Transient events never enter the log, so one here means the
            // driver handed back something that was never written. It has no
            // `seq` of its own, so the reader cannot say where it belongs.
            const error = new UnreadableRecordError(reader, follower.stream, record.seq, [
              'a transient event was stored in the durable log',
            ])
            if (replaying) {
              report(error, follower.stream)
              continue
            }
            unreadable = error
            break
          }
          // Replayed records count too: a finished stream followed again from
          // its start has to be able to see that it finished.
          follower.endedAtSeq = config.endsStream?.(event) === true ? record.seq : undefined
          const folded = follower.fold.fold(event)
          // Only a fold that had something to read waits. A plain fold costs no
          // extra turn of the event loop per event.
          // oxlint-disable-next-line eslint/no-await-in-loop -- events fold in stream order
          const produced = folded instanceof Promise ? await folded : folded
          // A replayed record was made durable before the checkpoint passed it.
          // It is folded for the state it carries and nothing else.
          if (!replaying) records.push(...produced)
          if (record.seq > throughSeq) throughSeq = record.seq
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
    maybeRelease(follower)
  }

  /**
   * Lets go of a stream that has ended and been read to its end: closes its hub
   * subscription and forgets it. The checkpoint stays in the store, and that is
   * all the deletion gate reads.
   *
   * Nothing is kept per released stream. A later `follow` finds out that it
   * ended by reading its tail, which costs a read and holds no memory.
   */
  function maybeRelease(follower: Follower<TRecord>): void {
    if (follower.endedAtSeq === undefined || follower.failure !== undefined) return
    if (!follower.hubCaughtUp || follower.draining || follower.pending.length > 0) return
    if (follower.checkpointSeq < follower.endedAtSeq || follower.waiters.length > 0) return
    follower.settleReady()
    follower.subscription?.close()
    follower.subscription = undefined
    const key = streamKey(follower.stream)
    if (followers.get(key) === follower) followers.delete(key)
  }

  function kickDrain(follower: Follower<TRecord>): void {
    const promise = drain(follower)
    drains.add(promise)
    void promise.finally(() => drains.delete(promise))
  }

  /**
   * Whether `stream` ended at its checkpoint: the last record this reader folded
   * ended it, and nothing has been written since. Two reads and no state.
   */
  async function endedAtCheckpoint(stream: StreamId, checkpointSeq: number): Promise<boolean> {
    if (config.endsStream === undefined || checkpointSeq <= 0) return false
    const [last] = await config.driver.read(stream, checkpointSeq, 1)
    if (last === undefined || last.seq !== checkpointSeq) return false
    const decoded = decodeEvent(last.bytes)
    if (!decoded.ok || decoded.value.durability !== 'durable') return false
    if (!config.endsStream(decoded.value)) return false
    return (await config.driver.read(stream, checkpointSeq + 1, 1)).length === 0
  }

  async function startFollowing(
    stream: StreamId,
    key: string,
    signal: AbortSignal,
  ): Promise<Joined<TRecord>> {
    const checkpointSeq = await config.driver.loadCheckpoint(reader, stream)
    if (signal.aborted) return { stopped: true }
    // A stream that ended and was read to its end has nothing left to follow.
    if (await endedAtCheckpoint(stream, checkpointSeq)) {
      return { finishedThrough: checkpointSeq }
    }
    if (signal.aborted) return { stopped: true }
    const fold = await config.openStream({
      stream,
      checkpointSeq,
      driver: config.driver,
      signal,
    })
    if (signal.aborted) return { stopped: true }
    // Another caller may have finished starting this stream while we awaited.
    const existing = followers.get(key)
    if (existing !== undefined) return { follower: existing }

    const follower = makeFollower(stream, fold, checkpointSeq)
    followers.set(key, follower)
    const fromSeq = Math.max(1, fold.fromSeq ?? checkpointSeq + 1)
    follower.subscription = config.hub.subscribe(stream, {
      fromSeq,
      onRecords: (records) => {
        follower.pending.push(...records)
        kickDrain(follower)
      },
      onCaughtUp: () => {
        follower.hubCaughtUp = true
        maybeReady(follower)
        maybeRelease(follower)
      },
      onEnd: (reason) => {
        follower.subscription = undefined
        if (reason.kind === 'failed') failFollower(follower, reason.error)
        // A clean close is the hub shutting down. Whatever was folded stays
        // checkpointed, and `stop()` is already waiting on the drains.
        else maybeReady(follower)
      },
    })
    return { follower }
  }

  /** Finds the follower for `stream`, starting one unless it already ended. */
  async function join(
    stream: StreamId,
    signal: AbortSignal = stopping.signal,
  ): Promise<Joined<TRecord>> {
    if (signal.aborted || stopping.signal.aborted) return { stopped: true }
    const key = streamKey(stream)
    const existing = followers.get(key)
    if (existing !== undefined) return { follower: existing }
    const inFlight = starting.get(key)
    if (inFlight !== undefined) return await inFlight
    const started = startFollowing(stream, key, signal).finally(() => starting.delete(key))
    starting.set(key, started)
    return await started
  }

  async function follow(stream: StreamId): Promise<void> {
    const joined = await join(stream)
    if ('follower' in joined) await joined.follower.ready
  }

  /** Runs `start` over every item, a few at a time, so a long list cannot flood the driver. */
  async function inBatches<T, R>(
    items: readonly T[],
    start: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results: R[] = []
    for (let at = 0; at < items.length; at += DISCOVERY_CONCURRENCY) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- the limit is the point
      results.push(...(await Promise.all(items.slice(at, at + DISCOVERY_CONCURRENCY).map(start))))
    }
    return results
  }

  /**
   * One look for new streams in a conversation.
   *
   * It asks the driver only for streams created after the cursor, which sits
   * {@link DISCOVERY_WINDOW} streams back from the newest one seen. Two streams
   * opened at the same moment may commit in the other order, so a stream can
   * appear in the log after a newer one already has. The overlap lists the last
   * few again so a late one is still found, and the window skips the ones
   * already started. What a pass reads and holds is bounded by that window and
   * by what is new, however many streams the conversation has had.
   */
  async function discoverOnce(followed: Followed): Promise<void> {
    const { scope, signal } = followed
    const listed = await config.driver.listStreams(
      scope,
      followed.cursor === undefined ? {} : { after: followed.cursor },
    )
    if (signal.aborted) return
    const seen = new Set(followed.window.map(streamKey))
    const fresh = listed.filter((stream) => !seen.has(streamKey(stream)))
    // The conversation's own stream, whether or not the driver holds one yet —
    // a caller may be following ahead of the first write.
    const own: StreamId = {
      scope: 'conversation',
      tenantId: scope.tenantId,
      conversationId: scope.conversationId,
    }
    const wanted =
      followed.started || listed.some((stream) => stream.scope === 'conversation')
        ? fresh
        : [own, ...fresh]
    followed.started = true

    const joined = await inBatches(wanted, (stream) => join(stream, signal))
    // Moved before waiting for the streams to catch up, so a stream that fails
    // to fold is reported once and not on every pass.
    followed.window = [...followed.window, ...fresh].slice(-DISCOVERY_WINDOW)
    followed.cursor = followed.window.length >= DISCOVERY_WINDOW ? followed.window[0] : undefined
    await Promise.all(joined.flatMap((one) => ('follower' in one ? [one.follower.ready] : [])))
  }

  /** Passes run one at a time, so a pass asked for by hand cannot overlap the timer's. */
  function pass(followed: Followed): Promise<void> {
    const run = followed.passing.then(
      () => discoverOnce(followed),
      () => discoverOnce(followed),
    )
    followed.passing = run.catch(() => {})
    return run
  }

  function followConversation(scope: ConversationScope): Promise<void> {
    const key = `${scope.tenantId}\u0000${scope.conversationId}`
    const existing = conversations.get(key)
    if (existing !== undefined) return pass(existing)

    const abort = new AbortController()
    const followed: Followed = {
      scope,
      abort,
      signal: AbortSignal.any([stopping.signal, abort.signal]),
      cursor: undefined,
      window: [],
      started: false,
      passing: Promise.resolve(),
      loop: Promise.resolve(),
    }
    conversations.set(key, followed)
    const first = pass(followed)
    followed.loop = (async () => {
      try {
        await first
      } catch (error) {
        report(error)
      }
      while (!followed.signal.aborted) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one pass at a time, on purpose
        await sleep(discoveryIntervalMs, followed.signal)
        if (followed.signal.aborted) return
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop
          await pass(followed)
        } catch (error) {
          // A driver hiccup costs one discovery pass, not the loop.
          report(error)
        }
      }
    })()
    discoveries.add(followed.loop)
    void followed.loop.finally(() => discoveries.delete(followed.loop))
    return first
  }

  async function unfollowConversation(scope: ConversationScope): Promise<void> {
    const key = `${scope.tenantId}\u0000${scope.conversationId}`
    const followed = conversations.get(key)
    if (followed !== undefined) {
      conversations.delete(key)
      followed.abort.abort()
      // A pass already in flight stops adding followers, because every await in
      // it checks the signal. Waiting for it means none appears after this.
      await Promise.allSettled([followed.loop, followed.passing])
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
      follower.subscription?.close()
      follower.subscription = undefined
      follower.settleReady()
      for (const waiter of follower.waiters) {
        waiter.reject(new ProjectionStoppedError(reader, follower.stream, waiter.seq))
      }
      follower.waiters = []
    }
    // A fold already running finishes and writes its checkpoint.
    await Promise.allSettled(drains)
  }

  async function waitFor(stream: StreamId, seq: number): Promise<void> {
    const joined = await join(stream)
    // Ended and read through: it holds nothing past its checkpoint and never
    // will, so a position beyond it is one this reader can never reach.
    if ('finishedThrough' in joined) {
      if (joined.finishedThrough >= seq) return
      throw new ProjectionStoppedError(reader, stream, seq)
    }
    if ('stopped' in joined) throw new ProjectionStoppedError(reader, stream, seq)
    const follower = joined.follower
    if (follower.failure !== undefined) throw follower.failure
    if (follower.checkpointSeq >= seq) return
    // Nothing is folding any more, so this position is never going to be
    // reached. Saying otherwise is the one answer a caller must not get.
    if (stopping.signal.aborted) throw new ProjectionStoppedError(reader, stream, seq)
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
        waiter.reject(new ProjectionStoppedError(reader, follower.stream, waiter.seq))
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
    unfollowConversation,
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
