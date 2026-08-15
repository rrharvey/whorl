# The storage driver

The framework owns the event log's logic. The host supplies storage behind a small interface.
This document is that interface, the rules a driver has to honor, and the reference driver
that ships with the framework.

## What the framework keeps

The framework owns buffering, ordering, `seq` assignment, barrier placement, flush discipline,
and epoch management. Hosts never reimplement any of it. A subtle bug there silently breaks
resume.

The host supplies only a storage driver. Two primitives move data: open a stream for append,
and read a stream forward from a given `seq`. Opening returns a fenced epoch and the current
tail together.

The rest answer questions a fold cannot. Three of them find things: the streams under a
conversation, a tenant's conversations, and the tenants themselves. Three more hold a reader's
place in a stream, so a projection can resume and a deletion can wait for it. One destroys a
conversation, because storage is the only thing that can actually remove bytes.

The smaller the surface, the less there is to get wrong. The interface is per-stream, with one
stream per run plus one per conversation, so a barrier in one stream never waits on another.

**Append is durable, so nothing flushes separately.** An earlier design split "make durable
through a point" from the append itself. Two calls means two buffers. A driver that accepts
records without making them durable is holding unflushed records itself, and the
gapless-prefix property would then depend on two buffers both being right. The framework owns
buffering, so the driver gets none of it.

The SQLite reference driver gains from this directly. "Accepted but not durable" is an open
transaction. Under two calls that transaction stays open for a whole step and blocks every
other writer on the file. Under one call it is `BEGIN`, insert the batch, `COMMIT`, open for
microseconds.

The eager-write argument for splitting them does not survive the numbers either. One call
costs N inserts plus one fsync, and N inserts is microseconds against a millisecond fsync.

**A reference driver ships with the framework**, on `node:sqlite`, built into Node 24. It is
known-correct, so most hosts never write one. It keeps the framework's zero-dependency
posture, and it gets real transactions and an atomic compare-and-set for the fencing epoch.

**A conformance kit qualifies third-party drivers.** It includes crash-injection tests that
kill the process mid-write and check the gapless-prefix property on recovery, plus a
zombie-writer scenario.

**No test can prove a driver honest about durability.** A driver that claims a flush completed
while buffering, or hardware that lies about fsync, passes every test and fails in a real
power loss. The same goes for epoch enforcement. The framework's guarantee is conditional on a
truthful driver, which is the caveat every database ships with.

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
  listStreams(scope: ConversationScope): Promise<readonly StreamId[]>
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

**The stream key carries `tenantId`**, so a driver can route a tenant to its own database or
disk without decoding records first. Adding it to the key later would break every driver
written before then.

**A record is a `seq` and opaque bytes.** The framework encodes, so exactly one encoder exists
in the system. A SQL driver could index `type` or `ts` if it received structured fields, but
nothing here queries the log that way. Projections read forward from a checkpoint and fold.

## Epochs and fencing

**The handle carries the epoch**, so `append` takes no epoch argument and no call site can
pass the wrong one.

**The epoch is a number that only goes up, and the driver enforces staleness**, not the
framework. The check is atomic with the append. In SQLite the epoch comparison and the inserts
sit in one transaction, and a mismatch rolls the whole thing back. Rejection throws a
distinguishable error carrying the current epoch, so the zombie halts and diagnostics can say
what happened.

An opaque token was rejected. It would accommodate a driver backed by etcd or S3 returning a
native lease ID, but then only that driver would know what stale means, and the conformance
kit could never test the ordering that makes fencing work.

The kit asserts `epoch === current`, not `epoch >= current`. Restore-from-backup then fails
loudly instead of silently accepting a writer from before the restore.

**The epoch never enters an event.** It is stream metadata, recorded durably alongside the
records. The envelope is frozen and events are permanent, so a storage-layer concern must not
land in one.

**Reads are unfenced**, taking no epoch and no handle. A projection reading the log does not
own the stream, and fencing exists to stop two writers. Reads are batched under a limit, and
the caller loops until a short batch comes back.

**`open()` returns the tail with the epoch.** Resume needs both, and needs them consistent.
Bumping the epoch and reading the tail in one transaction removes a race between them.

## Finding things

**The driver lists a conversation's streams.** `listStreams` returns the conversation's own
stream plus one per run that has ever opened. It is the only way to find a conversation's
runs.

The reason is a circle. Everything else here is learned by folding the log, but "which streams
exist" cannot be. A projection would have to read the streams to discover them. Something
outside the fold has to break the circle, and the driver already knows.

The split stays clean. The driver answers "what streams do you hold". The log answers "what
happened, and how do these runs relate", with children discovered by index on `parentRunId`.
The driver never becomes a second source of truth about a run, because it never decodes a
record.

`listStreams` reports a stream that was opened and never written, which is the run that
crashed before its first append. No event announces those, so nothing else could find them.

A conversation-scoped `run.started` was considered and rejected, because `run.*` is run-scoped
only and a parallel event type for the same fact is vocabulary duplication.

**The driver also finds a person's conversations.** `listConversations` takes a tenant and an
optional principal, and returns conversations most recently active first. Opening a stream may
name the principal doing it, which the driver records on the stream.

Everywhere else the driver stores bytes and knows nothing about them. Here it holds one fact
with meaning: who opened the stream.

A projection over the log is the tidier home for a fact about people. It was rejected because
conversation history is a primary read path. A fold over every conversation on every cold
start is too slow for a screen people open all day.

Three rules bound this:

A conversation matches a principal when **any** of its streams was opened by them, not only
the first. A conversation handed from one person to another is findable by both. Without this
rule, one column per stream would have quietly meant one owner per conversation.

The principal is kept from the first open of a stream and never overwritten, so resuming a
conversation does not rewrite who started it.

The log stays the truth. Every event carries `principal`, so who did what is answerable by
folding, and this index can be rebuilt or replaced without touching a stored event. Its limit:
a participant who never opened a stream is invisible here. Someone who only read a
conversation, or who acted under a stream another person opened, will not match. When that
matters the answer is a projection over the log, and this stays the fast path.

**A recency listing cannot be paged, so there is a second ordering that can.** `order: 'id'`
sorts by conversation id ascending and takes an `after` cursor; a page shorter than the limit
means the end, the convention `read` already uses. `order: 'activity'`, the default, is
unchanged and is what a person's history list reads.

The two exist because activity moves and an id does not. A walk of a whole tenant under the
recency listing can be written to while it runs: a conversation on a page already read gets
touched, jumps to the front, and pushes an unread one back onto ground the walk has covered.
That conversation is never seen. Nothing warns, because a listing that skipped a row looks
exactly like a listing of a tenant that never had it. So `after` without `order: 'id'` is a
`RangeError` rather than a page that silently drops rows.

This is the paging half of the cold-start walk. The cadence half — how often a projection
rebuilding a whole deployment should do this, and what it costs — is still unsized.

**Ordering comes from a counter, not a clock.** Each stream records a `created` tick and an
`updated` tick from a monotonic counter in the store. Runs list in the order they started, and
conversations list by most recent activity across all their streams.

A wall clock was rejected for the reason `seq` exists. Clocks skew and go backwards across a
restore, and time orders nothing in this design. A display that wants a real date reads it
from the log.

**The driver lists its tenants.** `listTenants` returns every tenant the driver holds a stream
for. It is the entry point for a cold start, because every other query takes a tenant as an
argument. A projection rebuilding from scratch starts here, then walks conversations, then
streams.

It takes no limit, unlike `listConversations`. Skipping a tenant during a rebuild does not
give a smaller answer. It gives a wrong one.

## Checkpoints

**The driver stores projection checkpoints.** A checkpoint records that one reader has folded
one stream through some `seq`. `loadCheckpoint` returns where a reader left off, and 0 when it
has never saved one. That is the same "nothing yet" sentinel `tailSeq` uses, so a new reader
and an empty stream both start reading at 1.

Two things need this. A restarted projection has to resume rather than re-fold from the
beginning, which is the difference between a second and an hour. And two-phase deletion
destroys a record only once every projection has folded past it, so the gate has to read those
positions. `listCheckpoints` returns every reader's position on one stream, and the gate takes
the lowest.

A reader absent from that list has never checkpointed the stream. It is absent rather than
present at 0, so the gate compares against the readers it expects and counts an absent one as
behind. Which readers ought to exist is the framework's business. The driver reports positions
and never who should have one.

**A checkpoint holds a position and nothing else.** The row is a reader name, a stream, and a
`seq`. There is no payload column. Each reader owns its own output and its own durability.

That gives the ordering rule. **Make the fold's own output durable, then move the checkpoint.**
Never the other way round. A checkpoint that runs ahead of the work it claims is the one
dangerous mistake here, because deletion destroys a record once every reader has passed it. An
optimistic checkpoint destroys data nobody ever read.

Nothing enforces the order. The driver cannot, because it has no idea what a reader writes or
where. It stores the number it is handed, which is why the rule is written down here.

**The two writes are not atomic, so a reader has to be idempotent.** A crash can land between
them. The output is durable, the checkpoint still names an earlier `seq`, and the restart
folds those events a second time.

That is the trade, made on purpose. Duplicates are a reader's problem, and a reader can be
built for them. A hole in an audit trail is nobody's problem to fix, because nothing knows it
is there. So every projection has to survive folding the same event twice. Adding a cost to a
running total does not. An upsert keyed by event id does.

**The reference driver can close that gap, and leaning on it costs portability.** Every stream
lives in one SQLite database, so a reader whose own output lives there too can write its rows
and its checkpoint in one transaction. Then there is no gap to survive.

It cannot call `saveCheckpoint` to do that. That method opens its own transaction, and SQLite
refuses one inside another, so the reader writes the `checkpoints` row itself through the
exposed connection. A driver backed by S3 could never offer this, so a projection that depends
on the atomicity depends on SQLite.

`packages/sqlite-stores` is that reader, for both projections. It sits above the driver and
above the projection packages, because writing the `checkpoints` row itself is the one thing
that needs to know both the record shapes and the driver's tables. It reads `PRAGMA
user_version` and refuses a driver schema it has not been checked against, so changing
`checkpoints` or `meta` here is an error there rather than a silent break.

Moving a checkpoint backwards is allowed, because rebuilding a projection means folding it
again from the start. The driver has no way to tell a rebuild from a mistake, so it stores
what it is given. Allowed is not advised, and the section below says why.

Checkpoints are unfenced, like reads. A reader does not own the stream, and a new writer epoch
does not invalidate a reader's position. Two processes sharing one reader name will overwrite
each other, so the name has to identify one reader and survive its restarts.

## Destroying a conversation

`event-log.md` has the two phases and why they exist. This section is the storage half: what
the driver is asked to do, and how the framework decides when to ask.

**The gate is the lowest position across the readers the framework expects, not across the
rows the driver happens to hold.** `listCheckpoints` reports positions and never who ought to
have one, so the register of expected readers lives above the driver. It is plain host
configuration. Storing it in the log would need a reader of its own, and a driver that held it
would be deciding policy it has no way to know.

A registered reader with no row has folded nothing, so it counts as 0 and holds everything.
That is the safe direction, and it is already how the driver reports an absent reader.

**A checkpoint is a read position, not a record position.** A reader that folds a stream and
finds nothing it cares about still moves its checkpoint to the end. The gate depends on this
completely: most run streams contain nothing in audit's scope, so a reader that only
checkpointed when it wrote something would sit at 0 on them forever, and no conversation
without a tool call could ever be destroyed. The projection this framework ships already
behaves this way. Any other reader put in the register has to as well, which is why it is
written here rather than left as one projection's habit.

**The register is a required argument, and an empty one has to be passed on purpose.** A host
running no projections may destroy immediately, which is correct for it and catastrophic for a
host that simply forgot to list its projections. The two look identical to any code that
defaults, so there is no default.

**Removing a reader is an edit to the register, and needs nothing from the driver.** A
`checkpoints` row is immortal; a reader's claim on the gate is not. Drop the name and its stale
row stops counting, which is what retiring a projection means. No `removeCheckpoint`, no
second way to express the same fact, and nothing to keep in step.

Two things about that come with it. Removing a reader takes effect at once and does not stop
the reader — it says only that destruction no longer waits for it. And a retired name must
never be reused, because its old row would let the reader that inherited the name resume from a
place it never folded.

**A reader that is still catching up is registered but excluded.** Each entry says which it
is. A rebuild under a second name starts at 0 and would otherwise drag the gate to the floor
for as long as the rebuild takes, which is the wrinkle the blue/green shape leaves behind. It
is excluded while it catches up and starts gating in the same step reads move across to it.

The cost is real and worth stating: **a projection cannot be rebuilt from the log across a
destruction.** A reader promoted after a conversation was destroyed has a hole where that
conversation was, and no re-fold will fill it. For audit that means the existing store's rows
are the only copy of what a destroyed conversation did, and a widened filter re-run recovers
only what the log still holds. This is not a flaw in the rebuild. It is destruction working,
and the reason destruction waits for readers in the first place.

**`destroyConversation` is required, not optional.** Erasure law is not optional either, and a
driver that cannot remove bytes cannot host a conversation someone may ask to delete. It lands
now, while two drivers exist and the conformance kit can qualify both, for the same reason the
checkpoint methods did.

**The host asks for destruction, naming the conversation.** It already knows which conversation
it marked, so it asks about that one, and asks again when the gate is not yet open. Nothing in
the driver sweeps, and nothing in it schedules.

The consequence used to be that **a marked conversation nobody comes back for keeps its
bytes** — frozen and closed to users, so phase 1's promise held, but invisible and still
stored, with only the host able to tell it from one legitimately waiting on a lagging reader.
`findMarkedConversations` closes that: it walks a tenant in id order and reports every mark
still standing, with how long each has waited. The framework still decides nothing about when
to look. What changed is that a host willing to look can now find what it forgot, instead of
being able to retry only the deletions it kept its own note of.

The walk needed the id ordering above. Without it a frozen conversation sinks down a recency
listing as its wait grows, so the deletions most overdue were exactly the ones a sweep could
not reach.

**It takes the tails the caller verified, and refuses if any stream has moved.** The gate reads
positions, then destruction removes records, and something can be appended in between — a run
that was already in flight when the mark landed is the ordinary case, since it holds its own
stream and only finds out when its next conversation write is refused. So the caller passes
what it checked, every stream under the conversation must appear in that list, and a stream
that has since grown, or one that appeared after the check, fails the whole call. The caller
re-runs the gate. It is the compare-and-set the epoch already uses, pointed at a different
race.

**Destruction leaves a tombstone, not a hole.** The stream row survives, holding its final
epoch and the fact that it was destroyed. Its records go. `open` on a destroyed stream fails,
`read` returns nothing, and `listStreams` and `listConversations` no longer name it. Without
the row, a writer that had been stalled since before the deletion would append, find no stream,
and recreate the conversation from whatever it still held.

That `read` returns nothing is a contract readers rely on, and the conformance kit holds every
driver to it. The mark is a record like any other, so it goes with the rest — meaning a reader
outside the log cannot ask a destroyed conversation whether it was deleted, and an empty read is
the only answer it gets. That is enough for a reader holding proof the stream once had records in
it, and it is nothing at all for one that does not, which is why anything reasoning this way has
to bring its own proof.

**The checkpoint rows for a destroyed stream go with it.** A position on a stream that no
longer exists can only mislead — it reads as a reader that is fully caught up on data nobody
can produce. This does not disturb the rule that checkpoints have no foreign key to the stream
table: that rule keeps the database from cascading the rows away underneath a gate that is
still reading them, and by this point the gate has already read them and made its decision.

**The blob namespace goes with the records, in the same step.** That is the whole of blob
collection, and the next section says why it can be.

## Blobs

Content too large to sit inside an event lives beside the log, and the event references it. A
driver holds those bytes because of one fact: content half-erased is not erased, so the erasure
has to be atomic with the records, and only the thing removing the records can do that. A blob
store beside the driver would need an ordering between two systems and a way to recover from a
crash between them — and the machinery that would provide one is exactly what this design
deletes. A driver that keeps its blobs somewhere else is free to; it is then one driver
composed of two systems, and its own job to make the erasure hold.

**`putBlob` writes, `readBlob` reads, and the address is the content hash.** Writing the same
content twice stores one copy and returns one address. The caller supplies the hash, so no
driver has to agree with the framework about how content is hashed, and the address format —
`blob:` plus the hash — is defined once in `@rharvey/whorl-log` rather than per driver, so a
conversation moved between two drivers still resolves its refs.

**Blob addresses are scoped to a conversation, which is the unit of deletion.** Three things
follow. Nothing outside a conversation can reference into it, so collection needs no reference
scan and no refcount. Dropping the namespace at destroy is the whole cascade, so there is no
sweep to schedule and no grace window to size — a grace window only ever existed to stop a scan
racing an in-flight write. And dedup cannot tell a reader that content exists somewhere it
cannot see, which a shared address space would, encrypted or not.

The cost is one copy per conversation of anything shared across them. That is the small factor;
the large one, a copy per run, is what addressing by hash kills.

**Write the blob first, the event second.** A crash the other way round leaves an event
pointing at content that does not exist, and nothing recording what it was supposed to be. A
crash this way round leaves a blob nothing references: invisible, costing bytes, and collected
when the conversation is.

**`putBlob` refuses a destroyed conversation.** Its namespace is already gone and nothing
collects it twice, so a blob accepted after that would outlive the erasure that was meant to
take it. A read of a missing blob answers `undefined` instead — an orphan, another
conversation's address, a destroyed conversation, and a uri this driver never issued are all
the same thing from the driver's side, and what a miss means is the caller's to decide.

**Partial redaction is what brings the question back.** Destroying one message's content while
the conversation lives needs an answer to "does anything else here still reference this blob",
because dedup inside a conversation means two nodes can share one. `event-log.md` settles the
shape that will take when it lands: a per-conversation reference index folded from the
conversation's own streams, not reference events.

## Reading the log is at-least-once

None of this is novel, and using the settled names saves explaining. A checkpoint is a
consumer offset, the same object Kafka, Kinesis, and logical replication all keep. The recipe
that makes one usable is at-least-once delivery plus an idempotent consumer, which the
taxonomy already commits to from the other end. Writing output and checkpoint in one
transaction is a transactional sink.

**Do not reach for the conflict-resolution half of that toolbox.** CRDTs, vector clocks,
last-write-wins, and read repair all exist for concurrent conflicting writers. Every stream
here has one fenced writer and a total order, so none of them apply. "Eventually consistent"
invites that machinery, and the plainer description is stronger: a totally ordered log per
stream, with asynchronous views derived from it.

## Watching a stream

**`watch` is optional, and a notification is a hint, never data.** A driver that can hear
about appends — from this process or any other — calls `onAppend` with how far the stream now
reaches. Records still come only from `read`. A hint that is late, wrong, repeated, or lost
costs a reader some latency and nothing else, because live readers keep a slow poll as a
backstop. That is what makes the method safe to leave out, safe to build on whatever change
feed a backing store happens to have, and safe to implement sloppily. Its consumer is the
shared stream tail (`StreamHub` in `packages/log`), which folds these hints into the same
wake path that in-process writer pokes use; [`scaling.md`](./scaling.md) has the full
picture.

**This does not reopen the rejected opaque epoch token.** That rejection was about moving a
core concept — what a stale writer means — inside one driver, where the conformance kit could
never test the ordering that makes fencing work. `watch` is the opposite shape: a degradable
optimization over a mechanism the framework fully owns and fully tests. Correctness never
depends on it; a driver without it is just slower to deliver.

**The conformance kit proves delivery, not the absence of misses.** Its watch tests assert
that a hint arrives after an append, that hints reach the tail, that streams stay isolated
from each other, that watching a stream that does not exist yet works, and that nothing fires
after abort. No test can prove a driver never drops a notification — and none needs to,
because a dropped one costs latency only.

**The reference SQLite driver leaves `watch` out on purpose.** `node:sqlite`'s change hooks
only fire for writes made on the same connection, so a SQLite `watch` would repeat what the
in-process writer poke already said and reveal nothing about another process. The in-memory
driver (`@rharvey/whorl-memory`) implements it, which keeps the conformance block honest: one
contract, two drivers, and both the skip and the pass visible in the same test run.

## The reference driver uses one database

`data/whorl.db` holds every stream, keyed by `(stream_key, seq)`. WAL mode, with
`synchronous=FULL` so a commit is a real fsync. The path is a constructor option, so tests
open `:memory:`.

The alternative was one database file per conversation. Cross-conversation reads decided it.
Metrics and mode-0 scorers both read across conversations, and under file-per-conversation
each needs an `ATTACH` fan-out or a separate aggregate store. One database makes them plain
SQL.

**This does not reverse the per-run streams.** Sequence spaces, epochs, and barrier placement
all stay per-run. Only the physical fsync is shared.

SQLite allows one writer at a time per file, so sharing that fsync is a real cost. It is a
small one. Ten concurrent sub-agents committing at once costs roughly ten milliseconds, inside
steps that already waited seconds for a model.

`node:sqlite` is also synchronous, exposing `DatabaseSync` and no async equivalent. A single
JS thread blocks on an fsync whichever file it targets, so splitting files never bought the
independence it appeared to.

Two costs are accepted rather than solved. One corrupt file loses every conversation. And
deleting a conversation becomes a `DELETE` sweep under the checkpoint gates rather than an
`unlink`. Both are scoped to a reference driver aimed at single-user development and test. A
host that needs a different blast radius writes a different driver, which is what the
interface is for.

## The three reader questions, and how each closed

Reading the log is at-least-once, and three questions came with that shape. None of them is open
any more; the arguments are kept because the answers only make sense next to them.

**A deletion gate is no livelier than its slowest reader.** Taking the lowest checkpoint
across readers is a low watermark, the same construct as a GC frontier, and its known failure
is that one stalled reader pins it. A projection that crashes for good, or is decommissioned
without being removed, holds the floor wherever it stopped. Every deletion behind that point
then waits forever and silently, because the system is doing exactly what it was told.

The mitigations are operational rather than structural, and all three are cheap. Publish lag
as a metric, which is `tailSeq` minus the checkpoint and needs nothing new. Provide a way to
remove a reader, because a `checkpoints` row is currently immortal. Decide what happens when a
reader falls further behind than some deadline.

All three are answered. `readerLag` in `packages/log` reads a reader's position and how far it is
from the end, taking the driver rather than the reader, because a reader that stopped for good is
the case worth measuring, and `watchReaderLag` in `packages/diagnostics` publishes it on an
interval. Removing a reader is an edit to the register of expected readers, which the section on
destroying a conversation argues — the immortal row stops mattering once the gate reads a register
rather than the rows.

The deadline is the third, and it is `overdueAfterMs` on `destroyMarkedConversation`. Four calls
make it up.

**It is measured from the mark, not from the reader.** How far behind a reader is says nothing
about how long it has been that way. A conversation with three events and a reader stuck at zero
is three records behind and stuck forever; a busy stream can be thousands behind and perfectly
healthy. What the deadline is really about is how long an erasure may take, and that clock starts
when the conversation was marked. The mark already carries the moment on its envelope, so this
needed no new permanent field and no change to any driver — the day-one rule paying off again.

**It belongs to the deletion, not to the reader.** How long an erasure may take is a policy the
host is held to, and the same set of readers can be under different policies for different
tenants. Whether a projection is healthy is the other question, and `readerLag` already answers
it per reader.

**Passing the deadline renames the outcome and does nothing else.** `readers-overdue` instead of
`readers-behind`, carrying when the mark landed, how long it has waited, and the same list of
readers holding it. Nothing is destroyed, and no reader is skipped. Destroying a conversation a
gating reader never folded leaves a hole in that reader the log can no longer fill, because the
records it would be rebuilt from are the ones being destroyed. Whether that trade is acceptable
depends on what the reader is for and what the host is obliged to do, and the framework knows
neither — the same reason it ships a price sheet interface and none of the numbers, and the same
reason the register is host configuration.

**The action was already built.** Letting a deletion through past a dead reader is removal, which
is an edit to the register, which is why the overdue outcome names the readers to remove. Adding a
force flag beside it would give one decision two owners.

Unset means never overdue, which is the opposite of the register's rule that an empty list has to
be passed on purpose. The two differ by what silence costs: an unset deadline reports what it
always did, while an unset register would destroy a conversation nothing had read.

Two limits fall out of that, and both are worth knowing before an incident rather than during
one. Overdue is returned, never reported: a host raises its own alarm on it, because
`destroyMarkedConversation` is something a host calls rather than something that runs, and it has
no schedule or lifetime to hang a sink on. And it only reaches a host that comes back to ask —
which, when this was written, meant only the deletions a host had kept its own note of.
`findMarkedConversations` is the answer to the second half: a host willing to walk a tenant
reaches every mark still standing, whether or not it remembered starting that one.

So the one thing that does run on a schedule, `watchReaderLag`, is not the thing that will tell
anybody an erasure is late. It reports a reader that has stopped, identically whether or not a
deletion is waiting behind it. The two numbers answer different questions and neither stands in
for the other: lag says a reader needs attention, overdue says an obligation has a date on it.

**Read-your-writes.** A user sends a message, the write returns, and the next read has to show
it. Every part exists already, because the writer knows the `seq` it wrote and a reader's
position is queryable. What was missing is the join: "wait until this projection has folded
through `seq` N".

The design already leans on this without saying so. The eager echo a client renders before
durability is a read-your-writes workaround. Making the guarantee explicit lets it be a
contract instead.

That join is `waitFor(stream, seq)`, and it sits on `Projection` in `packages/log` rather than
on any one projection, so every reader built on the shared machinery has it — audit, metrics,
the client stream, diagnostics, and scores. It throws when the projection stopped before
reaching the position asked for, which is the one thing a caller uses it to find out.

**How to rebuild a projection.** A client that has seen an event must never stop seeing it,
which is why rewinding a checkpoint in place is the wrong way to rebuild. A projection rewound
to 0 serves less and less data for the length of the rebuild, so a user watching a
conversation sees it empty and slowly refill. The watermark drops with it, stalling every
pending deletion.

The established shape is a blue/green rebuild. Build the new version under a second reader
name, let it catch up, then move reads across in one step. Never rewind something being read
from. One wrinkle came with it: the shadow reader starts at 0 and pins the watermark the same
way, so the deletion gate needs to know which readers are still catching up and exclude them.

That wrinkle is now answered. The register says which readers are catching up, and the gate
skips them until they are promoted. The limit that falls out of it is above: a reader promoted
after a destruction has a hole where the destroyed conversation was, so the log is not a
source a projection can always be rebuilt from. It is a source for everything that has not
been deleted, which is the most any store can offer once deletion is real.
