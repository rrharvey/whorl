/**
 * Where the Postgres server is, and a schema of its own for each case.
 *
 * The tests need a real server, so they run only when `WHORL_POSTGRES_URL`
 * names one. `pnpm test:postgres` starts a throwaway container and sets it.
 * Without it they are skipped, so `pnpm check` passes on a machine with no
 * Docker and no Postgres.
 */

import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { afterAll } from 'vitest'

/** The server to test against, or `undefined` to skip every Postgres test. */
export const POSTGRES_URL = process.env['WHORL_POSTGRES_URL'] || undefined

/** The server URL, for code that only runs once the skip has been decided. */
export function postgresUrl(): string {
  if (POSTGRES_URL === undefined) throw new Error('WHORL_POSTGRES_URL is not set')
  return POSTGRES_URL
}

const created: string[] = []

/** A schema name nothing else has used, so a case starts from empty tables. */
export function freshSchema(): string {
  const name = `whorl_test_${randomBytes(6).toString('hex')}`
  created.push(name)
  return name
}

/**
 * Drops every schema this file handed out, once its cases have finished.
 *
 * Call it at the top level of a test file. A developer can point
 * `WHORL_POSTGRES_URL` at a server they keep, and that one should not fill up
 * with test schemas.
 */
export function dropSchemasAfterAll(): void {
  afterAll(async () => {
    if (POSTGRES_URL === undefined || created.length === 0) return
    const client = new Client({ connectionString: POSTGRES_URL })
    await client.connect()
    try {
      for (const name of created.splice(0)) {
        // One at a time: they share one connection.
        // oxlint-disable-next-line eslint/no-await-in-loop
        await client.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`)
      }
    } finally {
      await client.end()
    }
  })
}
