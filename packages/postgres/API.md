# @rrharvey/whorl-postgres API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-postgres.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- class `PostgresDriver`: A storage driver that keeps the log in Postgres, so several processes can share it.
- type `PostgresDriverOptions`: Where the driver finds its database.
- function `saveCheckpointWith(queryable: Pick<PoolClient, "query">, schema: string, reader: string, stream: StreamId, seq: number): Promise<void>`: Saves a reader's position through `queryable`, which may be the pool or a connection inside an open transaction.
- const `SCHEMA_VERSION: 1`: Bumped whenever the tables below change shape, together with a new entry in the driver's migrations that moves a schema from the old shape to the new one.

## @rrharvey/whorl-postgres/stores

Stable. Imported from `@rrharvey/whorl-postgres/stores`. The [reference page](../../docs/reference/api/@rrharvey/whorl-postgres/stores.md) has the full comments.

- type `AuditQuery`: Filters for reading audit records back from a PostgresAuditStore.
- interface `EvalQuery`: Which score rows to read from the Postgres eval store.
- type `MetricsQuery`: Which metrics rows to read from the Postgres metrics store.
- class `PostgresAuditStore`: Keeps audit records in a Postgres database.
- class `PostgresDatasetStore`: A dataset store that keeps eval datasets in Postgres.
- class `PostgresEvalStore`: The eval store on Postgres.
- class `PostgresExecutionStore`: An execution store that keeps eval executions in Postgres.
- class `PostgresExperimentStore`: An experiment store that keeps eval experiments in Postgres.
- class `PostgresHostRecordStore`: A host record store that keeps the records a host writes beside its runs in Postgres.
- class `PostgresMetricsStore`: The metrics store on Postgres.
- const `STORE_SCHEMA_VERSION: 1`: Bumped whenever the tables below change shape, together with a new entry in the store migrations that moves the tables from the old shape to the new one.
