# The Postgres driver

`whorl-postgres` is a storage driver for a host that already runs Postgres. We built it
because the first real host is Postgres-only, and a SQLite file beside its database would
mean two stores to run and two to back up. It passes the same conformance kit as the
SQLite driver, unchanged, including the crash suite and the scenario where a second
writer takes over a stream from a live first one.

The driver keeps the SQLite driver's schema, table for table, inside a Postgres schema of
its own, named `whorl` unless the host picks another. A `streams` row per stream holds
the epoch. A `records` table holds the bytes, keyed by stream and `seq`.

What changes is concurrency. SQLite has one writer at a time, and here many processes on
many machines write the same tables at once. So every step that checks something and
then writes takes a lock on the stream's row first, and holds it until the write commits.
That is how the epoch rule holds across processes the way it holds inside one.

The driver also implements `watch`, which the SQLite driver cannot. Every append sends a
Postgres notification carrying the stream and its new tail. One connection per driver
listens and wakes local readers. A notification is a hint, so a lost one costs a reader
some waiting and nothing else.

This page covers connecting, the schema, the locks, `watch`, the stores, the costs, and
how the tests run. [`storage.md`](./storage.md) has the interface itself.

## Connecting

```ts
import { PostgresDriver } from '@rrharvey/whorl-postgres'

const driver = await PostgresDriver.connect({
  connectionString: process.env.DATABASE_URL ?? 'postgres://localhost:5432/whorl',
  schema: 'whorl', // the default
})
```

`connect` is async, unlike the SQLite constructor, because it talks to the server four
times before it returns. It checks the server is durable, creates the schema if it is
missing, refuses a schema written by another version, and starts listening. The listener
is ready before `connect` resolves, so a `watch` registered right after it cannot miss
an append that commits right after.

A host that already holds a `pg` pool passes `pool` instead of `connectionString`. The
driver borrows connections from that pool and leaves it open on `close`, because the
host owns it. A pool the driver made from a connection string, it closes.

**`connect` refuses a server that would lie about durability.** `append` promises the
records are on disk when it returns. Postgres keeps that promise only while two settings
allow it. `fsync = off` stops the server flushing anything to disk. `synchronous_commit =
off` lets a commit report success before its log entry is flushed. Either one turns a
crash into lost records the writer was told were safe, so the driver checks both and
refuses to start. The SQLite driver makes the same choice for itself by setting
`synchronous=FULL`. Postgres sets these per server or per role, so the driver can only
check them.

**Two processes can start against an empty database at once.** Each would run the same
`CREATE` statements, and Postgres can fail one of them on a duplicate entry even with
`IF NOT EXISTS`. So the driver takes an advisory lock first. An advisory lock is a named
lock Postgres holds for whoever asks, with no table behind it, and here it makes the
second process wait for the first. The lock is keyed by schema name, so two schemas never
wait on each other.

**The schema version changes only with a migration.** The driver writes `SCHEMA_VERSION`
into its `meta` table and refuses a schema that carries a different one. The SQLite
driver does the same with `PRAGMA user_version`. Both versions have been 1 since the
drivers were written, and every 1.x release opens a database that 1.0.0 wrote. A release
that changes `SCHEMA_VERSION`, or the stores' `STORE_SCHEMA_VERSION`, is a major release,
and it ships with a migration that runs when the database opens. The migration code does
not exist yet ([#52](https://github.com/rrharvey/whorl/issues/52)). It gets built before
the first schema change, because the log and the eval datasets cannot be rebuilt from
anything else.

## The schema is the SQLite one

The tables are the SQLite driver's, ported column for column: `streams`, `records`,
`checkpoints`, and `blobs`. A host that knows one schema can read the other. The driver
exposes its `pool` and `schema` for the same reason the SQLite driver exposes its
`database`. Metrics and eval queries read across conversations, and plain SQL is the
cheapest way to do that.

Three things differ, each because many connections write here and only one ever does in
SQLite.

**The ordering counter is a sequence.** Streams record a `created` and an `updated` tick,
and conversation listings sort by them. SQLite bumps one counter row, which is free with
one writer. In Postgres that row would make every append in the database wait for every
other append to commit, so the driver uses a Postgres sequence, a counter the server
hands out without locking anything. Two transactions can commit in the opposite order to
their ticks. That costs nothing here, because the ticks only sort a history list, and
`seq` orders the log.

**Text columns compare as bytes.** Every text column that the driver sorts or compares
uses the `C` collation. A collation is the rule a database uses to order text, and most
servers default to one that follows a human language and skips underscores on a first
pass. Under that rule `conv_a` and `conva` would sort differently from SQLite and from
JavaScript, and a paged walk of a tenant would disagree with the conformance kit.

**Everything lives in one named schema.** The tables sit beside a host's own in the same
database without colliding with them, and dropping the schema removes every trace of the
log. The schema name has to be lowercase letters, digits, and underscores, at most 56
characters, so it means the same thing quoted or not.

## Row locks carry the epoch rule

The stream's `streams` row is the lock every write on that stream goes through. Postgres
runs these transactions at its default isolation level, read committed, where each
statement sees whatever had committed when it started. The locks are what stop the
interleavings that would matter.

- **`append`** updates the stream's row first, which locks it and returns the current
  epoch and the tombstone flag in one step. It refuses a destroyed stream, then a stale
  epoch, then inserts the whole batch in one statement. The lock holds until commit, so
  no `open` can bump the epoch between the check and the insert.
- **`open`** inserts or updates the same row, which takes the same lock, then reads the
  tail inside that transaction. An append in flight finishes first, and its records are
  in the tail `open` reports. It first takes the same shared lock `putBlob` does, on the
  conversation's lowest-keyed stream row, and refuses to create a stream in a
  conversation that row shows destroyed. A stream that never existed has no tombstone of
  its own, so a sibling answers for it. One row is enough, because a destruction
  tombstones every row in one transaction and locks them in key order. One row also
  keeps the cost flat for a conversation that gains a stream every turn, because an
  index on the conversation and the stream key makes finding it a lookup. The schema
  creates that index, and one on the conversation and the creation tick for the
  `listStreams` cursor, on every connect, so an existing database gets them.
- **`destroyConversation`** locks every live row in the conversation before it measures
  any tail. An append already holding a row finishes, and its records count against the
  caller's verified tails. An append that arrives later waits, then finds the tombstone.
  Rows are locked in key order, so two callers locking overlapping rows always take them
  in the same order and never wait on each other in a circle. Once every row is held, it
  reads the conversation's live streams again. A stream opened while it waited committed
  after its first read took its snapshot, so only the second read sees it. The caller
  never verified that stream, so the compare-and-set fails and the caller runs again.
- **`putBlob`** takes a lighter shared lock on the conversation's rows. Appends do not
  wait for it, and it does wait for a destruction already under way. The blob then either
  lands before the destruction sweeps the namespace, or sees the tombstone and is
  refused. Without the lock, a blob could slip in after the sweep and outlive the erasure
  meant to take it.

SQLite needs none of this, because `node:sqlite` blocks the thread for a whole
transaction and nothing else can run. The conformance kit hands each case a single
driver, so it cannot see these races. The package's own tests run two drivers against
one database to stand in for two processes, and race opens, takeovers, and a blob
against a destruction.

## Watching uses LISTEN/NOTIFY

`LISTEN` and `NOTIFY` are Postgres's built-in message channel. A session that runs
`LISTEN` on a channel gets every notification another session sends on it. Postgres
delivers a notification only when the transaction that sent it commits, and drops it on
a rollback. So a hint never names records that are not yet durable.

- **One channel per schema**, named after the schema with `_append` on the end. Every
  append sends one notification on it, carrying the new tail and the stream key.
- **One listening connection per driver**, outside the pool. `LISTEN` belongs to one
  session, so a pooled connection would either be held forever, which shrinks the pool,
  or go back to the pool still listening.
- **Fan-out happens in the process.** The listener hands each notification to whichever
  local watchers want that stream. A host runs one driver per process, so this is the
  one listening connection per process that
  [`running-on-several-machines.md`](./running-on-several-machines.md) describes.
- **A lost listener is replaced.** A server restart or a network fault ends the
  connection. The driver opens a new one after a second, doubling the wait to a
  thirty-second cap while tries keep failing. Notifications sent in the gap are gone, so
  the new listener runs one query for the tail of every watched stream and wakes each
  watcher with it.
- **A notification that cannot be sent is skipped.** Postgres refuses a payload of 8000
  bytes or more, and the refusal would fail the append. Stream keys are short, so this
  never happens in practice. The check exists because a lost hint is allowed and a lost
  append is not.

Every reader keeps a slow poll as a backstop, so none of these failure cases loses data.
While the listener is down, appends still reach readers, one poll later.

## Stores in the same database

`whorl-postgres-stores` is the Postgres counterpart to `whorl-sqlite-stores`. It keeps
the durable audit, metrics, eval, dataset, experiment, execution, and host record stores
in the driver's own schema, so a Postgres deployment has one database to run and back up. The
tables are the SQLite family's, ported column for column, with the same three changes
the driver's tables make. Where SQLite breaks a tie on its hidden row number, these
tables carry an `inserted` column the server numbers.

<!-- docs-check setup
import type { PostgresDriver } from '@rrharvey/whorl-postgres'
import type { ConversationId } from '@rrharvey/whorl-events'
declare const driver: PostgresDriver
declare const conversationId: ConversationId
-->

```ts
import { PostgresAuditStore, PostgresMetricsStore } from '@rrharvey/whorl-postgres-stores'

const audit = await PostgresAuditStore.open(driver)
const meter = await PostgresMetricsStore.open(driver)
const spend = await meter.totals({ conversationId })
```

Each store opens with an async `open`, because creating its table talks to the server.
Every read returns a promise for the same reason. The SQLite family answers reads
synchronously, because `node:sqlite` does. The experiment runner accepts either kind of
metrics store.

**Rows and checkpoint commit together.** The audit, metrics, and eval stores write a
batch's rows and the reader's checkpoint in one transaction, and say so through
`savesCheckpoint`. The checkpoint goes through `saveCheckpointWith`, a function the
driver package exports, which writes the driver's checkpoint row through the store's own
connection. The SQLite stores write that row with their own SQL, and so they check the
driver's schema version. These stores share the driver's code, so they have no copy of
the driver's tables to fall out of step with.

**Every step that reads and then writes locks first.** A capture locks its dataset's
row, so two captures into one dataset take turns at the version number. A tombstone and
an erasure date both lock the case's row, so neither writes over the other. A new
experiment declaration has no row to lock yet, so it takes an advisory lock named for
the experiment.

**A host recorder gets its store here.** `PostgresHostRecordStore` keeps the rows a host
recorder writes for a tool's outside calls. The dev tools bind only a SQLite store, so a
Postgres host opens this one and passes it to `createHostRecorder({ store })`
([`host-records.md`](./host-records.md)).

**Both families run one body of tests.** The cases live in `whorl-store-conformance`, a
kit that takes a family of stores the way the driver kit takes a driver. The SQLite
family and this one each hand it their stores, so the two cannot drift apart.

## What it costs

**Commits that send a notification take turns.** Postgres takes one server-wide lock
while it commits any transaction that sent a notification, so appends on this driver
commit one at a time across the whole server. Each commit holds it for about the
length of one disk flush. At the hundreds of appends per second the scaling page
estimates for thousands of users, that is comfortable. Past that it is the first ceiling
this driver hits ([#51](https://github.com/rrharvey/whorl/issues/51)).

**Each driver holds one connection beyond its pool**, for the listener. A host with
twenty processes holds twenty listening connections.

**Deleting a conversation is a `DELETE` sweep**, the same as in SQLite. A conversation's
records go in one transaction, and Postgres reclaims the space later, during its routine
cleanup of dead rows.

## Testing it

The Postgres tests need a real server, so they run only when `WHORL_POSTGRES_URL` names
one. Without it they are skipped, and `pnpm check` passes on a machine with no Docker and
no Postgres.

`pnpm test:postgres` is the one-command path. It starts a throwaway Postgres container on
`127.0.0.1:54329`, away from the default port so a server the developer already runs is
never touched. It builds the workspace, runs every Postgres test against the container,
and removes the container however the run ends. `WHORL_POSTGRES_PORT` and
`WHORL_POSTGRES_IMAGE` override the port and the image. When `WHORL_POSTGRES_URL` is
already set, `pnpm test:postgres` starts no container and runs the same tests against
that server. A developer who already runs a server can use either command, and each test
file drops the schemas it made once it finishes.

GitHub Actions runs both halves on every pull request. The workflow in
`.github/workflows/pull-request-checks.yml` has two jobs. The `check` job runs `pnpm check`, where the
Postgres tests skip. The `postgres` job starts a `postgres:18-alpine` service container,
the same image the script defaults to, and sets `WHORL_POSTGRES_URL` to it. It then runs
`pnpm test:postgres`, which takes the server it is given. We used a service container
because GitHub starts it, waits for its health check, and removes it, so the job needs
no Docker commands of its own.

Each case gets a fresh schema, the way `:memory:` gives each SQLite case a fresh
database. Four test files run:

- `conformance.test.ts` runs the kit's `runDriverConformance`, every case, `watch`
  included.
- `crash.test.ts` runs the kit's `runCrashConformance`. A child process connects, writes,
  saves a checkpoint after each write, and kills itself with SIGKILL. Postgres rolls back
  whatever transaction the dead connection left open, and the parent checks that what
  survived is a gapless prefix with a checkpoint no further than the log.
- `driver.test.ts` covers what the kit cannot see: two drivers on one database, a cut
  listening connection, and the refusals at connect.
- `packages/postgres-stores` runs the store kit's `runStoreConformance`, the same cases
  the SQLite stores pass.

## Open issues

- NOTIFY write ceiling ([#51](https://github.com/rrharvey/whorl/issues/51))
- Schema migrations ([#52](https://github.com/rrharvey/whorl/issues/52))
- Async SQLite store reads ([#53](https://github.com/rrharvey/whorl/issues/53))
- NOTIFY queue behind a stalled listener ([#56](https://github.com/rrharvey/whorl/issues/56))
- Custom `Client` class for the listener ([#57](https://github.com/rrharvey/whorl/issues/57))
- Metrics totals walk in SQL ([#58](https://github.com/rrharvey/whorl/issues/58))
