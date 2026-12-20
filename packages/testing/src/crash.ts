/**
 * Crash injection: kill a process mid-write, then check what survived.
 *
 * The property under test is the durable-log invariant. The log in storage is
 * always a gapless prefix of the event sequence, and no record is durable while
 * an earlier one is not. A crash may lose the tail. It may never leave a hole.
 *
 * This needs a real process death, so it is a suite of its own beside
 * {@link runDriverConformance}. A driver that keeps nothing past its process,
 * like the in-memory one, has nothing to run it against.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { conversationId, runId, tenantId } from '@rrharvey/whorl/events'
import { type StorageDriver, type StreamId } from '@rrharvey/whorl/log'
import { openWriter } from '@rrharvey/whorl/log/advanced'
import { describe, expect, it } from 'vitest'

/**
 * What the crash suite needs to know about a driver.
 *
 * @stable
 */
export interface CrashTarget {
  /**
   * The absolute path of a module the child process imports. Its default
   * export takes a location and returns a driver over it.
   *
   * Node runs the file directly, with no build step and no test runner, so it
   * must be JavaScript, or TypeScript that Node can strip, and it must import
   * only what Node can resolve on its own. Importing the driver package's
   * built `dist` satisfies both.
   */
  readonly module: string
  /**
   * Fresh storage, named by a string the child can take on its command line:
   * a file path, or a schema name.
   */
  location(): string | Promise<string>
  /** Opens a driver over `location` in this process, to inspect what the child left. */
  open(location: string): StorageDriver | Promise<StorageDriver>
}

const STREAM = {
  scope: 'run',
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
  runId: runId('run_1'),
} as const satisfies StreamId

/** The child kills itself after this many events, of the twenty it would write. */
const KILL_AFTER = 7

/** Long enough for a child that has to reach a database over the network. */
const CHILD_TIMEOUT_MS = 60_000

/**
 * Registers the crash suite. Call it inside a test file.
 *
 * The child imports built packages, the kit's own and the driver's, so the
 * workspace has to be built first, which `pnpm check` does before it runs
 * tests.
 *
 * @stable
 */
export function runCrashConformance(name: string, target: CrashTarget): void {
  describe(`${name} — a process killed mid-write`, () => {
    it('leaves a gapless prefix behind', async () => {
      // A failure and not a skip. This is the one test where a subtle bug
      // breaks everything downstream silently, so it must never disappear
      // quietly on a fresh clone where `pnpm test` ran before `pnpm build`.
      const child = fileURLToPath(new URL('crash-child.js', import.meta.url))
      for (const needed of [child, target.module]) {
        if (!existsSync(needed)) {
          throw new Error(`the crash test needs ${needed}. Run \`pnpm build\`.`)
        }
      }

      const location = await target.location()
      const result = spawnSync(
        process.execPath,
        [
          child,
          target.module,
          location,
          String(KILL_AFTER),
          STREAM.tenantId,
          STREAM.conversationId,
          STREAM.runId,
        ],
        { encoding: 'utf8', timeout: CHILD_TIMEOUT_MS },
      )
      // SIGKILL, not a clean exit. If the child failed some other way, its
      // stderr is what says so.
      if (result.signal !== 'SIGKILL') {
        throw new Error(
          `child did not reach the kill: status=${result.status} signal=${result.signal}\n${result.stderr}`,
        )
      }

      const driver = await target.open(location)
      try {
        const survived = await driver.read(STREAM, 1, 100)
        const seqs = survived.map((record) => record.seq)

        // Everything the child flushed before the kill is here, in order, with
        // nothing missing in the middle.
        expect(seqs).toStrictEqual(Array.from({ length: seqs.length }, (_, i) => i + 1))
        expect(seqs.length).toBeGreaterThanOrEqual(KILL_AFTER)

        // A checkpoint that survives a crash claiming more than the log holds
        // is the dangerous failure. Deletion destroys records once every
        // reader has passed them, so an optimistic checkpoint destroys data
        // nobody read.
        const checkpoint = await driver.loadCheckpoint('audit', STREAM)
        expect(checkpoint).toBeGreaterThanOrEqual(KILL_AFTER)
        expect(checkpoint).toBeLessThanOrEqual(seqs.length)

        // And a resumed writer picks up exactly where the durable tail ends.
        const resumed = await openWriter(driver, STREAM)
        expect(resumed.durableSeq).toBe(seqs.length)
        expect(resumed.append(new TextEncoder().encode('after'))).toBe(seqs.length + 1)
      } finally {
        await driver.close()
      }
    })
  })
}
