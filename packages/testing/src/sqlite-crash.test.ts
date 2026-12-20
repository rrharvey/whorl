/**
 * Crash injection: kill the process mid-write, then check what survived.
 *
 * The property under test is the durable-log invariant. The log on disk is
 * always a gapless prefix of the event sequence, and no record is durable while
 * an earlier one is not. A crash may lose the tail. It may never leave a hole.
 *
 * The kill itself is the kit's `runCrashConformance`, the same suite every
 * driver whose storage outlives a process runs. This file hands it a fresh file
 * per case. The batch test below stays here, because how a duplicate `seq` is
 * refused is this driver's own business.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
// Through the built package, because the kit starts its child script from
// beside its own file, and only the build has that script as JavaScript.
import { runCrashConformance } from '@rrharvey/whorl-testing'
import { conversationId, runId, tenantId } from '@rrharvey/whorl/events'
import type { StreamId } from '@rrharvey/whorl/log'
import { afterAll, describe, expect, it } from 'vitest'
import { SqliteDriver } from '@rrharvey/whorl/sqlite'

const STREAM: StreamId = {
  scope: 'run',
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
  runId: runId('run_1'),
}

const directories: string[] = []

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true })
})

runCrashConformance('node:sqlite', {
  module: fileURLToPath(new URL('crash-target.test-support.ts', import.meta.url)),
  location: () => {
    const directory = mkdtempSync(join(tmpdir(), 'whorl-crash-'))
    directories.push(directory)
    return join(directory, 'whorl.db')
  },
  open: (path) => new SqliteDriver({ path }),
})

describe('a batch that fails partway', () => {
  it('writes none of it', async () => {
    // One transaction per batch is what makes a crash lose the tail rather
    // than punch a hole, so a failed batch has to leave nothing behind.
    const driver = new SqliteDriver({ path: ':memory:' })
    try {
      const opened = await driver.open(STREAM)
      await opened.handle.append([{ seq: 1, bytes: new Uint8Array([1]) }])

      await expect(
        opened.handle.append([
          { seq: 2, bytes: new Uint8Array([2]) },
          { seq: 1, bytes: new Uint8Array([9]) }, // duplicate, rejected by the primary key
          { seq: 3, bytes: new Uint8Array([3]) },
        ]),
      ).rejects.toThrow(/UNIQUE|PRIMARY KEY|constraint/i)

      expect((await driver.read(STREAM, 1, 100)).map((r) => r.seq)).toStrictEqual([1])
    } finally {
      await driver.close()
    }
  })
})
