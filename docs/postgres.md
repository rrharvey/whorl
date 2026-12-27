# Using Postgres

<!-- covers: packages/postgres/src/** packages/postgres/src/stores/** -->

`whorl-dev` keeps conversations in a single file, which suits one person on one machine. For real
users you will probably want Postgres. It lets several servers share the same conversations, and you
may already run and back one up.

Switching takes one change: pass a `PostgresDriver` where your server takes a `driver`. Everything
else stays the same. Whorl puts its tables in a Postgres schema of their own, so they sit beside
your app's tables without mixing. It creates them the first time and upgrades them when you move to
a newer version.

There is nothing else to run. When one server saves something, the others hear about it through
Postgres itself, with no message queue.

Two things can stop it from starting, and both protect your data. It refuses a Postgres server that
is set up to say "saved" before the data is on the disk. And an older version of Whorl refuses
tables that a newer version has upgraded. The error says which it is.

This page covers connecting, keeping metrics and audit in the same database, and how much it can
take. [Storage](./storage.md) helps you choose a database, and says what else changes with more than
one server.

## Connecting

```sh
pnpm add @rharvey/whorl-postgres
```

```ts
import { PostgresDriver } from '@rharvey/whorl-postgres'

const driver = await PostgresDriver.connect({
  connectionString: process.env.DATABASE_URL ?? 'postgres://localhost:5432/whorl',
  schema: 'whorl', // the default
})
```

If you already have a `pg` pool, pass it as `pool` in place of `connectionString`. Whorl then never
closes it. The schema name may hold lowercase letters, digits and underscores.

`connect` checks that `fsync` and `synchronous_commit` are on. If your host turned either off, turn
it back on for this database or user.

**Never delete the schema to fix an error.** It holds the only copy of your conversations.

## Metrics and audit in the same database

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

Pass each store to its projection, as [Hosting](./hosting.md#metrics-audit-and-tracing) shows. The
same package has stores for evals and for [your tools' outside calls](./host-records.md). They match
the SQLite ones, so your code doesn't change when you move.

You can also read the tables with SQL, through `driver.pool` and `driver.schema`. Only read them.
Anything you change by hand can break a conversation.

## How much it can take

- **Hundreds of saves a second.** Postgres does the saves that announce themselves one at a time, so
  this is the first limit you would reach. A turn makes a handful of saves for each step.
- **One extra connection for each server,** besides the pool, to listen for news from the others.
- **If the listening connection drops,** Whorl reconnects by itself. Until then, other servers see
  new messages a little later.

## Open issues

- NOTIFY queue behind a stalled listener ([#48](https://github.com/rrharvey/whorl/issues/48))
