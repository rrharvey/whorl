/**
 * Moving a stored schema forward when a newer Whorl opens it.
 *
 * Each driver and each family of stores numbers its tables' shape with a
 * schema version. When a release changes the shape, it bumps the number and
 * adds one migration that moves a database from the old number to the new one.
 * Opening a database runs every migration between the number it holds and the
 * number the code speaks, in order, inside one transaction. The log is the
 * only copy of a conversation, so an older database is upgraded in place,
 * never thrown away.
 */

/**
 * One step that moves a schema from `version - 1` to `version`.
 *
 * `up` runs inside the transaction that also records the new version, so a
 * step that throws leaves the database at the version it started from. A step
 * must cope with a table that was never created: stores create only the tables
 * a host opens, so an older database may lack some of them.
 *
 * @advanced
 */
export interface SchemaMigration<Connection> {
  /** The version this step produces. The first migration a schema ever gets is version 2. */
  readonly version: number
  /** What the step changes, for the error that names a failed step. */
  readonly description: string
  /** Changes the tables. */
  readonly up: (connection: Connection) => void | Promise<void>
}

/**
 * The migrations that take a database at `found` to `current`, in the order
 * they must run.
 *
 * Throws when the database was written by a newer schema than `current`,
 * because an older build cannot know what a newer one changed, and when a
 * version between the two has no migration. `where` names the database in the
 * error.
 *
 * @advanced
 */
export function migrationsToRun<Connection>(
  migrations: readonly SchemaMigration<Connection>[],
  found: number,
  current: number,
  where: string,
): readonly SchemaMigration<Connection>[] {
  if (found > current) {
    throw new Error(
      `${where} was written by schema version ${found}, which is newer than this build's ${current}. Open it with the Whorl release that wrote it, or a later one.`,
    )
  }
  const steps: SchemaMigration<Connection>[] = []
  for (let version = found + 1; version <= current; version += 1) {
    const step = migrations.find((migration) => migration.version === version)
    if (step === undefined) {
      throw new Error(
        `${where} is at schema version ${found}, and this build has no migration to version ${version}, so it cannot reach ${current}.`,
      )
    }
    steps.push(step)
  }
  return steps
}
