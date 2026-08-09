/**
 * Crash injection: kill the process mid-write, then check what survived.
 *
 * The property under test is the durable-log invariant. The log on disk is
 * always a gapless prefix of the event sequence, and no record is durable while
 * an earlier one is not. A crash may lose the tail. It may never leave a hole.
 *
 * This is the one case that needs a real process death and a real file, so it
 * sits here rather than in the driver-agnostic kit.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { conversationId, runId, tenantId } from '@rharvey/whorl-events'
import { openWriter, type StreamId } from '@rharvey/whorl-log'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SqliteDriver } from './driver.js'

const STREAM: StreamId = {
  scope: 'run',
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
  runId: runId('run_1'),
}

const here = fileURLToPath(new URL('.', import.meta.url))
const logDist = join(here, '..', '..', 'log', 'dist', 'index.js')

/**
 * The child imports this package's source, which Node 24 runs by stripping
 * types. That source imports `@rharvey/whorl-log`, whose package exports point
 * at `dist`. So the workspace has to be built first, which `pnpm check` does
 * before it runs tests.
 */
const CHILD = `
import { openWriter } from '@rharvey/whorl-log'
import { SqliteDriver } from ${JSON.stringify(join(here, 'driver.ts'))}

const [path, killAfter] = process.argv.slice(2)
const driver = new SqliteDriver({ path })
const writer = await openWriter(driver, ${JSON.stringify(STREAM)})

for (let n = 1; n <= 20; n += 1) {
  await writer.appendDurable(new TextEncoder().encode('event-' + n))
  // A reader folding along behind the writer, saving its place only after the
  // record it just folded is durable. That order is what the crash checks.
  await driver.saveCheckpoint('audit', ${JSON.stringify(STREAM)}, n)
  if (n === Number(killAfter)) {
    // No close, no flush, no exit handler. The hardest stop available.
    process.kill(process.pid, 'SIGKILL')
  }
}
`

describe('a process killed mid-write', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'whorl-crash-'))
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('leaves a gapless prefix behind', async () => {
    // A failure and not a skip. This is the one test where a subtle bug breaks
    // everything downstream silently, so it must never disappear quietly on a
    // fresh clone where `pnpm test` ran before `pnpm build`.
    if (!existsSync(logDist)) {
      throw new Error(`this test needs the workspace built: no ${logDist}. Run \`pnpm build\`.`)
    }
    const path = join(directory, 'whorl.db')
    // The script lives inside the package, not in the temp directory. Node
    // resolves a bare specifier from the importing file's location, so a child
    // in /tmp would never find `@rharvey/whorl-log`.
    // Package root rather than `src`, so `tsc --build` never sees it.
    const script = join(here, '..', `.crash-child-${process.pid}.ts`)
    const { rmSync: removeScript, writeFileSync } = await import('node:fs')
    writeFileSync(script, CHILD)

    let child
    try {
      child = spawnSync(process.execPath, [script, path, '7'], {
        cwd: here,
        encoding: 'utf8',
      })
    } finally {
      removeScript(script, { force: true })
    }
    // SIGKILL, not a clean exit. If the child failed some other way, its stderr
    // is what says so.
    if (child.signal !== 'SIGKILL') {
      throw new Error(`child did not reach the kill: signal=${child.signal}\n${child.stderr}`)
    }

    const driver = new SqliteDriver({ path })
    try {
      const survived = await driver.read(STREAM, 1, 100)
      const seqs = survived.map((record) => record.seq)

      // Everything the child flushed before the kill is here, in order, with
      // nothing missing in the middle.
      expect(seqs).toStrictEqual(Array.from({ length: seqs.length }, (_, i) => i + 1))
      expect(seqs.length).toBeGreaterThanOrEqual(7)

      // A checkpoint that survives a crash claiming more than the log holds is
      // the dangerous failure. Deletion destroys records once every reader has
      // passed them, so an optimistic checkpoint destroys data nobody read.
      const checkpoint = await driver.loadCheckpoint('audit', STREAM)
      expect(checkpoint).toBeGreaterThanOrEqual(7)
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
