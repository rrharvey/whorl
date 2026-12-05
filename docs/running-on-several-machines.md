# Running on several machines

Read this page when one process is not enough for your Whorl host, or before you
put it behind a load balancer. It says what you change, what stays the same, and how to
route requests.

The same host code runs on a laptop and on many servers. You change up to three pieces
underneath it, and each one is an option to `createHttpHost`. The `driver` stores the
log. The `notifier` tells readers that a writer saved new records. The `bus` carries
streamed text to viewers while a model is still answering. Everything else stays the same
at every size: the writers, the views built from the log, their saved positions, and the
tests every storage driver must pass.

Most hosts grow in two steps:

- **One process on SQLite.** You need nothing beyond the process itself. The SQLite
  driver blocks the process briefly on every save, which caps how many people one
  process can serve.
- **Several processes on one Postgres database.** Swap in the Postgres driver, and route
  every request for one conversation to the same process. The driver tells processes
  about each other's saves, so you need no new infrastructure.

Two rules make this work. A notice that a stream grew is only a hint, and the records
always come from the log, so a lost notice only makes a reader wait. And routing a
conversation to one process is for speed, never for correctness. When routing breaks,
the new writer takes over and the old writer's next write is rejected.

## Words this page uses

- **Stream:** one ordered list of records in the log. Each conversation has one, and so
  does each run of the model.
- **Writer:** the one object allowed to append to a stream at a time.
- **Streamed deltas:** the pieces of text a model sends while it answers. They go to
  viewers and never to the log, because the finished answer is saved as one event.

## The three pieces you can swap

| Option     | What it does                       | Default                                      |
| ---------- | ---------------------------------- | -------------------------------------------- |
| `driver`   | Stores the log                     | Required: `whorl-sqlite` or `whorl-postgres` |
| `notifier` | Wakes readers when a writer saves  | `LocalLogNotifier`, this process only        |
| `bus`      | Carries streamed deltas to viewers | `RunBus`, this process only                  |

A `notifier` or `bus` that reaches other processes is something a host writes for its
own message service. Whorl ships only the in-process ones.

## How live readers find new records

Each process runs one `StreamHub`, from `whorl-log`. The hub reads each followed stream
once for all its viewers. Three browser tabs on one conversation cost one database read
per new event.

The hub reads when something wakes it:

- **A writer in the same process.** It wakes the hub through the `notifier` as soon as
  its records are saved.
- **The driver.** A driver with a `watch` method wakes the hub for saves made by other
  processes. The Postgres driver does this with `LISTEN/NOTIFY`
  ([`postgres.md`](./postgres.md#watching-uses-listennotify)).
- **A slow poll.** The hub also polls every stream as a backstop. A stream that has been
  woken before polls from once a second, backing off to once every thirty seconds. A
  stream that has never been woken polls faster, from four times a second up to every
  two seconds, because the poll is its only way to hear. A host that trusts its
  wake-ups passes `trustedWake` to start every stream on the slow schedule.

Because a wake-up is only a hint, any cheap message service can carry it, even one that
sometimes drops messages.

## Routing each conversation to one process

Send every request for one conversation to the same process. That covers
`POST /conversations/:id/*` and `GET /conversations/:id/stream`. Any load balancer with
consistent hashing or sticky routing can do it. You get two things:

- **Viewers see streamed text.** Streamed deltas exist only in the process running the
  turn. With routing, every viewer's stream connects to that process.
- **The writer stays put.** A conversation's writer stays open in one process. Without
  routing, two processes would keep taking the writer from each other, and each switch
  replays the stream.

Whorl stays correct when routing breaks during a deploy or a failover. The new writer
takes over, and the old writer's next write is rejected. The host drops that writer and
retries the request once on a fresh one. If the retry also loses, the request answers
503 and the client tries again. Viewers on the other process miss the streamed text and
see the finished answer when it is saved.

## Which stores can hold the log

A storage driver qualifies by passing the conformance tests in `whorl-conformance`. They
include crash tests and a test where a second writer takes over from a live one. SQLite and Postgres are built.
Every stream name carries the tenant id, so a driver can send each tenant to its own
database without reading any record. Store the log in a database, never a message broker
such as Kafka. The reasons are in the records below.

## Decisions behind this page

- [0021](./decisions/0021-a-wake-is-a-hint-never-data.md): a wake-up is a hint, never
  data.
- [0022](./decisions/0022-the-log-is-stored-in-a-database-not-a-broker.md): the log is
  stored in a database, never a message broker.
- [0002](./decisions/0002-one-writer-per-stream.md): one writer per stream.

## Open issues

- Carry streamed deltas between processes
  ([#44](https://github.com/rrharvey/whorl/issues/44))
- Where `NOTIFY` caps Postgres writes ([#51](https://github.com/rrharvey/whorl/issues/51))
- A full `NOTIFY` queue behind a stalled listener
  ([#56](https://github.com/rrharvey/whorl/issues/56))
