# Storage

<!-- covers: packages/whorl/src/log/driver.ts packages/whorl/src/log/migration.ts packages/whorl/src/log/hub.ts packages/whorl/src/log/notifier.ts packages/whorl/src/sqlite/** packages/whorl/src/memory/** packages/whorl/src/http/conversation-pool.ts -->

Every message, tool call and result your agent produces goes into a database, and you choose
which one. On your own machine, `whorl-dev` uses SQLite, a database in a single file, and you
have nothing to set up. For a server with real users, you will probably want Postgres.

You choose by passing a driver, the piece that connects Whorl to one kind of database. The rest
of your code stays the same, so you can start with a file and move later.

| Driver           | From                      | Use it for                                        |
| ---------------- | ------------------------- | ------------------------------------------------- |
| `SqliteDriver`   | `@rharvey/whorl/sqlite`   | Development, tests, and an app with one server    |
| `PostgresDriver` | `@rharvey/whorl-postgres` | Several servers, or data you already keep there   |
| `MemoryDriver`   | `@rharvey/whorl/memory`   | Fast tests. Everything is gone when the test ends |

One rule matters whichever you choose: **the database holds the only copy of your
conversations.** The chat history, the costs and the audit trail can all be worked out again from
it. Nothing can work it out again from them. So back it up, and never delete it to get past an
error. When a new version of Whorl changes the tables, it upgrades an old database in place the
first time it opens it.

This page covers the SQLite file, moving to more than one server, and what to know before you
connect a database Whorl has no driver for. [Postgres](./postgres.md) has a page of its own.

## The SQLite file

`SqliteDriver` keeps every conversation in one file, `data/whorl.db` unless you name another. It
uses the SQLite that comes with Node.js 24, so there is nothing to install. Each save waits for
the disk, so a power cut can't lose something Whorl reported as saved.

Two limits come with a single file. If the file is damaged, every conversation in it is lost. And
each save briefly blocks the whole server, which limits how many people one server can handle.

An older version of Whorl refuses to open a file that a newer version has upgraded, because it
can't know what changed.

## Growing past one server

When one server isn't enough:

1. **Move to Postgres.** Pass a `PostgresDriver` to `createHttpHost`. Servers hear about each
   other's saves through Postgres itself, so you need no message queue.
2. **Send each conversation to the same server.** Set your load balancer to route
   `/conversations/:id/*` by the conversation's id.

The second step is for speed, and Whorl stays correct without it. It matters for two reasons:

- **Text appears as it is written only on the server that runs the turn.** A viewer connected to
  another server sees the finished answer when it is saved.
- **Only one server at a time can write to a conversation.** If requests for one conversation
  bounce between servers, they keep taking it over from each other, and each change costs time.

During a deploy, a conversation may still reach two servers at once. The newer one takes over, and
the older one's next write is refused, so the two can never mix up the log. The request that lost
is tried once more, and then answers 503 so the client can try again.

If you already run a message service, `createHttpHost` takes a `notifier`, which tells other
servers about new entries, and a `bus`, which carries streamed text between them. Whorl ships only
versions that work inside one process.

## Connecting another database

Implement [`StorageDriver`](./reference/api/@rharvey/whorl/log.md#storagedriver). The API reference
explains every method. Then run the tests in `@rharvey/whorl-testing` against it. They include
crashes in the middle of a write, and a second writer taking over from the first.

No test can prove the one thing Whorl relies on most: that a write is really on the disk when
`append` returns. If your driver returns sooner, it passes every test and loses data in a power
cut. Use a database, never a message broker such as Kafka
([record 0022](./decisions/0022-the-log-is-stored-in-a-database-not-a-broker.md)).

## Open issues

- A full `NOTIFY` queue behind a stalled listener
  ([#48](https://github.com/rrharvey/whorl/issues/48))
