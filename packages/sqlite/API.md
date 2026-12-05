# @rrharvey/whorl-sqlite API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-sqlite.md) has the full comments.

- const `DEFAULT_DATABASE_PATH: "data/whorl.db"`: Where a host's log lives unless it says otherwise.
- class `SqliteDriver`: Where the log lives.
- interface `SqliteDriverOptions`: Settings for SqliteDriver.
