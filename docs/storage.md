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

This page covers the interface and the SQLite and memory drivers. The methods that list
streams and watch them for changes are on [`storage-queries.md`](./storage-queries.md).
[`postgres.md`](./postgres.md) covers Postgres. The reader-side machinery, saved
positions and rebuilds, lives in
[`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md).

## Append is durable, and the driver holds no buffer

The framework buffers events and hands the driver batches. When `append` returns, the
records are on disk. There is no separate "now make it durable" call.

The two steps are one call. Two calls would mean two buffers: a
driver that accepts records without persisting them is holding unflushed records itself,
and the no-holes property would then depend on two buffers both being right. The
framework owns buffering, so the driver gets none.

The SQLite driver gains from this directly. "Accepted but not durable" would be an open
transaction, held open for a whole step and blocking every other writer on the file.
Under one call it is `BEGIN`, insert the batch, `COMMIT`, open for microseconds. The speed
argument for splitting fails too: N inserts cost microseconds against a millisecond of
fsync (the call that puts buffered bytes on the physical disk).

## The interface

<!-- docs-check setup
import type { ContentHash, ConversationId, RunId, TenantId } from '@rrharvey/whorl-events'
import type { ConversationQuery, ConversationScope } from '@rrharvey/whorl-log'
-->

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

The epoch is a number, never an opaque token. A token would let a driver backed by etcd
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

## Finding and watching streams

The listing methods and `watch` have their own page,
[`storage-queries.md`](./storage-queries.md).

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
fails, `read` returns nothing, and the listings do not name it. Without the surviving
row, a writer stalled since before the deletion would append, find no stream, and
recreate the conversation from whatever it still held. That `read` returns nothing is a
contract readers rely on, and the conformance kit holds every driver to it. The deletion
mark itself is a record like any other, so it goes too, which means a reader outside the
log cannot ask a destroyed conversation whether it was deleted. An empty read is the only
answer, and anything that needs proof has to bring its own.

**The checkpoint rows for a destroyed stream go with it**, because a saved position on a
stream that does not exist reads as a reader fully caught up on data nobody can
produce. By the time destruction runs, the gate has already read those rows and decided.

`destroyConversation` is required, never optional. A driver that cannot remove bytes
cannot host a conversation someone may ask to have deleted. It landed while two drivers
exist and the conformance kit can qualify both.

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
