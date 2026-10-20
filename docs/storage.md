# Storage

The framework owns the event log's logic, and the host supplies storage behind a small
interface called the storage driver. The framework keeps buffering, ordering, `seq`
assignment, flush discipline, and the epoch rule that stops two writers sharing a stream.
A host never reimplements any of that, because a subtle bug there silently breaks crash
recovery. The driver's whole job: open a stream for appending, read a stream forward,
answer "what streams and conversations do you hold," store a reader's saved position,
hold blobs, and destroy a conversation when asked.

Four packages back the interface. `whorl-sqlite` is the reference driver, built on
`node:sqlite`, which ships inside Node 24 and so adds no dependency. Most hosts never
write their own. `whorl-postgres` lets many processes share one log in a host's own
Postgres. `whorl-memory` holds everything in memory, which proves the contract is
portable and gives tests a fast backend. `whorl-conformance` is the test kit that
qualifies every driver, including a crash suite that kills a process mid-write.

One honest limit: no test can prove a driver truthful about durability. A driver that
claims a flush completed while still buffering, or hardware that lies about reaching the
disk, passes every test and fails in a real power loss. The framework's guarantee is
conditional on a truthful driver, which is the caveat every database ships with.

This page covers the interface and the SQLite and memory drivers.
[`postgres.md`](./postgres.md) covers Postgres. The reader-side machinery, saved
positions and rebuilds, lives in
[`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md).

## Append is durable, and the driver holds no buffer

The framework buffers events and hands the driver batches. When `append` returns, the
records are on disk. There is no separate "now make it durable" call.

An earlier design split the two. We rejected it because two calls means two buffers: a
driver that accepts records without persisting them is holding unflushed records itself,
and the no-holes property would then depend on two buffers both being right. The
framework owns buffering, so the driver gets none.

The SQLite driver gains from this directly. "Accepted but not durable" would be an open
transaction, held open for a whole step and blocking every other writer on the file.
Under one call it is `BEGIN`, insert the batch, `COMMIT`, open for microseconds. The speed
argument for splitting fails too: N inserts cost microseconds against a millisecond of
fsync (the call that puts buffered bytes on the physical disk).

## The interface

```ts
export type StreamId =
  | { scope: 'conversation'; tenantId: TenantId; conversationId: ConversationId }
  | { scope: 'run'; tenantId: TenantId; conversationId: ConversationId; runId: RunId }

export interface LogRecord {
  seq: number
  bytes: Uint8Array
}

export interface AppendHandle {
  epoch: number
  append(records: readonly LogRecord[]): Promise<void> // returns when durable
  close(): Promise<void>
}

export interface Checkpoint {
  reader: string
  stream: StreamId
  seq: number
}

export interface VerifiedTail {
  stream: StreamId
  tailSeq: number
}

export interface BlobRecord {
  hash: ContentHash
  bytes: Uint8Array
}

export interface StorageDriver {
  open(stream: StreamId): Promise<{ handle: AppendHandle; tailSeq: number }>
  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]>
  listStreams(
    scope: ConversationScope,
    options?: { after?: StreamId },
  ): Promise<readonly StreamId[]>
  listConversations(query: ConversationQuery): Promise<readonly ConversationId[]>
  listTenants(): Promise<readonly TenantId[]>
  loadCheckpoint(reader: string, stream: StreamId): Promise<number>
  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void>
  listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]>
  putBlob(scope: ConversationScope, blob: BlobRecord): Promise<string>
  readBlob(scope: ConversationScope, uri: string): Promise<Uint8Array | undefined>
  destroyConversation(scope: ConversationScope, verified: readonly VerifiedTail[]): Promise<void>
  watch?(stream: StreamId, onAppend: (tailSeq: number) => void, signal: AbortSignal): Promise<void>
  close(): Promise<void>
}
```

The surface is small on purpose: the smaller it is, the less a driver author can get
wrong. It is also per-stream, one stream per run plus one per conversation, so a
synchronous write in one stream never waits on another.

**The stream key carries `tenantId`**, so a driver can route a tenant to its own database
or disk without decoding a single record. Adding the field later would break every driver
written before then.

**A record is a `seq` and bytes the driver never decodes.** The framework encodes, so
exactly one encoder exists in the system. A SQL driver could index `type` or `ts` if it
received structured fields, but nothing here queries the log that way: projections read
forward from a saved position and build their state as they go.

## Epochs

[`surviving-a-crash.md`](./surviving-a-crash.md) explains why streams have epochs: a
stalled old writer must not be able to append after a new writer takes over. This section
is the driver's half of that rule.

**The handle carries the epoch**, so `append` takes no epoch argument and no call site
can pass the wrong one. **The driver enforces staleness, never the framework**, and the
check is atomic with the append: in SQLite and Postgres, the epoch comparison and the
inserts sit in one transaction, and a mismatch rolls the whole thing back. A rejected
write throws a distinguishable error carrying the current epoch, so the old writer halts
and diagnostics can say what happened.

We rejected making the epoch an opaque token. A token would let a driver backed by etcd
or S3 return its own native lease id, but then only that driver would know what "stale"
means, and the conformance kit could never test the ordering that makes the rule work.

The kit asserts `epoch === current`, never `epoch >= current`. That makes
restore-from-backup fail loudly: a writer from before the restore holds an epoch the
restored stream has never issued, instead of a smaller one that a `>=` check might
accept.

**The epoch never enters an event.** It is stream metadata, recorded durably beside the
records. The envelope is frozen and events are permanent, so a storage-layer concern must
not land in one.

**Reads take no epoch and no handle.** A projection reading the log does not own the
stream, and the epoch exists to stop two writers, never to stop a reader. Reads are
batched under a limit, and the caller loops until a short batch comes back.

**`open()` returns the tail together with the epoch**, because resume needs both and
needs them consistent. Bumping the epoch and reading the tail in one transaction removes
the race between them.

## Finding things

**`listStreams` returns a conversation's streams**: the conversation's own stream plus
one per run that has ever opened. It is the only way to find a conversation's runs, and
the reason is a circle. Everything else in the system is learned by reading the log, but
"which streams exist" cannot be, because a reader would have to read the streams to
discover them. Something outside the log has to break the circle, and the driver already
knows.

The split stays clean. The driver answers "what streams do you hold." The log answers
"what happened, and how do these runs relate," with sub-runs found by `parentRunId`. The
driver never becomes a second source of truth, because it never decodes a record. One
thing only `listStreams` can report: a stream that was opened and never written, which is
the run that crashed before its first append. No event announces those. (A
conversation-scoped `run.started` was considered for that job and rejected, because
`run.*` is run-scoped only, and a parallel event type for the same fact is vocabulary
duplication.)

**`listStreams` lists streams oldest first, and `after` asks only for the newer ones.** A
reader that keeps asking for new runs would otherwise read a list that grows with every
run the conversation ever had, and a conversation that takes a run stream per model call
never stops growing. The cursor is a stream, and the driver returns the streams created
after it. A cursor the driver does not hold live, because it never existed or was
destroyed, gets the whole list, since the reader cannot know what it missed. A driver
that ignored `after` would still return correct streams, and would make every reader
start everything again on every pass. Each driver indexes a conversation's streams by creation, so the cursor is a range
walk and not a read of every stream. The conformance kit checks the order and the cursor
for each driver.

Two streams opened at the same moment can commit in the other order, so a stream can
appear after a newer one has. A reader that moves its cursor to the newest stream it saw
would miss that one for good. So a projection keeps its cursor sixteen streams behind
the newest, lists those again each pass, and skips the ones it already started.

**`listConversations` finds a person's conversations.** It takes a tenant and an optional
principal (the stand-in id for a user, from
[`events-reference.md`](./events-reference.md)), and returns conversations most recently
active first. Opening a stream may name the principal doing it, and the driver records
that on the stream. Everywhere else the driver stores bytes and knows nothing about them.
Here it holds one fact with meaning. We put it in the driver because conversation history
is a primary read path, and the tidier home, a projection over the log, would mean
replaying every conversation on every cold start to draw a screen people open all day.

Three rules bound it. A conversation matches a principal when any of its streams was
opened by them, so a conversation handed from one person to another is findable by both.
The principal is kept from the first open of a stream and never overwritten, so resuming
a conversation does not rewrite who started it. And the log stays the truth: every event
carries `principal`, so this index can be rebuilt or replaced without touching a stored
event. Its limit follows from its source: someone who only read a conversation, or who
acted under a stream another person opened, will not match here. When that matters, the
answer is a projection over the log, and this stays the fast path.

**Two orderings exist because activity moves and an id does not.** `order: 'activity'`,
the default, is what a person's history list reads, and it cannot be paged safely. While
a walk is running, a conversation on a page already read can get touched, jump to the
front, and push an unread one back onto ground the walk has covered. That conversation is
never seen, and nothing warns, because a listing that skipped a row looks exactly like a
listing of a tenant that never had it. So `order: 'id'` sorts by conversation id and
takes an `after` cursor (a bookmark naming where the last page ended), and passing
`after` without `order: 'id'` is a `RangeError` instead of a page that silently drops
rows.

**Ordering comes from a counter, never a clock.** Each stream records a `created` tick
and an `updated` tick from a counter in the store that only goes up. We rejected the wall
clock for the reason `seq` exists: clocks skew and go backwards across a restore, and
time orders nothing in this design. A display that wants a real date reads it from the
log.

**`listTenants` returns every tenant the driver holds a stream for.** It is the entry
point for a cold start, because every other query takes a tenant as an argument. It takes
no limit, unlike `listConversations`, because skipping a tenant during a rebuild does not
give a smaller answer. It gives a wrong one.

## Blobs

Content too large to sit inside an event lives beside the log, and the event references
it ([`content-parts.md`](./content-parts.md) covers the shape). The driver holds those
bytes because of one fact: content half-erased is not erased, so removing a
conversation's blobs has to be atomic with removing its records, and only the thing
removing the records can promise that. A driver that keeps its blobs somewhere else is
free to. It is then one driver composed of two systems, and making the erasure hold is
its own job.

**`putBlob` writes, `readBlob` reads, and the address is the content hash.** Writing the
same content twice stores one copy and returns one address. The caller supplies the hash,
so no driver has to agree with the framework about how content gets hashed. The address
format, `blob:` plus the hash, is defined once in `@rrharvey/whorl-log` and never per
driver, so a conversation moved between two drivers still resolves its references.

**Blob addresses are scoped to a conversation, which is the unit of deletion.** Three
things follow. Nothing outside a conversation can reference into it, so cleanup needs no
reference scan and no reference counting. Removing all of a conversation's blobs at
destroy time is the whole cleanup, so there is no sweep to schedule. And storing one copy
of duplicate content cannot tell a reader that the content exists somewhere it cannot
see, which a shared address space would.

**`putBlob` refuses a destroyed conversation**, because its blobs are already gone and
nothing will clean up twice, so a blob accepted late would outlive the erasure meant to
take it. A read of a missing blob answers `undefined`: an orphan, another conversation's
address, a destroyed conversation, and an address this driver never issued all look the
same from the driver's side, and what a miss means is the caller's to decide.

One open edge: destroying a single message's content while the conversation lives would
need "does anything else here still reference this blob," because two nodes inside one
conversation can share a blob. That feature is future work, and the settled shape for it
is a per-conversation reference index built from the conversation's own streams.

## Destroying a conversation

[`deleting-a-conversation.md`](./deleting-a-conversation.md) has the lifecycle, and
[`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md) has the gate that decides
when destruction may run. The driver's part is one call with three properties.

**`destroyConversation` takes the tails the caller verified, and refuses if any stream
has moved.** The gate reads reader positions, then destruction removes records, and
something can be appended in between. A run already in flight when the deletion mark
landed is the ordinary case, since it holds its own stream and only notices when its next
conversation write is refused. So the caller passes what it checked, every stream under
the conversation must appear in that list, and a stream that has grown since, or appeared
after the check, fails the whole call. The caller re-runs the gate. It is the same
check-then-apply-atomically move the epoch uses, pointed at a different race.

**Destruction leaves a marker row, never a hole.** The stream row survives, holding its
final epoch and the fact of destruction. Its records go. `open` on a destroyed stream
fails, `read` returns nothing, and the listings no longer name it. Without the surviving
row, a writer stalled since before the deletion would append, find no stream, and
recreate the conversation from whatever it still held. That `read` returns nothing is a
contract readers rely on, and the conformance kit holds every driver to it. The deletion
mark itself is a record like any other, so it goes too, which means a reader outside the
log cannot ask a destroyed conversation whether it was deleted. An empty read is the only
answer, and anything that needs proof has to bring its own.

**The checkpoint rows for a destroyed stream go with it**, because a saved position on a
stream that no longer exists reads as a reader fully caught up on data nobody can
produce. By the time destruction runs, the gate has already read those rows and decided.

`destroyConversation` is required, never optional. A driver that cannot remove bytes
cannot host a conversation someone may ask to have deleted. It landed while two drivers
exist and the conformance kit can qualify both.

## Watching a stream

`watch` is the one optional method, and a notification from it is a hint, never data. A
driver that can hear about appends, from this process or another, calls `onAppend` with
how far the stream now reaches. Records still come only from `read`. A hint that is late,
wrong, repeated, or lost costs a reader some waiting and nothing else, because live
readers keep a slow poll as a backstop. That is what makes the method safe to leave out,
safe to build on whatever change feed a backing store happens to have, and safe to
implement sloppily. Its consumer is the shared stream tail, `StreamHub` in
`packages/log`, which folds these hints into the same wake path the in-process writer
already pokes. [`scaling.md`](./scaling.md) has the full picture.

This does not reopen the rejected opaque epoch token. That rejection was about moving a
core concept, what a stale writer means, inside one driver where the kit could not test
it. `watch` is the opposite shape: a skippable speed-up over a mechanism the framework
fully owns and fully tests. Correctness never depends on it. A driver without it is just
slower to deliver.

The conformance kit proves delivery, never the absence of misses. Its watch tests assert
a hint arrives after an append, hints reach the tail, streams stay isolated, watching a
stream that does not exist yet works, and nothing fires after abort. No test can prove a
driver never drops a notification, and none needs to, because a dropped one costs waiting
only.

The reference SQLite driver leaves `watch` out on purpose: `node:sqlite`'s change hooks
only fire for writes on the same connection, so a SQLite `watch` would repeat what the
in-process poke already said and reveal nothing about another process. The in-memory and
Postgres drivers implement it, so the conformance run shows both the skip and the pass.
The Postgres driver builds it on `LISTEN/NOTIFY`, and its hints cross processes.

## The reference driver uses one database

`data/whorl.db` holds every stream, keyed by `(stream_key, seq)`, in WAL mode (SQLite's
mode where commits append to a side file instead of rewriting pages) with
`synchronous=FULL`, so a commit is a real fsync. The path is a constructor option, so
tests open `:memory:`.

The alternative was one database file per conversation, and cross-conversation reads
decided against it. Metrics and eval scoring both read across conversations, and under
file-per-conversation each would need to attach every file or keep a separate aggregate
store. One database makes them plain SQL.

This does not reverse the per-run streams. Sequence spaces, epochs, and flush discipline
all stay per run. Only the physical fsync is shared. SQLite allows one writer at a time
per file, so sharing that fsync is a real cost, and a small one: ten concurrent
sub-agents committing at once costs roughly ten milliseconds, inside steps that already
waited seconds for a model. `node:sqlite` is also synchronous, so a single JS thread
blocks on an fsync whichever file it targets, and splitting files never bought the
independence it appeared to.

Two costs are accepted, not solved. One corrupt file loses every conversation. And
deleting a conversation is a `DELETE` sweep instead of removing a file. Both are scoped
to a reference driver aimed at single-user development and test. A host that needs a
different blast radius writes a different driver, which is what the interface is for.

## Open issues

- Cost of a cold-start walk ([#54](https://github.com/rrharvey/whorl/issues/54))
