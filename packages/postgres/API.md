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
