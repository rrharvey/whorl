# @rrharvey/whorl-sqlite-stores API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-sqlite-stores.md) has the full comments.

- interface `AuditQuery`: Filters for reading audit records back from a SqliteAuditStore.
- interface `EvalQuery`: Filters for reading scores back from a SqliteEvalStore.
- interface `MetricsQuery`: Filters for reading metrics rows back from a SqliteMetricsStore.
- class `SqliteAuditStore`: Keeps audit records in a SQLite database.
- class `SqliteDatasetStore`: Where datasets, their cases and the cases' copied content are kept.
- class `SqliteEvalStore`: Keeps eval scores in a SQLite database.
- class `SqliteExecutionStore`: Where executions go.
- class `SqliteExperimentStore`: Where experiment declarations and their executions are kept.
- class `SqliteHostRecordStore`: Where a recorder keeps its rows.
- class `SqliteMetricsStore`: Keeps metrics rows in a SQLite database.
- const `STORE_SCHEMA_VERSION: 1`: Bumped whenever the tables below change shape.
