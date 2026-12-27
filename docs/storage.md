# Storage

<!-- covers: packages/whorl/src/log/driver.ts packages/whorl/src/log/migration.ts packages/whorl/src/sqlite/** packages/whorl/src/memory/** -->

Whorl keeps every [event](./glossary.md#event) in a [log](./glossary.md#log), and the log lives in storage the [host](./glossary.md#host) picks. The host
picks it by choosing a storage driver: an object that implements Whorl's
`StorageDriver` interface. Whorl does everything else itself. It buffers events, numbers
them in order, decides when to write them to disk, and makes sure only one [writer](./glossary.md#writer) adds to
a [stream](./glossary.md#stream) at a time. A host never rebuilds any of that, because a small mistake there
breaks crash recovery without any visible sign.

The driver has a short list of jobs. It opens a stream for writing, reads a stream
forward, lists the streams and conversations it holds, saves each reader's position,
stores large content, and destroys a [conversation](./glossary.md#conversation) when asked.

Four entries and packages implement or test the interface:

- `@rharvey/whorl/sqlite` is the reference driver. It uses `node:sqlite`, which ships inside Node
  24, so it adds no dependency. Most hosts never write their own driver.
- `@rharvey/whorl-postgres` lets several processes share one log in the host's own Postgres.
- `@rharvey/whorl/memory` keeps everything in memory, for fast tests.
- `@rharvey/whorl-testing` is the test kit every driver must pass. It includes crash tests
  that kill a process in the middle of a write.

No test can prove that a driver tells the truth about durability. A driver that reports
a write as finished while the bytes still sit in a buffer passes every test, and loses
data in a power cut. Whorl's crash guarantees hold only for a truthful driver, which is
true of every database.

This page covers the interface and the SQLite and memory drivers.
[`storage-queries.md`](./storage-queries.md) covers listing and watching streams,
[`postgres.md`](./postgres.md) covers Postgres, and
[`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md) covers saved reader
positions.

## The interface

The full interface, with a comment on every method, is
[`StorageDriver`](./reference/api/@rharvey/whorl/log.md#storagedriver) in the API
reference. The rules below are the ones a driver author must get right.

### A write is durable when `append` returns

Whorl buffers events and hands the driver a batch. When `append` returns, the batch is on
disk. The driver keeps no buffer of its own, and there is no separate "[flush](./glossary.md#flush)" call.
Whorl keeps all buffering in one place, so the guarantee that a crash never leaves a gap
depends on one buffer. [Record 0023](./decisions/0023-append-is-durable-in-one-call.md)
has the reasoning.

### The driver stores bytes and never decodes them

A record is a `seq` and a byte array. Whorl encodes every event itself, so there is one
encoder in the system. Nothing queries the log by event type or time. Readers read
forward from a saved position and build what they need as they go.

### The stream key carries the tenant

Every `StreamId` names its [tenant](./glossary.md#tenant), its conversation and, for a [run](./glossary.md#run) stream, its run. A
driver can send each tenant to its own database or disk without reading a record.

## Only one writer per stream

Opening a stream gives the caller a handle and the stream's current tail, the highest
`seq` already stored. The driver bumps the stream's [epoch](./glossary.md#epoch) and reads the tail in one operation,
so a resumed writer always starts from a consistent pair.

The handle carries the epoch, so `append` takes no epoch argument and no caller can pass
the wrong one. The driver checks the epoch in the same transaction as the insert. If
another writer has opened the stream since, the driver rolls the write back and throws
`StaleEpochError`, which carries the current epoch. The new writer takes over and the old
writer's next write is rejected. [Record 0002](./decisions/0002-one-writer-per-stream.md)
explains why the driver enforces this.

A few rules follow from that design:

- The epoch is a plain number, and the driver accepts a write only when the handle's
  epoch equals the current one. A stream restored from a backup then rejects every old
  writer. [Record 0024](./decisions/0024-the-epoch-is-a-number-checked-for-equality.md)
  covers the options that lost.
- The epoch never goes into an event. It is stored beside the stream's records, because
  events are permanent and the epoch is a storage detail.
- Reads take no epoch and no handle. A reader does not own the stream, so the epoch has
  nothing to protect. `read` returns at most `limit` records, and the caller loops until
  it gets a short batch.

## Blobs

Content too large for an event goes to `putBlob`, and the event holds the address it
returns. [`content-parts.md`](./content-parts.md) shows how an event refers to a [blob](./glossary.md#blob).
The driver stores blobs because erasing a conversation must remove its records and its
blobs together, and only the code that removes the records can promise that.

- **The address is the content hash.** Storing the same content twice keeps one copy and
  returns one address. The caller supplies the hash. The address format is `blob:` plus
  the hash, defined once in `@rharvey/whorl/log`, so a conversation moved to another
  driver still resolves.
- **Each blob belongs to one conversation.** Nothing outside a conversation can refer to
  its blobs, so destroying a conversation removes them all and no cleanup job is needed.
  [Record 0007](./decisions/0007-blobs-live-and-die-with-their-conversation.md) has the
  reasoning.
- **`putBlob` refuses a destroyed conversation.** Its blobs are already gone, and a late
  blob would outlive the erasure.
- **`readBlob` answers `undefined` for anything it cannot find.** A missing blob, an
  address from another conversation, and an address this driver never issued all look
  the same. The caller decides what a miss means.

## Destroying a conversation

[`deleting-a-conversation.md`](./deleting-a-conversation.md) explains the whole deletion
process. [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md) explains the
check that decides when destruction may run. The driver's part is one required call,
`destroyConversation`, with three rules.

- **It takes the tails the caller checked, and refuses if any stream moved.** The caller
  first confirms that every reader has finished each stream. A run that was already
  writing can add an event after that check. So the caller passes the tail it checked
  for every stream, and the driver throws `DestroyRacedError` if any stream grew or a
  new one appeared. The caller then checks again.
- **It leaves a marker, never a hole.** The driver removes the records and keeps a row
  that says the stream was destroyed, with its last epoch. `open` on that stream throws
  `StreamDestroyedError`, `read` returns nothing, and the listings leave it out. Without
  the marker, a stalled writer could append and bring the conversation back.
- **It removes the saved reader positions too.** A saved position on a stream with no
  records would read as a reader that is fully caught up.

The deletion mark is an event in the conversation stream, so it is destroyed with
everything else. After destruction, an empty read is the only answer a driver gives
about that conversation.

## The SQLite driver

`SqliteDriver` stores every stream in one file, `data/whorl.db` by default. Tests pass
`:memory:` as the file path. The driver keys records by stream and `seq`. It turns on SQLite's
write-ahead log and `synchronous=FULL`, so each commit waits for the disk.

One file holds every conversation because metrics and evals read across conversations,
and one file makes those reads plain SQL. Each run still has its own stream, its own
`seq` numbers and its own epoch. Only the disk sync is shared. Ten sub-agents committing
at once wait about ten milliseconds in total, inside steps that already waited seconds
for a model. [Record 0025](./decisions/0025-the-sqlite-driver-keeps-one-file.md) covers
the file-per-conversation option.

The SQLite driver is meant for development, tests and a single user. Two limits follow
from the single file:

- A corrupt file loses every conversation.
- Deleting a conversation runs a `DELETE` over its rows. No file is removed.

A host that needs a different layout writes another driver, or uses Postgres.

### When a release changes the tables

The driver keeps its schema version in `PRAGMA user_version`, and the SQLite stores keep
theirs in a `projection_meta` table. Opening a file written by an older release runs the
migrations it needs, one per version, inside one write transaction, so a crash partway
leaves the file as it was. A file written by a newer release is refused, because an older
build cannot know what changed. The log is the only copy of a conversation, so an old file
is always upgraded in place, never rebuilt.

## The memory driver

`MemoryDriver` in `@rharvey/whorl/memory` keeps streams, positions and blobs in maps. It passes
the same conformance kit as the SQLite driver, except the crash tests, which need a real
disk. Use it in tests that need a fast log and nothing on disk.
