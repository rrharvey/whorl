import { afterEach, describe, expect, it } from 'vitest'
import { SqliteDriver } from './driver.js'

const open: SqliteDriver[] = []

afterEach(async () => {
  await Promise.all(open.splice(0).map((driver) => driver.close()))
})

/** The plan SQLite chooses for a statement, as the lines it prints. */
function planFor(driver: SqliteDriver, sql: string, ...args: string[]): string {
  const rows = driver.database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args)
  return rows.map((row) => String(row['detail'])).join('\n')
}

describe('the indexes a conversation of many streams relies on', () => {
  it('lists the streams after a cursor by range, and finds a destroyed one without reading them all', () => {
    // A conversation that takes a run stream per model call never stops growing.
    // These two questions are asked of it all the time, and each one has to be a
    // lookup. The plan, not a timing, is what says so.
    const driver = new SqliteDriver({ path: ':memory:' })
    open.push(driver)

    expect(
      planFor(
        driver,
        `SELECT tenant, conversation, run FROM streams
         WHERE tenant = ? AND conversation = ? AND destroyed = 0 AND created > ?
         ORDER BY created`,
        't',
        'c',
        '0',
      ),
    ).toContain(
      'USING INDEX streams_by_conversation_created (tenant=? AND conversation=? AND created>?)',
    )

    expect(
      planFor(
        driver,
        'SELECT 1 FROM streams WHERE tenant = ? AND conversation = ? AND destroyed = 1 LIMIT 1',
        't',
        'c',
      ),
    ).toContain('INDEX streams_destroyed')
  })
})
