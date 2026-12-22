# @rharvey/whorl-postgres

A storage driver on Postgres, for a host that already runs one.

It keeps the SQLite driver's schema and rules, and it is qualified by
`@rharvey/whorl-testing`, the same kit every driver passes. It adds what
one SQLite file cannot give: many processes on many machines writing the same
log, and `watch`, which tells a reader in one process about an append made in
another.

## Classes

### PostgresDriver

**`Stable`**

A storage driver that keeps the log in Postgres, so several processes can share it.

#### Implements

- [`StorageDriver`](whorl/log.md#storagedriver)

#### Properties

##### pool

```ts
readonly pool: Pool;
```

The pool every query goes through.

Exposed so a reader can query across conversations in plain SQL, and so
stores can keep their own tables in the same database. Writing to the
driver's tables through it skips the epoch check, so don't.

##### schema

```ts
readonly schema: string;
```

The Postgres schema holding the tables, unquoted.

#### Methods

##### close()

```ts
close(): Promise<void>;
```

Releases whatever the driver holds. Open handles are closed first.

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`close`](whorl/log.md#close-3)

##### destroyConversation()

```ts
destroyConversation(scope, verified): Promise<void>;
```

Removes every stream under one conversation, and their records with them.

This is the second phase of deletion. The first is a mark on the
conversation's own stream, which closes it to users and to further writes;
this one removes the bytes, and only the framework knows when that is
allowed. The gate is the lowest checkpoint across the readers a host
registered, which is why the driver is told to destroy rather than asked
whether it may.

`verified` names every stream the caller checked and how far each one
reached. The driver refuses the whole call when a stream has since grown,
or when it holds a stream the caller did not name — both mean the gate was
computed against a conversation that has changed since, and the answer is
to run it again. Nothing is removed in that case.

What survives is a tombstone per stream: enough for [open](whorl/log.md#open) to refuse
and never enough to read. Without it a writer stalled since before the
deletion would append, find no stream, and recreate the conversation from
whatever it still held in memory. Checkpoint rows for the destroyed streams
go too, since a position on a stream nothing can produce reads as a reader
that is permanently caught up.

The conversation's blob namespace goes with the records, in the same
atomic step. Content half-erased is not erased, and there is no second
pass to finish the job — see [putBlob](whorl/log.md#putblob).

###### Parameters

###### scope

[`ConversationScope`](whorl/log.md#conversationscope)

###### verified

readonly [`VerifiedTail`](whorl/log.md#verifiedtail)[]

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`destroyConversation`](whorl/log.md#destroyconversation)

##### listCheckpoints()

```ts
listCheckpoints(stream): Promise<readonly Checkpoint[]>;
```

Every reader's position on one stream, ordered by reader name.

This is what gates destruction. Two-phase deletion marks a record, then
destroys it once every projection has folded past it. The gate asks this
and takes the lowest position it gets back.

A reader that has never checkpointed this stream is absent from the list,
not present at 0. So the gate compares against the readers it expects and
counts an absent one as behind. Which readers ought to exist is the
framework's business. The driver reports positions and never who should
have one.

###### Parameters

###### stream

[`StreamId`](whorl/log.md#streamid)

###### Returns

`Promise`\<readonly [`Checkpoint`](whorl/log.md#checkpoint)[]\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`listCheckpoints`](whorl/log.md#listcheckpoints)

##### listConversations()

```ts
listConversations(query): Promise<readonly ConversationId[]>;
```

The conversations in a tenant, most recently active first, optionally
narrowed to one principal — or, with `order: 'id'`, a page of the whole
tenant in id order.

A conversation matches a principal when **any** of its streams was opened
by them, not only the first. A conversation handed between two people is
findable by both.

This is a convenience index, not a second source of truth. The log already
carries `principal` on every event, so who did what is answerable by
folding it. What the fold cannot do is find the conversations to fold —
that circle is why this lives here.

Its limit, stated so nobody is surprised by it: a participant who never
opened a stream is invisible to this query. Someone who only read a
conversation, or whose events were written under a stream another person
opened, will not match. When that matters, the answer is a projection over
the log, and this stays the fast path.

An `id`-ordered page ends the way [StorageDriver.read](whorl/log.md#read) does: a batch
shorter than `limit` means there is no more, so a caller walking the tenant
loops until it gets one.

###### Parameters

###### query

[`ConversationQuery`](whorl/log.md#conversationquery)

###### Returns

`Promise`\<readonly [`ConversationId`](whorl/events.md#conversationid)[]\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`listConversations`](whorl/log.md#listconversations)

##### listRecentConversations()

```ts
listRecentConversations(query): Promise<readonly RecentConversation[]>;
```

Optional. A page of the conversations in a tenant, most recently active
first, each with its `activity`, so a caller can ask for the page after.
`principal` matches the way [StorageDriver.listConversations](whorl/log.md#listconversations) does.

No row repeats across pages for a store nobody is writing to. A
conversation that is written to between two pages gets a new, higher
`activity` and moves to the front. If it had not been listed yet, the
later pages do not hold it, and a fresh first page does. That suits a
person scrolling a history list. A program that must see every
conversation walks `listConversations` with `order: 'id'` instead.

A page shorter than `limit` means there is no more. Every driver Whorl
ships has this method. One without it cannot serve a history list.

###### Parameters

###### query

[`RecentConversationsQuery`](whorl/log.md#recentconversationsquery)

###### Returns

`Promise`\<readonly [`RecentConversation`](whorl/log.md#recentconversation)[]\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`listRecentConversations`](whorl/log.md#listrecentconversations)

##### listStreams()

```ts
listStreams(scope, options?): Promise<readonly StreamId[]>;
```

Every stream stored under one conversation: the conversation's own, plus
one per run that has ever opened. Empty when the conversation is unknown.

This is the only way to find a conversation's runs, and it has to come from
the driver rather than from the log. A projection learns what happened by
folding streams, so it cannot learn which streams exist that way — it would
have to read them to find them. Something outside the fold has to break the
circle, and the driver is the only thing that already knows.

That does not make the driver a second source of truth. It answers "what
streams do you hold", never "what happened in them". How runs relate to each
other is `parentRunId` in each run's own `run.started` event, read from the
log like everything else.

Includes a stream that was opened and never written, which is exactly the
run that crashed before its first append. Recovery has to see those.

Order is stable across calls, so a projection can checkpoint against it. It
is the order the streams were created in, oldest first.

`after` asks only for the streams created after that one, and is how a
reader that keeps asking avoids reading the whole list each time. A
conversation that takes a run stream per model call grows without end, and
a full list every second would grow with it. The stream is a cursor and
need not still be live. A cursor the driver does not hold, or one that was
destroyed, gets the full list, because the reader cannot know what it
missed. A driver that ignores `after` is not correct, only slow: the reader
would follow everything again on every pass.

###### Parameters

###### scope

[`ConversationScope`](whorl/log.md#conversationscope)

###### options?

###### after?

[`StreamId`](whorl/log.md#streamid)

###### Returns

`Promise`\<readonly [`StreamId`](whorl/log.md#streamid)[]\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`listStreams`](whorl/log.md#liststreams)

##### listTenants()

```ts
listTenants(): Promise<readonly TenantId[]>;
```

Every tenant the driver holds a stream for, ordered by id.

The entry point for a cold start. Every other query here takes a tenant as
an argument, so a process that did not create the data has no way in
without this. A projection rebuilding from scratch starts here, then walks
conversations, then streams.

No limit, unlike [listConversations](whorl/log.md#listconversations). Skipping a tenant during a
rebuild does not give a smaller answer, it gives a wrong one.

###### Returns

`Promise`\<readonly [`TenantId`](whorl/events.md#tenantid)[]\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`listTenants`](whorl/log.md#listtenants)

##### loadCheckpoint()

```ts
loadCheckpoint(reader, stream): Promise<number>;
```

Where `reader` left off on `stream`, or 0 when it has never saved a
checkpoint.

Zero is the same "nothing yet" sentinel `tailSeq` uses, so a new reader and
an empty stream both start reading at 1.

###### Parameters

###### reader

`string`

###### stream

[`StreamId`](whorl/log.md#streamid)

###### Returns

`Promise`\<`number`\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`loadCheckpoint`](whorl/log.md#loadcheckpoint)

##### open()

```ts
open(stream, options?): Promise<OpenedStream>;
```

Mints a fresh epoch and reads the tail, in one atomic step.

Both in one step because resume needs them consistent with each other.
Bumping the epoch and reading the tail separately leaves a race between
them.

###### Parameters

###### stream

[`StreamId`](whorl/log.md#streamid)

###### options?

[`OpenOptions`](whorl/log.md#openoptions) = `{}`

###### Returns

`Promise`\<[`OpenedStream`](whorl/log.md#openedstream)\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`open`](whorl/log.md#open)

##### putBlob()

```ts
putBlob(scope, blob): Promise<string>;
```

Stores content in a conversation's blob namespace and returns the address
an event references it by. Returns the same address for content already
there, and stores one copy.

**Write the blob first, the event second.** A crash the other way round
leaves an event pointing at content that does not exist, and nothing
records what it was supposed to be. A crash this way round leaves a blob
nothing references, which is invisible, costs bytes, and goes when the
conversation does.

That is the whole of blob collection: no reference scan, no refcount, and
no grace window. It works because the namespace is the conversation, which
is also the unit of deletion — [destroyConversation](whorl/log.md#destroyconversation) drops the
namespace, so nothing can outlive an erasure and nothing outside a
conversation can reference into it.

Content shared across conversations is therefore stored once per
conversation. That is the price of the boundary, and it is the small
factor: the large one, a copy per run, is what addressing by hash kills.
Dedup across conversations would also leak existence, since a reader could
learn that content exists elsewhere from the behaviour alone.

Rejects with [StreamDestroyedError](whorl/log.md#streamdestroyederror) for a conversation that has been
destroyed. Its namespace is already gone, so a blob written after that
would be one nothing ever collects.

###### Parameters

###### scope

[`ConversationScope`](whorl/log.md#conversationscope)

###### blob

[`BlobRecord`](whorl/log.md#blobrecord)

###### Returns

`Promise`\<`string`\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`putBlob`](whorl/log.md#putblob)

##### read()

```ts
read(
   stream, 
   fromSeq, 
   limit
): Promise<readonly LogRecord[]>;
```

Reads forward from `fromSeq` inclusive, at most `limit` records, in `seq`
order. A short batch means the stream ended, so callers loop until they get
one.

Unfenced, taking no epoch and no handle. A projection reading the log does
not own the stream, and the epoch exists to stop two writers.

###### Parameters

###### stream

[`StreamId`](whorl/log.md#streamid)

###### fromSeq

`number`

###### limit

`number`

###### Returns

`Promise`\<readonly [`LogRecord`](whorl/log.md#logrecord)[]\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`read`](whorl/log.md#read)

##### readBlob()

```ts
readBlob(scope, uri): Promise<Uint8Array<ArrayBufferLike> | undefined>;
```

Reads a blob back, or `undefined` when this conversation's namespace does
not hold one at that address.

`undefined` rather than an error, because every reason for it is the same
shape from here: an orphan from a crash, a uri from another conversation, a
destroyed conversation, or a scheme this driver does not issue. A caller
that needed the content decides what a miss means to it; the driver has
nothing to add.

There is no limit argument, unlike [read](whorl/log.md#read). A caller only has a uri
because some record handed it one, and that record carries the size beside
the reference — every `ContentPart` does, on both variants and never
optional, for exactly this. So the decision about whether something is too
big to fetch is made before the call, with the metadata already in hand,
rather than by asking for a prefix of it here.

###### Parameters

###### scope

[`ConversationScope`](whorl/log.md#conversationscope)

###### uri

`string`

###### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\> \| `undefined`\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`readBlob`](whorl/log.md#readblob)

##### saveCheckpoint()

```ts
saveCheckpoint(
   reader, 
   stream, 
   seq
): Promise<void>;
```

Records that `reader` has folded `stream` through `seq`. Returns only once
that is durable.

Projections restart, and re-folding every stream from the start each time
is the difference between a second and an hour. This is where a reader
saves its place.

A checkpoint holds a position and nothing else. Each reader owns its own
output and its own durability, so the ordering rule is the reader's to
keep: make the fold's own output durable, then move the checkpoint. Never
the other way round. A checkpoint that runs ahead of the work it claims is
the one dangerous mistake here. Deletion destroys records once every reader
has passed them, so an optimistic checkpoint destroys data nobody read.

The two writes are not atomic, so a crash can land between them and the
restart folds those events again. Duplicates are the reader's problem, and
a reader can be built for them. A hole in an audit trail is nobody's
problem to fix, because nothing knows it is there.

Moving a checkpoint backwards is allowed, because rebuilding a projection
means folding it again from the start. Backwards is the safe direction,
since it only delays a deletion.

Unfenced, like [read](whorl/log.md#read). A reader does not own the stream. Two
processes sharing one reader name will overwrite each other's position,
which is why the name has to identify one reader.

###### Parameters

###### reader

`string`

###### stream

[`StreamId`](whorl/log.md#streamid)

###### seq

`number`

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`saveCheckpoint`](whorl/log.md#savecheckpoint)

##### watch()

```ts
watch(
   stream, 
   onAppend, 
   signal
): Promise<void>;
```

Optional. Calls `onAppend` whenever records may have been added to
`stream` — by this process or any other — and resolves once `signal`
aborts.

The number is a hint about how far the stream now reaches. Records always
come from [read](whorl/log.md#read), so a notification that is late, wrong, repeated,
or lost costs a reader some latency and nothing else — readers still poll
as a backstop. That is what makes this safe to leave out, and safe to
build on whatever change feed a backing store happens to have. A driver
that cannot do this leaves the method out.

###### Parameters

###### stream

[`StreamId`](whorl/log.md#streamid)

###### onAppend

(`tailSeq`) => `void`

###### signal

`AbortSignal`

###### Returns

`Promise`\<`void`\>

###### Implementation of

[`StorageDriver`](whorl/log.md#storagedriver).[`watch`](whorl/log.md#watch-2)

##### connect()

```ts
static connect(options): Promise<PostgresDriver>;
```

Connects, creates the schema if it is missing, checks the server is
durable, and starts listening.

Async because all four talk to the server. The listener is ready before
this resolves, so a watch registered right after cannot miss an append
that commits right after.

###### Parameters

###### options

[`PostgresDriverOptions`](#postgresdriveroptions)

###### Returns

`Promise`\<[`PostgresDriver`](#postgresdriver)\>

## Type Aliases

### PostgresDriverOptions

```ts
type PostgresDriverOptions = (
  | {
  connectionString: string;
  pool?: never;
}
  | {
  connectionString?: never;
  pool: Pool;
}) & object;
```

**`Stable`**

Where the driver finds its database. Give one of the two.

#### Type Declaration

##### schema?

```ts
readonly schema?: string;
```

The Postgres schema the tables live in. Defaults to `whorl`. Lowercase
letters, digits and underscores, at most 56 characters.

## Variables

### SCHEMA\_VERSION

```ts
const SCHEMA_VERSION: 1 = 1;
```

**`Stable`**

Bumped whenever the tables below change shape, together with a new entry in
the driver's migrations that moves a schema from the old shape to the new
one. `connect` runs the migrations an older schema needs.

## Functions

### saveCheckpointWith()

```ts
function saveCheckpointWith(
   queryable, 
   schema, 
   reader, 
   stream, 
   seq
): Promise<void>;
```

**`Stable`**

Saves a reader's position through `queryable`, which may be the pool or a
connection inside an open transaction.

A store that keeps its own rows in the same database calls this with its
transaction's connection, so its rows and the checkpoint that claims them
commit together. [PostgresDriver.saveCheckpoint](#savecheckpoint) calls it with the
pool. Both write the same row the same way.

Plain assignment, never a maximum. A rewind is how a projection gets
rebuilt, and the driver has no way to tell one from a mistake.

#### Parameters

##### queryable

`Pick`\<`PoolClient`, `"query"`\>

##### schema

`string`

##### reader

`string`

##### stream

[`StreamId`](whorl/log.md#streamid)

##### seq

`number`

#### Returns

`Promise`\<`void`\>
