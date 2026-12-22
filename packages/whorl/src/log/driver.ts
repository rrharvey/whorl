/**
 * The storage driver interface, and nothing else.
 *
 * The framework owns the event log's logic — buffering, ordering, `seq`
 * assignment, barrier placement, flush discipline. Hosts never reimplement any
 * of it, because a subtle bug here silently breaks resume. A host supplies only
 * what is below, which is deliberately tiny: the smaller the surface, the less
 * there is to get wrong.
 *
 * A conformance test kit checks that a driver implementation follows all these
 * rules correctly, and `@rharvey/whorl-testing` holds it.
 */

import type { ContentHash, ConversationId, PrincipalId, TenantId } from '../events/index.js'
import type { ConversationScope, StreamId } from './stream.js'

/**
 * One event on its way to disk.
 *
 * The framework encodes, so exactly one encoder exists in the system. A driver
 * stores bytes and never decodes them. A SQL driver could index `type` or `ts`
 * if it received structured fields, but nothing in this design queries the log
 * that way. Projections read forward from a checkpoint and fold.
 *
 * @stable
 */
export interface LogRecord {
  /** Starts at 1. Zero is the writer's "no events yet" sentinel. */
  readonly seq: number
  readonly bytes: Uint8Array
}

/**
 * Content kept beside the log instead of inside an event, and the hash it is
 * addressed by.
 *
 * A blob is bytes and nothing else. It carries no media type and no tags,
 * because the `ContentPart` that references it already carries both — the
 * metadata is on the event, where a reader can act on it without fetching
 * anything.
 *
 * @stable
 */
export interface BlobRecord {
  /**
   * The plain content hash, `sha256:…`. This is the address, so writing the
   * same content twice stores one copy and returns one uri.
   */
  readonly hash: ContentHash
  readonly bytes: Uint8Array
}

/** The `blob:` scheme, so the uri format is one rule rather than one per driver. */
const BLOB_SCHEME = 'blob:'

/**
 * The address of a blob inside its conversation's namespace.
 *
 * The conversation is not in the uri. Every read passes the scope, and a blob
 * that carried its own conversation could be handed to the wrong one — the
 * address would then say where to look and the caller would say somewhere else.
 *
 * The format is defined here rather than left to each driver so that two
 * drivers produce the same address for the same content, and a `ContentPart`
 * carrying one still resolves after a conversation moves between them.
 *
 * @advanced
 */
export function blobUri(hash: ContentHash): string {
  return `${BLOB_SCHEME}${hash}`
}

/**
 * The hash back out of a blob uri, or `undefined` for anything that is not one.
 *
 * Split and rebuilt rather than sliced whole, which both checks the shape — an
 * algorithm name and a digest, neither empty — and gives back the `a:b` type
 * without asserting it.
 *
 * @advanced
 */
export function blobHash(uri: string): ContentHash | undefined {
  if (!uri.startsWith(BLOB_SCHEME)) return undefined
  const rest = uri.slice(BLOB_SCHEME.length)
  const mark = rest.indexOf(':')
  if (mark <= 0 || mark === rest.length - 1) return undefined
  return `${rest.slice(0, mark)}:${rest.slice(mark + 1)}`
}

/**
 * A stream held open for append, under one epoch.
 *
 * The handle carries the epoch rather than `append` taking it, so no call site
 * can pass a stale one.
 *
 * @stable
 */
export interface AppendHandle {
  /** Monotonic. Minted by {@link StorageDriver.open}. */
  readonly epoch: number

  /**
   * Returns only once every record in the batch is durable. Rejects with
   * {@link StaleEpochError} when another writer has since opened this stream,
   * and writes nothing in that case.
   *
   * Durability is not a separate call, because two calls would mean two
   * buffers. A driver that accepted records without making them durable would
   * hold unflushed records itself, and the gapless-prefix property would depend
   * on both buffers being right.
   */
  append(records: readonly LogRecord[]): Promise<void>

  close(): Promise<void>
}

/**
 * What {@link StorageDriver.open} hands back.
 *
 * @stable
 */
export interface OpenedStream {
  readonly handle: AppendHandle
  /**
   * The highest `seq` already durable, or 0 for a stream with no events. A
   * resumed writer continues from here, never from process memory.
   */
  readonly tailSeq: number
}

/**
 * What a caller can tell the driver when it opens a stream.
 *
 * @stable
 */
export interface OpenOptions {
  /**
   * Who is opening this stream. Recorded on the stream so
   * {@link StorageDriver.listConversations} can find a person's conversations
   * without folding the log first.
   *
   * Kept the first time a stream is opened and never overwritten, so resuming a
   * conversation does not rewrite who started it. Always a host-issued
   * stand-in id, never a raw identity.
   */
  readonly principal?: PrincipalId
}

/**
 * How far one reader has folded one stream.
 *
 * A reader is named by a plain string, such as `audit` or `metrics`. The name
 * has to be stable across restarts, because that is the only way a restarted
 * process finds its own place. Never derive it from a process id or a start
 * time.
 *
 * @stable
 */
export interface Checkpoint {
  readonly reader: string
  readonly stream: StreamId
  /** The highest `seq` this reader has folded. 0 means it has folded nothing. */
  readonly seq: number
}

/**
 * How far a stream reached when the caller checked it, on the way into
 * {@link StorageDriver.destroyConversation}.
 *
 * Destruction is gated on every reader having folded a stream to its end, and
 * the check and the removal are two separate steps. Something can be appended
 * in between — a run that was already in flight when the conversation was
 * marked is the ordinary case, since it holds its own stream and only finds out
 * on its next conversation write. So the caller says what it verified and the
 * driver refuses if reality has moved.
 *
 * @stable
 */
export interface VerifiedTail {
  readonly stream: StreamId
  /** The highest `seq` the caller confirmed every reader had folded through. */
  readonly tailSeq: number
}

/**
 * Which conversations to list, in what order, and how many.
 *
 * @stable
 */
export interface ConversationQuery {
  readonly tenantId: TenantId
  /**
   * Match only conversations this principal opened a stream on. Omit to list
   * every conversation in the tenant.
   */
  readonly principal?: PrincipalId
  /** Defaults to 100. Listing a whole tenant unbounded is rarely what anyone wants. */
  readonly limit?: number
  /**
   * `activity`, the default, is most recently active first — the listing a
   * person reads. `id` is ascending by conversation id, which is the one a
   * program walking the whole tenant needs.
   *
   * The difference that matters is that only `id` can be paged to the end. A
   * conversation's activity changes while the walk is running, so a row can move
   * from a page not yet read to one already read, and be missed. Its id never
   * changes.
   */
  readonly order?: 'activity' | 'id'
  /**
   * Start after this conversation id, exclusive — the last id of the previous
   * page. Omit for the first page.
   *
   * Only with `order: 'id'`. Paging a recency listing is the mistake above, so
   * asking for it is a `RangeError` rather than a page that quietly skips rows.
   */
  readonly after?: ConversationId
}

/**
 * Which page of the most recently active conversations to list.
 *
 * @stable
 */
export interface RecentConversationsQuery {
  readonly tenantId: TenantId
  /** Match only conversations this principal opened a stream on, as in {@link ConversationQuery}. */
  readonly principal?: PrincipalId
  /** Defaults to 100. */
  readonly limit?: number
  /**
   * List only conversations whose `activity` is below this number: the last
   * row's `activity` from the page before. Omit for the first page.
   */
  readonly before?: number
}

/**
 * One conversation in a recency listing, and its place in the order.
 *
 * @stable
 */
export interface RecentConversation {
  readonly conversationId: ConversationId
  /**
   * The store's counter at the last write to any of the conversation's
   * streams. A higher number is more recent, and no two conversations in a
   * tenant share one. It is not a time.
   */
  readonly activity: number
}

/**
 * Where the log lives. A host picks a driver, such as SQLite or Postgres, and
 * every part of Whorl reads and writes the log through it.
 *
 * @stable
 */
export interface StorageDriver {
  /**
   * Mints a fresh epoch and reads the tail, in one atomic step.
   *
   * Both in one step because resume needs them consistent with each other.
   * Bumping the epoch and reading the tail separately leaves a race between
   * them.
   */
  open(stream: StreamId, options?: OpenOptions): Promise<OpenedStream>

  /**
   * Reads forward from `fromSeq` inclusive, at most `limit` records, in `seq`
   * order. A short batch means the stream ended, so callers loop until they get
   * one.
   *
   * Unfenced, taking no epoch and no handle. A projection reading the log does
   * not own the stream, and the epoch exists to stop two writers.
   */
  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]>

  /**
   * Every stream stored under one conversation: the conversation's own, plus
   * one per run that has ever opened. Empty when the conversation is unknown.
   *
   * This is the only way to find a conversation's runs, and it has to come from
   * the driver rather than from the log. A projection learns what happened by
   * folding streams, so it cannot learn which streams exist that way — it would
   * have to read them to find them. Something outside the fold has to break the
   * circle, and the driver is the only thing that already knows.
   *
   * That does not make the driver a second source of truth. It answers "what
   * streams do you hold", never "what happened in them". How runs relate to each
   * other is `parentRunId` in each run's own `run.started` event, read from the
   * log like everything else.
   *
   * Includes a stream that was opened and never written, which is exactly the
   * run that crashed before its first append. Recovery has to see those.
   *
   * Order is stable across calls, so a projection can checkpoint against it. It
   * is the order the streams were created in, oldest first.
   *
   * `after` asks only for the streams created after that one, and is how a
   * reader that keeps asking avoids reading the whole list each time. A
   * conversation that takes a run stream per model call grows without end, and
   * a full list every second would grow with it. The stream is a cursor and
   * need not still be live. A cursor the driver does not hold, or one that was
   * destroyed, gets the full list, because the reader cannot know what it
   * missed. A driver that ignores `after` is not correct, only slow: the reader
   * would follow everything again on every pass.
   */
  listStreams(
    scope: ConversationScope,
    options?: { readonly after?: StreamId },
  ): Promise<readonly StreamId[]>

  /**
   * The conversations in a tenant, most recently active first, optionally
   * narrowed to one principal — or, with `order: 'id'`, a page of the whole
   * tenant in id order.
   *
   * A conversation matches a principal when **any** of its streams was opened
   * by them, not only the first. A conversation handed between two people is
   * findable by both.
   *
   * This is a convenience index, not a second source of truth. The log already
   * carries `principal` on every event, so who did what is answerable by
   * folding it. What the fold cannot do is find the conversations to fold —
   * that circle is why this lives here.
   *
   * Its limit, stated so nobody is surprised by it: a participant who never
   * opened a stream is invisible to this query. Someone who only read a
   * conversation, or whose events were written under a stream another person
   * opened, will not match. When that matters, the answer is a projection over
   * the log, and this stays the fast path.
   *
   * An `id`-ordered page ends the way {@link StorageDriver.read} does: a batch
   * shorter than `limit` means there is no more, so a caller walking the tenant
   * loops until it gets one.
   */
  listConversations(query: ConversationQuery): Promise<readonly ConversationId[]>

  /**
   * Optional. A page of the conversations in a tenant, most recently active
   * first, each with its `activity`, so a caller can ask for the page after.
   * `principal` matches the way {@link StorageDriver.listConversations} does.
   *
   * No row repeats across pages for a store nobody is writing to. A
   * conversation that is written to between two pages gets a new, higher
   * `activity` and moves to the front. If it had not been listed yet, the
   * later pages do not hold it, and a fresh first page does. That suits a
   * person scrolling a history list. A program that must see every
   * conversation walks `listConversations` with `order: 'id'` instead.
   *
   * A page shorter than `limit` means there is no more. Every driver Whorl
   * ships has this method. One without it cannot serve a history list.
   */
  listRecentConversations?(query: RecentConversationsQuery): Promise<readonly RecentConversation[]>

  /**
   * Every tenant the driver holds a stream for, ordered by id.
   *
   * The entry point for a cold start. Every other query here takes a tenant as
   * an argument, so a process that did not create the data has no way in
   * without this. A projection rebuilding from scratch starts here, then walks
   * conversations, then streams.
   *
   * No limit, unlike {@link listConversations}. Skipping a tenant during a
   * rebuild does not give a smaller answer, it gives a wrong one.
   */
  listTenants(): Promise<readonly TenantId[]>

  /**
   * Where `reader` left off on `stream`, or 0 when it has never saved a
   * checkpoint.
   *
   * Zero is the same "nothing yet" sentinel `tailSeq` uses, so a new reader and
   * an empty stream both start reading at 1.
   */
  loadCheckpoint(reader: string, stream: StreamId): Promise<number>

  /**
   * Records that `reader` has folded `stream` through `seq`. Returns only once
   * that is durable.
   *
   * Projections restart, and re-folding every stream from the start each time
   * is the difference between a second and an hour. This is where a reader
   * saves its place.
   *
   * A checkpoint holds a position and nothing else. Each reader owns its own
   * output and its own durability, so the ordering rule is the reader's to
   * keep: make the fold's own output durable, then move the checkpoint. Never
   * the other way round. A checkpoint that runs ahead of the work it claims is
   * the one dangerous mistake here. Deletion destroys records once every reader
   * has passed them, so an optimistic checkpoint destroys data nobody read.
   *
   * The two writes are not atomic, so a crash can land between them and the
   * restart folds those events again. Duplicates are the reader's problem, and
   * a reader can be built for them. A hole in an audit trail is nobody's
   * problem to fix, because nothing knows it is there.
   *
   * Moving a checkpoint backwards is allowed, because rebuilding a projection
   * means folding it again from the start. Backwards is the safe direction,
   * since it only delays a deletion.
   *
   * Unfenced, like {@link read}. A reader does not own the stream. Two
   * processes sharing one reader name will overwrite each other's position,
   * which is why the name has to identify one reader.
   */
  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void>

  /**
   * Every reader's position on one stream, ordered by reader name.
   *
   * This is what gates destruction. Two-phase deletion marks a record, then
   * destroys it once every projection has folded past it. The gate asks this
   * and takes the lowest position it gets back.
   *
   * A reader that has never checkpointed this stream is absent from the list,
   * not present at 0. So the gate compares against the readers it expects and
   * counts an absent one as behind. Which readers ought to exist is the
   * framework's business. The driver reports positions and never who should
   * have one.
   */
  listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]>

  /**
   * Stores content in a conversation's blob namespace and returns the address
   * an event references it by. Returns the same address for content already
   * there, and stores one copy.
   *
   * **Write the blob first, the event second.** A crash the other way round
   * leaves an event pointing at content that does not exist, and nothing
   * records what it was supposed to be. A crash this way round leaves a blob
   * nothing references, which is invisible, costs bytes, and goes when the
   * conversation does.
   *
   * That is the whole of blob collection: no reference scan, no refcount, and
   * no grace window. It works because the namespace is the conversation, which
   * is also the unit of deletion — {@link destroyConversation} drops the
   * namespace, so nothing can outlive an erasure and nothing outside a
   * conversation can reference into it.
   *
   * Content shared across conversations is therefore stored once per
   * conversation. That is the price of the boundary, and it is the small
   * factor: the large one, a copy per run, is what addressing by hash kills.
   * Dedup across conversations would also leak existence, since a reader could
   * learn that content exists elsewhere from the behaviour alone.
   *
   * Rejects with {@link StreamDestroyedError} for a conversation that has been
   * destroyed. Its namespace is already gone, so a blob written after that
   * would be one nothing ever collects.
   */
  putBlob(scope: ConversationScope, blob: BlobRecord): Promise<string>

  /**
   * Reads a blob back, or `undefined` when this conversation's namespace does
   * not hold one at that address.
   *
   * `undefined` rather than an error, because every reason for it is the same
   * shape from here: an orphan from a crash, a uri from another conversation, a
   * destroyed conversation, or a scheme this driver does not issue. A caller
   * that needed the content decides what a miss means to it; the driver has
   * nothing to add.
   *
   * There is no limit argument, unlike {@link read}. A caller only has a uri
   * because some record handed it one, and that record carries the size beside
   * the reference — every `ContentPart` does, on both variants and never
   * optional, for exactly this. So the decision about whether something is too
   * big to fetch is made before the call, with the metadata already in hand,
   * rather than by asking for a prefix of it here.
   */
  readBlob(scope: ConversationScope, uri: string): Promise<Uint8Array | undefined>

  /**
   * Removes every stream under one conversation, and their records with them.
   *
   * This is the second phase of deletion. The first is a mark on the
   * conversation's own stream, which closes it to users and to further writes;
   * this one removes the bytes, and only the framework knows when that is
   * allowed. The gate is the lowest checkpoint across the readers a host
   * registered, which is why the driver is told to destroy rather than asked
   * whether it may.
   *
   * `verified` names every stream the caller checked and how far each one
   * reached. The driver refuses the whole call when a stream has since grown,
   * or when it holds a stream the caller did not name — both mean the gate was
   * computed against a conversation that has changed since, and the answer is
   * to run it again. Nothing is removed in that case.
   *
   * What survives is a tombstone per stream: enough for {@link open} to refuse
   * and never enough to read. Without it a writer stalled since before the
   * deletion would append, find no stream, and recreate the conversation from
   * whatever it still held in memory. Checkpoint rows for the destroyed streams
   * go too, since a position on a stream nothing can produce reads as a reader
   * that is permanently caught up.
   *
   * The conversation's blob namespace goes with the records, in the same
   * atomic step. Content half-erased is not erased, and there is no second
   * pass to finish the job — see {@link putBlob}.
   */
  destroyConversation(scope: ConversationScope, verified: readonly VerifiedTail[]): Promise<void>

  /**
   * Optional. Calls `onAppend` whenever records may have been added to
   * `stream` — by this process or any other — and resolves once `signal`
   * aborts.
   *
   * The number is a hint about how far the stream now reaches. Records always
   * come from {@link read}, so a notification that is late, wrong, repeated,
   * or lost costs a reader some latency and nothing else — readers still poll
   * as a backstop. That is what makes this safe to leave out, and safe to
   * build on whatever change feed a backing store happens to have. A driver
   * that cannot do this leaves the method out.
   */
  watch?(stream: StreamId, onAppend: (tailSeq: number) => void, signal: AbortSignal): Promise<void>

  /** Releases whatever the driver holds. Open handles are closed first. */
  close(): Promise<void>
}

/**
 * Thrown when a write arrives under a superseded epoch.
 *
 * Carries the epoch that won, so the zombie halts and diagnostics can say what
 * happened rather than reporting a generic write failure.
 *
 * @stable
 */
export class StaleEpochError extends Error {
  override readonly name = 'StaleEpochError'
  readonly streamKey: string
  readonly attemptedEpoch: number
  readonly currentEpoch: number

  constructor(streamKey: string, attemptedEpoch: number, currentEpoch: number) {
    super(
      `stream ${streamKey} moved to epoch ${currentEpoch}; a write arrived under epoch ${attemptedEpoch}`,
    )
    this.streamKey = streamKey
    this.attemptedEpoch = attemptedEpoch
    this.currentEpoch = currentEpoch
  }
}

/**
 * Thrown when {@link StorageDriver.destroyConversation} finds the conversation
 * no longer matches what the caller verified.
 *
 * Nothing was removed. The caller runs its gate again and asks a second time,
 * which is the whole recovery: a stream that grew is a stream some reader has
 * not folded yet.
 *
 * @stable
 */
export class DestroyRacedError extends Error {
  override readonly name = 'DestroyRacedError'
  readonly streamKey: string
  readonly verifiedTailSeq: number | undefined
  readonly actualTailSeq: number

  constructor(streamKey: string, verifiedTailSeq: number | undefined, actualTailSeq: number) {
    super(
      verifiedTailSeq === undefined
        ? `stream ${streamKey} appeared after the deletion gate was checked, at seq ${actualTailSeq}`
        : `stream ${streamKey} reached seq ${actualTailSeq} after the deletion gate verified it through ${verifiedTailSeq}`,
    )
    this.streamKey = streamKey
    this.verifiedTailSeq = verifiedTailSeq
    this.actualTailSeq = actualTailSeq
  }
}

/**
 * Thrown by {@link StorageDriver.open} for a stream whose conversation was
 * destroyed.
 *
 * The tombstone outlives the records so this can be said out loud. A writer
 * that had been stalled since before the deletion halts here instead of
 * appending to a stream that would then look new.
 *
 * @stable
 */
export class StreamDestroyedError extends Error {
  override readonly name = 'StreamDestroyedError'
  readonly streamKey: string

  constructor(streamKey: string) {
    super(`stream ${streamKey} belongs to a conversation that was destroyed`)
    this.streamKey = streamKey
  }
}
