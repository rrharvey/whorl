# 0058. Older databases are migrated in place when they open

**Status:** accepted. Recorded on 2026-12-20, when the migration runner was added.

## Context

Both drivers and both store families numbered their tables' shape, and refused a database
written under another number. The message told the developer to delete the SQLite file or
drop the Postgres schema. That was safe while nothing was published, but the log is the
only copy of a conversation, so once a host keeps real data the remedy loses it. The README
already promised that a schema change ships with a migration.

## Decision

Each schema (the SQLite driver, the Postgres driver, and each family of stores) keeps a list
of `SchemaMigration` steps, one per version after the first. Opening a database reads its
version and runs every step between it and the current one, in order, inside one
transaction that also records the new version.

- A step that throws rolls the whole upgrade back, so the database stays at the version it
  started from.
- A database written by a newer version is refused, because an older build cannot know what
  the newer one changed.
- A gap in the list is refused instead of skipped.
- On Postgres the upgrade runs under the same advisory lock that guards table creation, so
  when several processes start together only one migrates.
- The steps run before the `CREATE TABLE IF NOT EXISTS` statements, which would leave an old
  table's shape alone.

No table has changed shape since version 1, so every list starts empty. The tests add a
made-up version 2 and open a version 1 database with it.

## Consequences

- A host upgrades Whorl and keeps its data.
- A schema change needs a migration and a test that opens the old shape, which CLAUDE.md
  asks for.
- Downgrading is not supported. A host that rolls Whorl back after an upgrade that changed
  the schema has to restore a backup.
