# @rrharvey/whorl-postgres API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-postgres.md) has the full comments.

- const `DEFAULT_SCHEMA: "whorl"`: Where the tables go when the host does not name a schema.
- class `PostgresDriver`: Where the log lives.
- type `PostgresDriverOptions`: Where the driver finds its database.
- function `saveCheckpointWith(queryable: Pick<PoolClient, "query">, schema: string, reader: string, stream: StreamId, seq: number): Promise<void>`: Saves a reader's position through `queryable`, which may be the pool or a connection inside an open transaction.
- const `SCHEMA_VERSION: 1`: Bumped whenever the tables below change shape.

## @rrharvey/whorl-postgres/stores

Imported from `@rrharvey/whorl-postgres/stores`. The [reference page](../../docs/reference/api/@rrharvey/whorl-postgres/stores.md) has the full comments.

- type `AuditQuery`: Filters for reading audit records back from a PostgresAuditStore.
- interface `EvalQuery`: Which score rows to read from the Postgres eval store.
- type `MetricsQuery`: Which metrics rows to read from the Postgres metrics store.
- class `PostgresAuditStore`: Keeps audit records in a Postgres database.
- class `PostgresDatasetStore`: Where datasets, their cases and the cases' copied content are kept.
- class `PostgresEvalStore`: The eval store on Postgres.
- class `PostgresExecutionStore`: Where executions go.
- class `PostgresExperimentStore`: Where experiment declarations and their executions are kept.
- class `PostgresHostRecordStore`: Where a recorder keeps its rows.
- class `PostgresMetricsStore`: The metrics store on Postgres.
- const `STORE_SCHEMA_VERSION: 1`: Bumped whenever the tables below change shape.
