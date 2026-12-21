# @rharvey/whorl-postgres

A Postgres storage driver for [Whorl](https://www.npmjs.com/package/@rharvey/whorl). Use it
when several processes must share one log, or when you want the log in the same database as
the rest of your app. It passes the same conformance kit as the built-in SQLite driver.

```sh
pnpm add @rharvey/whorl @rharvey/whorl-postgres
```

```ts partial
import { PostgresDriver } from '@rharvey/whorl-postgres'

const driver = await PostgresDriver.connect({
  connectionString: process.env.DATABASE_URL ?? 'postgres://localhost:5432/whorl',
})
```

`connect` creates the schema if it is missing and migrates one an older release wrote.
`@rharvey/whorl-postgres/stores` holds the Postgres audit, metrics and eval stores.
[The Postgres page](https://github.com/rrharvey/whorl/blob/main/docs/postgres.md) covers setup and operation, and the
[API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/@rharvey/whorl-postgres.md) lists every export.
Released together with the other Whorl packages under one version. MIT License.
