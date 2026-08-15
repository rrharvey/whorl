# Scaling

How the same framework code serves one laptop and a popular deployment. Three pieces swap
underneath it — the storage driver, the wake transport, and the delta bus — and nothing else
changes. This document is the ladder, what swaps at each rung, and the argument for why the
log must not become a message broker on the way up.

## How live delivery works

**One shared tail per stream, woken by writers, with a slow poll as backstop.** `StreamHub`
in `packages/log` runs one read loop per watched stream, no matter how many subscribers are
on it. Three tabs on one conversation cost one database read per new event, not three.

The loop sleeps until something wakes it. Three wake sources exist:

- **The in-process notifier.** When a writer in the same process finishes a flush, it pokes
  the hub through `LogNotifier`, and connected clients see the event immediately. This is
  `LocalLogNotifier`, the default, and it needs no infrastructure at all.
- **The driver.** A driver that can hear about appends from _other_ processes implements the
  optional `watch` method ([`storage-driver.md`](./storage-driver.md) covers the contract),
  and its hints feed the same wake path.
- **The backstop poll.** Always on. A stream that has seen a wake at least once polls slowly
  — one second base, backing off to a thirty-second cap when nothing arrives. A stream that
  has never been woken stays on a fast schedule (250 ms base, two-second cap), because for it
  the poll _is_ the delivery mechanism. A host that guarantees wake coverage can pass
  `trustedWake` to start everything on the slow schedule.

## A notification is a hint, never data

This is the load-bearing rule; everything on the ladder depends on it. A wake carries a
sequence number, not records. Records always come from `driver.read`. So a wake that is late,
wrong, repeated, or lost costs a reader some latency — until the backstop poll fires — and
nothing else.

That is what lets the wake channel be cheap. It may be lossy, so Redis pub/sub, NATS without
persistence, or Postgres `LISTEN/NOTIFY` are all valid transports, and no durable broker is
ever needed for it. Transient deltas share the property: `model.output.delta` is a losable
echo, superseded by the durable event that follows, so the same lossy transport can carry
both.

## The ladder

**Rung 1 — one process, SQLite.** The reference driver plus `LocalLogNotifier`. Zero
infrastructure, real durability, instant delivery. The honest ceiling is hundreds of
concurrent users: `node:sqlite` is synchronous, so every commit briefly blocks the event
loop.

**Rung 2 — several nodes, one shared database.** Swap the driver for a Postgres-class one
(same schema as the SQLite driver; the epoch check already lives inside the append
transaction) and route requests with conversation affinity — see below. No new framework
code, no new infrastructure beyond the database. Thousands of concurrent users.

**Rung 3 — popular.** Add one piece of infrastructure: a lossy pub/sub. A distributed
`LogNotifier` rides it to carry wake hints between nodes, and a distributed `DeltaBus`
(`packages/http`) rides the same channel to carry live deltas, so affinity stops being
required. Shard tenants across databases through the stream key, and reach for
Dynamo/FoundationDB/EventStoreDB-class drivers behind the same conformance kit. Tens of
thousands and beyond.

What never changes: the hub, the writers, the folds, the checkpoints, and the conformance kit
that qualifies every driver. `createHttpHost` takes the swappable pieces as options —
`driver`, `notifier`, `bus`, `trustedWake` — and defaults to the rung-1 versions.

## Conversation affinity is the rung-2 recipe

Route `POST /conversations/:id/*` and `GET /conversations/:id/stream` by conversation id, so
one node owns each conversation at a time. Any load balancer with consistent hashing or
sticky routing can do it. It buys three things at once, with zero new framework code:

- **Deltas reach every viewer.** Live deltas only exist in the process running the turn.
  With affinity, every viewer's stream connection lands on that process.
- **The writer stays put.** Each conversation keeps one fenced writer in one process, instead
  of two nodes fencing each other's writers on alternating requests. A node may still close one
  it has stopped using — a writer held forever is memory that grows with every conversation the
  node has ever seen — and reopening costs a fold, which is why how long to keep one is a number
  the deployment sets.
- **Wakes stay local.** The in-process notifier covers everyone watching, so no distributed
  wake transport is needed yet.

Affinity is a routing hint, not a correctness requirement. When it breaks — a rebalance, a
deploy, a failover — fencing makes the handoff safe: the losing node's writer is fenced, its
pool evicts the dead writer, and the request is retried on a fresh one. The framework stays
correct without affinity; it is just wasteful (a reopen per ownership flip, and deltas
invisible to viewers connected elsewhere).

## The log looks like Kafka and must not become it

The read side really is Kafka's consumer model, and keeping those settled semantics is why
the ladder works: an append-only log, `seq` as the offset, checkpoints as consumer-group
cursors, catch-up-then-live tailing, at-least-once delivery folded idempotently.

But the storage shape is Kafka's inverse, and each difference is structural:

- **Cardinality.** Kafka wants thousands of fat partitions. Whorl has one stream per
  conversation plus one per run — millions of tiny streams, most of them cold.
- **Per-stream fencing.** Every stream has its own epoch and one fenced writer, checked
  atomically with each append. Brokers have nothing at this granularity.
- **Random access.** `read(stream, fromSeq)` serves any position of any stream on demand — a
  point query, which is what databases are for.
- **Erasure — decisive on its own.** Deletion here is two-phase and per stream: mark, wait
  for every reader to fold past, destroy. Kafka retention drops whole segments by age or
  size and cannot express "erase this one conversation once its readers are done".

So the closest real analogs for a production driver are databases, not brokers: EventStoreDB
(millions of small streams; its `expectedVersion` is our epoch), DynamoDB (partition key =
stream key, sort key = `seq`, conditional write = fencing), FoundationDB, and plain Postgres.
Anyone proposing a broker as the log's storage is solving the API's shape and breaking the
body's.

## Tenant sharding rides the stream key

Every stream key carries the tenant id, by design and from day one, so a driver can route a
tenant to its own database or disk without decoding a single record. A sharding driver is a
thin router in front of N inner drivers, each of which passes the conformance kit unchanged.
The framework never learns sharding exists.

## Candidate rung-3 drivers

**Postgres — the natural first.** The SQLite driver's schema ports directly: a `records`
table keyed `(stream_key, seq)`, a stream-metadata table holding the epoch, the epoch check
and the inserts in one transaction. `watch` maps to `LISTEN/NOTIFY`: one listening connection
per process on a single channel, each notification carrying stream key and tail seq, fanned
out in-process to whichever hub entries match. Notifications fire on commit and may be
dropped under load — exactly what a hint is allowed to do.

**DynamoDB.** Partition key = stream key, sort key = `seq`; a conditional write on the epoch
attribute is the fence; DynamoDB Streams can back `watch`.

**EventStoreDB.** Built for exactly this stream cardinality, with optimistic-concurrency
writes standing in for the epoch check.

**FoundationDB.** Ordered key-value with real transactions; streams become key ranges.

Each is its own project with its own dependency and CI story. The interface plus the
conformance kit — including its crash-injection and zombie-writer tests — is the whole
qualification bar.

## Sanity numbers

At five thousand concurrent viewers across ten nodes, on rungs 2–3:

- **Writes** are hundreds of transactions per second — a turn is a handful of flushes, and
  writes scale with active conversations, not viewers.
- **Wake-driven reads** are one per viewing process per stream advance. A conversation with
  five thousand viewers spread over ten nodes costs about ten shared reads per event —
  not five thousand.
- **The backstop** at the thirty-second cap is roughly 170 empty point reads per second
  cluster-wide for five thousand watched streams, with jitter keeping the timers from
  aligning into bursts.
- **Latency** on the wake path is one read after commit. The old cost — every viewer polling
  every stream five times a second — is gone; polling only survives as insurance.

All comfortable for any of the candidate stores above.
