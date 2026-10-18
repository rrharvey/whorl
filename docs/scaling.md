# Scaling

The same framework code serves one laptop and a popular deployment. Three pieces swap
underneath it, the storage driver, the wake transport, and the delta channel, and nothing
else changes: the writers, the projections, the checkpoints, and the conformance kit that
qualifies every driver stay identical at every size.

The ladder has three rungs. One process on SQLite needs zero infrastructure and honestly
serves hundreds of concurrent users. Several nodes sharing a Postgres-class database, with
requests for the same conversation routed to the same node, serves thousands. Past that,
one piece of real infrastructure gets added, a lossy publish/subscribe channel (one whose
messages may be dropped), which carries wake-up hints and live token deltas between
nodes, and the database swaps for whatever store fits: Postgres, DynamoDB, EventStoreDB,
FoundationDB.

The rule that makes the whole ladder work: a notification is a hint, never data. When a
writer appends, watching readers get woken with a sequence number, and the records
themselves always come from reading the log. So a wake-up that is late, repeated, or lost
costs a reader a moment of waiting and nothing else, which is what lets the wake channel
be cheap and lossy instead of a durable broker.

The one warning this page carries: the log's read side looks like Kafka, and its storage
must never be a broker. The reasons are structural, and they end at deletion.

## How live delivery works

**One shared tail per stream, woken by writers, with a slow poll as backstop.**
`StreamHub` in `packages/log` runs one read loop per watched stream, however many
subscribers are on it, so three tabs on one conversation cost one database read per new
event.

The loop sleeps until something wakes it, and three wake sources exist:

- **The in-process notifier.** When a writer in the same process finishes a flush, it
  pokes the hub through `LogNotifier`, and connected clients see the event immediately.
  This is `LocalLogNotifier`, the default, and it needs no infrastructure at all.
- **The driver.** A driver that can hear about appends from other processes implements
  the optional `watch` method ([`storage.md`](./storage.md) covers the contract), and its
  hints feed the same wake path.
- **The backstop poll.** Always on. A stream that has seen a wake at least once polls
  slowly, one second base backing off to a thirty-second cap when nothing arrives. A
  stream that has never been woken stays on a fast schedule (250 ms base, two-second
  cap), because for it the poll is the delivery mechanism. A host that guarantees wake
  coverage passes `trustedWake` to start everything on the slow schedule.

Because a wake is a hint, Redis pub/sub, NATS without persistence, and Postgres
`LISTEN/NOTIFY` are all valid transports. Transient deltas share the property:
`model.output.delta` is a losable echo, superseded by the durable event that follows, so
the same lossy transport carries both.

## The ladder

**Rung 1: one process, SQLite.** The reference driver plus `LocalLogNotifier`. Zero
infrastructure, real durability, instant delivery. The honest ceiling is hundreds of
concurrent users, because `node:sqlite` is synchronous and every commit briefly blocks
the event loop.

**Rung 2: several nodes, one shared database.** Swap the driver for `whorl-postgres` and
route requests with conversation affinity, below. The driver keeps the SQLite driver's
schema, with the epoch check inside the append transaction, and its `watch` carries wake
hints between nodes over `LISTEN/NOTIFY`. No new framework code, and no new
infrastructure beyond the database. Thousands of concurrent users.

**Rung 3: popular.** Add the lossy publish/subscribe channel. A distributed `LogNotifier`
rides it to carry wake hints between nodes, and a distributed `DeltaBus`
(`packages/http`) rides the same channel to carry live deltas, so affinity stops being
required. Shard tenants across databases through the stream key, and reach for
DynamoDB/FoundationDB/EventStoreDB-class drivers behind the same conformance kit. Tens of
thousands and beyond.

`createHttpHost` takes the swappable pieces as options, `driver`, `notifier`, `bus`,
`trustedWake`, and defaults to the rung-1 versions.

## Conversation affinity is the rung-2 recipe

Route `POST /conversations/:id/*` and `GET /conversations/:id/stream` by conversation id,
so one node owns each conversation at a time. Any load balancer with consistent hashing
or sticky routing can do it, and it buys three things at once with zero new framework
code:

- **Deltas reach every viewer.** Live deltas only exist in the process running the turn,
  and with affinity, every viewer's stream connection lands on that process.
- **The writer stays put.** Each conversation keeps its one writer in one process,
  instead of two nodes taking the writer slot from each other on alternating requests. A
  node may still close a writer it has stopped using, because a writer held forever is
  memory that grows with every conversation the node has ever seen. Reopening costs a
  replay of the stream, so how long to keep a writer is a number the deployment sets.
- **Wakes stay local.** The in-process notifier covers everyone watching, so no
  distributed wake transport is needed yet. On `whorl-postgres` the driver's `watch`
  carries wakes between nodes anyway, so for wakes affinity only saves a round trip.

Affinity is a routing hint, never a correctness requirement. When it breaks, a rebalance,
a deploy, a failover, the epoch rule makes the handoff safe: the losing node's writer
gets its next write rejected, its pool evicts that writer, and the request retries on a
fresh one. The framework stays correct without affinity. The cost is waste: a reopen per
ownership flip, and deltas invisible to viewers connected elsewhere.

## The log looks like Kafka and must not become it

The read side really is Kafka's consumer model, and keeping those settled semantics is
why the ladder works: an append-only log, `seq` as the offset, checkpoints as consumer
offsets, catch up then follow live, at-least-once delivery into readers that are safe to
feed twice.

The storage shape is Kafka's inverse, and each difference is structural:

- **Stream count.** Kafka wants thousands of fat partitions. Whorl has one stream per
  conversation plus one per run: millions of tiny streams, most of them cold.
- **One writer per stream, enforced per stream.** Every stream has its own epoch, checked
  atomically with each append. Brokers have nothing at this granularity.
- **Random access.** `read(stream, fromSeq)` serves any position of any stream on demand,
  a point query, which is what databases are for.
- **Erasure, decisive on its own.** Deletion here is two-phase and per stream: mark, wait
  for every reader, destroy. Kafka retention drops whole aged-out chunks by age or size
  and cannot express "erase this one conversation once its readers are done."

So the closest real analogs for a production driver are databases, never brokers:
EventStoreDB (millions of small streams, with `expectedVersion` standing in for our epoch), DynamoDB
(partition key = stream key, sort key = `seq`, conditional write = the epoch check),
FoundationDB, and plain Postgres. Anyone proposing a broker as the log's storage is
solving the API's shape and breaking the body's.

## Tenant sharding rides the stream key

Every stream key carries the tenant id, by design and from day one, so a driver can route
a tenant to its own database or disk without decoding a single record. A sharding driver
is a thin router in front of N inner drivers, each of which passes the conformance kit
unchanged. The framework never learns sharding exists.

## Drivers past SQLite

**Postgres, built.** `whorl-postgres` ports the SQLite driver's schema directly: a
`records` table keyed `(stream_key, seq)`, a `streams` table holding the epoch, the epoch
check and the inserts in one transaction. `watch` maps to `LISTEN/NOTIFY`, one listening
connection per process on a single channel, each notification carrying stream key and
tail seq, fanned out in-process to whichever hub entries match. Notifications fire on
commit and may be dropped under load, which is exactly what a hint is allowed to do.
[`postgres.md`](./postgres.md) covers the locks, the costs, and the tests.

The rest are candidates, unbuilt.

**DynamoDB.** Partition key = stream key, sort key = `seq`. A conditional write on the
epoch attribute enforces the single writer, and DynamoDB Streams can back `watch`.

**EventStoreDB.** Built for exactly this many small streams, with optimistic-concurrency
writes standing in for the epoch check.

**FoundationDB.** Ordered key-value with real transactions. Streams become key ranges.

Each candidate is its own project with its own dependency and CI story. The interface
plus the conformance kit, including its crash suite and its two-live-writers scenario, is
the whole qualification bar. `whorl-postgres` cleared it unchanged.

## Sanity numbers

At five thousand concurrent viewers across ten nodes, on rungs 2 and 3:

- **Writes** are hundreds of transactions per second. A turn is a handful of flushes, and
  writes scale with active conversations, never with viewers.
- **Wake-driven reads** are one per viewing process per stream advance. A conversation
  with five thousand viewers spread over ten nodes costs about ten shared reads per
  event.
- **The backstop** at the thirty-second cap is roughly 170 empty point reads per second
  cluster-wide for five thousand watched streams, with jitter keeping the timers from
  lining up into bursts.
- **Latency** on the wake path is one read after commit. The old cost, every viewer
  polling every stream five times a second, is gone. Polling survives only as insurance.

All comfortable for Postgres and for any of the candidate stores above.

## Still to decide

**Where the Postgres driver's write ceiling sits.** Postgres commits notifying
transactions one at a time across the server, and every append on `whorl-postgres`
notifies. Hundreds of appends per second sit well under that ceiling, and nobody has
measured where it binds. The trigger is the first deployment whose append rate
approaches a thousand per second. [`postgres.md`](./postgres.md) has the likely answer.
