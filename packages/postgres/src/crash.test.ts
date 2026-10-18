/**
 * Crash injection against Postgres: kill a writer mid-write, then check what
 * survived.
 *
 * The kill is the kit's `runCrashConformance`. When the child dies its
 * connections drop, and Postgres rolls back whatever transaction was open on
 * them. So what survives is every commit that returned, which is the
 * gapless-prefix property this checks.
 */

import { fileURLToPath } from 'node:url'
import { runCrashConformance } from '@rrharvey/whorl-conformance'
import { conversationId, runId, tenantId } from '@rrharvey/whorl-events'
import type { StreamId } from '@rrharvey/whorl-log'
import { describe, expect, it } from 'vitest'
import { PostgresDriver } from './driver.js'
import {
  POSTGRES_URL,
  dropSchemasAfterAll,
  freshDriver,
  freshSchema,
  postgresUrl,
} from './postgres.test-support.js'

const STREAM: StreamId = {
  scope: 'run',
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
  runId: runId('run_1'),
}

describe.skipIf(POSTGRES_URL === undefined)('postgres', () => {
  runCrashConformance('postgres', {
    module: fileURLToPath(new URL('crash-target.test-support.ts', import.meta.url)),
    location: freshSchema,
    open: (schema) => PostgresDriver.connect({ connectionString: postgresUrl(), schema }),
  })

  describe('a batch that fails partway', () => {
    it('writes none of it', async () => {
      // One transaction per batch is what makes a crash lose the tail rather
      // than punch a hole, so a failed batch has to leave nothing behind.
      const driver = await freshDriver()
      try {
        const opened = await driver.open(STREAM)
        await opened.handle.append([{ seq: 1, bytes: new Uint8Array([1]) }])

        await expect(
          opened.handle.append([
            { seq: 2, bytes: new Uint8Array([2]) },
            { seq: 1, bytes: new Uint8Array([9]) }, // duplicate, rejected by the primary key
            { seq: 3, bytes: new Uint8Array([3]) },
          ]),
        ).rejects.toThrow(/duplicate key|unique constraint/i)

        expect((await driver.read(STREAM, 1, 100)).map((r) => r.seq)).toStrictEqual([1])
      } finally {
        await driver.close()
      }
    })
  })
})

dropSchemasAfterAll()
