# The Postgres driver

<!-- covers: packages/postgres/src/** packages/postgres/src/stores/** -->

`whorl-postgres` is a storage driver for a [host](./glossary.md#host) that already runs Postgres. A storage
driver is the object that stores Whorl's log, the ordered list of every [event](./glossary.md#event). Use this
driver when several processes must share one [log](./glossary.md#log), or when you want the log in the same
database as the rest of your data, with one thing to run and back up. It passes the same
conformance kit as the SQLite driver, including the crash tests and the test of a second
writer taking over a [stream](./glossary.md#stream).

The driver keeps the SQLite driver's tables, ported column for column, inside a Postgres
schema of its own, `whorl` unless you pick another. A `streams` row per stream holds the
[epoch](./glossary.md#epoch), the number that lets a new writer take over a stream. A `records` table holds the
event bytes, keyed by stream and `seq`, an event's position in its stream.

The difference from SQLite is concurrency. Many processes write the same tables at once,
so every [step](./glossary.md#step) that checks something and then writes first locks the stream's row, and
holds the lock until it commits. That keeps the one-writer rule true across processes.

The driver also implements `watch`. Every append sends a Postgres notification with the
stream and its new tail. One connection per driver listens and wakes local readers. A
notification is only a hint, so a lost one costs a reader some waiting and nothing else.

`whorl-postgres/stores` puts the audit, metrics, eval and [host record](./glossary.md#host-record) stores in the same
schema.

[`storage.md`](./storage.md) covers the driver interface.

## Connecting

```ts
import { PostgresDriver } from '@rharvey/whorl-postgres'

const driver = await PostgresDriver.connect({
  connectionString: process.env.DATABASE_URL ?? 'postgres://localhost:5432/whorl',
  schema: 'whorl', // the default
})
```

`connect` is async because it talks to the server before it returns. It checks that the
server is durable, creates the schema if it is missing, migrates one an older release
wrote, and starts listening. The listener is ready before `connect` resolves,
so a `watch` registered right after cannot miss an append.

A host that already holds a `pg` pool passes `pool` instead of `connectionString`. The
driver borrows connections from that pool and leaves it open on `close`. A pool the
driver made from a connection string, it closes.

### What `connect` refuses

- **A server that could lose committed data.** With `fsync = off` or
  `synchronous_commit = off`, Postgres can report a commit before it is on disk.
  `append` promises the records are on disk when it returns, so the driver refuses to
  start. Postgres sets these per server or per role, so the driver can only check them.
- **A schema from a newer version.** The driver writes `SCHEMA_VERSION` into its `meta`
  table. A schema an older release wrote is migrated in place when `connect` runs, one
  step per version, inside the same locked transaction that creates the tables, so a
  failed step changes nothing. A schema a newer release wrote is refused, because an
  older build cannot know what changed. The stores do the same with
  `STORE_SCHEMA_VERSION` in `projection_meta` when each one opens.
- **A bad schema name.** The name must be lowercase letters, digits and underscores, at
  most 56 characters, so it means the same thing quoted or not.

Two processes starting against an empty database would run the same `CREATE`
statements, and Postgres can fail one of them. So the driver takes an advisory lock, a
named lock with no table behind it, keyed by the schema name, and the second process
waits for the first.

## The schema

The tables are `streams`, `records`, `checkpoints` and `blobs`, the same as SQLite's.
The driver exposes its `pool` and `schema`, because metrics and eval queries read across
conversations and plain SQL is the cheapest way to do that. Three things differ from
SQLite, each because many connections write at once:

- **The ordering counter is a Postgres sequence.** Streams record a `created` and an
  `updated` tick for sorting conversation lists. A single counter row would make every
  append wait for every other. Two transactions can commit in the opposite order to their
  ticks, which is harmless because the ticks only sort a history list.
- **Sorted text columns use the `C` collation**, which compares bytes. Most servers
  default to a language-aware order that skips underscores, which would sort ids
  differently from SQLite and JavaScript.
- **Everything lives in one named schema**, beside the host's own tables. Dropping the
  schema removes every [trace](./glossary.md#trace) of the log.

## Locks keep one writer per stream

Postgres runs these transactions at its default isolation level, read committed. Row
locks stop the interleavings that matter:

- **`append`** locks the stream's row, which returns the current epoch and whether the
  stream was destroyed. It refuses a destroyed stream or a stale epoch, then inserts the
  batch. No `open` can change the epoch between the check and the insert.
- **`open`** takes the same row lock and reads the tail inside that transaction, so an
  append in flight is counted. Before it creates a stream, it checks one of the
  conversation's existing rows and refuses a [conversation](./glossary.md#conversation) that was destroyed.
- **`destroyConversation`** locks every live row in the conversation, in key order, before
  it measures any tail. It then lists the streams again, so a stream opened while it
  waited fails the caller's check and the caller runs again.
- **`putBlob`** takes a shared lock on the conversation's rows. A [blob](./glossary.md#blob) either lands before
  a destruction removes the conversation's blobs, or sees the destruction and is
  refused.

SQLite needs none of this, because `node:sqlite` holds the thread for a whole
transaction. The conformance kit hands each test one driver, so it cannot see these
races. The package's own tests run two drivers against one database and race them.

## Watching uses LISTEN/NOTIFY

`LISTEN` and `NOTIFY` are Postgres's built-in message channel. Postgres delivers a
notification only when the sending transaction commits, so a hint never names records
that are not on disk.

- **One channel per schema**, named after the schema with `_append` on the end.
- **One listening connection per driver**, outside the pool. `LISTEN` belongs to one
  session, and a pooled connection would either be held forever or go back still
  listening.
- **The driver hands each notification to the local watchers** of that stream. A host runs
  one driver per process.
- **A lost listener is replaced.** After a server restart or network fault, the driver
  reconnects after one second, doubling the wait up to thirty seconds. It then reads the
  tail of every watched stream and wakes each watcher, because notifications sent in the
  gap are gone.
- **A notification too large to send is skipped.** Postgres refuses payloads of 8000 bytes
  or more, and a lost hint is allowed where a lost append is not. Stream keys are short,
  so this does not happen in practice.

Every reader also polls slowly, so while the listener is down, appends still reach
readers one poll later.

## Stores in the same database

`whorl-postgres/stores` keeps the audit, metrics, eval, dataset, experiment, execution
and host record stores in the driver's schema. The tables are the SQLite stores' tables,
with the same three changes the driver makes.

<!-- docs-check setup
import type { PostgresDriver } from '@rharvey/whorl-postgres'
import type { ConversationId } from '@rharvey/whorl/events'
declare const driver: PostgresDriver
declare const conversationId: ConversationId
-->

```ts
import { PostgresAuditStore, PostgresMetricsStore } from '@rharvey/whorl-postgres/stores'

const audit = await PostgresAuditStore.open(driver)
const meter = await PostgresMetricsStore.open(driver)
const spend = await meter.totals({ conversationId })
```

- **Every store opens with an async `open`, and every read returns a promise.** The
  SQLite stores' reads take the same arguments and return promises too, so code moves
  from one family to the other with no change but how each store is made.
- **Rows and the [checkpoint](./glossary.md#checkpoint) commit together.** The audit, metrics and eval stores write a
  batch and the reader's checkpoint in one transaction, through `saveCheckpointWith`
  from the driver package. [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md)
  explains why that matters.
- **Every read-then-write step locks first.** Two captures into one dataset take turns
  at the version number, for example.
- **`PostgresHostRecordStore` holds host records.** Pass it to
  `createHostRecorder({ store })`. [`host-records.md`](./host-records.md) covers host
  records.

The SQLite and Postgres stores run one body of tests from `whorl-testing/stores`, so
the two cannot drift apart.

## What it costs

- **Appends commit one at a time across the server.** Postgres takes one server-wide lock
  while it commits a transaction that sent a notification, for about one disk [flush](./glossary.md#flush).
  Hundreds of appends per second fit comfortably. Past that, this is the first limit.
- **Each driver holds one connection beyond its pool**, for the listener.
- **Deleting a conversation is a `DELETE`**, the same as SQLite. Postgres reclaims the
  space later, during its routine cleanup of dead rows.

## Testing it

The Postgres tests run only when `WHORL_POSTGRES_URL` names a server, so `pnpm check`
passes on a machine with no Postgres.

`pnpm test:postgres` starts a throwaway `postgres:18-alpine` container on
`127.0.0.1:54329`, builds the packages the tests import, runs every Postgres test against it, and
removes the container. `WHORL_POSTGRES_PORT` and `WHORL_POSTGRES_IMAGE` change the port
and image. With `WHORL_POSTGRES_URL` already set, it starts no container and uses that
server.

`.github/workflows/pull-request-checks.yml` runs `pnpm test:postgres` against a Postgres
service container on a pull request that changes `packages/postgres`, a workspace package it
depends on, a file at the repository root, any `package.json` or `tsconfig.json`, or the
workflow. The job deletes every other file
first, so a test that comes to need one fails there until the workflow lists it.

Each test gets a fresh schema and drops it when it finishes. The test files:

- `conformance.test.ts` runs every case of `runDriverConformance`.
- `crash.test.ts` runs `runCrashConformance`. A child process writes and kills itself,
  and the parent checks that what survived is an unbroken run of events with a checkpoint
  no further than the log.
- `driver.test.ts` covers two drivers on one database, a cut listener, and the refusals
  at connect.
- `stores/stores.test.ts` runs the store kit's `runStoreConformance`.

## Open issues

- NOTIFY queue behind a stalled listener ([#48](https://github.com/rrharvey/whorl/issues/48))
