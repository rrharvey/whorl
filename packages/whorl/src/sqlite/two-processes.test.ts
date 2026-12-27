import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { conversationId, tenantId } from '../events/index.js'
import type { StreamId } from '../log/stream.js'
import { SqliteDriver } from './driver.js'

// An app and `whorl-dev` often have one file open at the same time. A worker
// thread with its own connection stands in for the other process, because
// SQLite locks one connection against another in the same way.

const STREAM: StreamId = {
  scope: 'conversation',
  tenantId: tenantId('notes-app'),
  conversationId: conversationId('conv_1'),
}

const HOLD_MS = 200

let dir: string
let path: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'whorl-two-processes-'))
  path = join(dir, 'whorl.db')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Locks the file from another connection, which lets go after `HOLD_MS`. */
async function lockElsewhere(): Promise<{ readonly released: Promise<unknown> }> {
  const worker = new Worker(
    `const { parentPort, workerData } = require('node:worker_threads')
     const { DatabaseSync } = require('node:sqlite')
     const database = new DatabaseSync(workerData.path)
     database.exec('BEGIN IMMEDIATE')
     database.exec('CREATE TABLE IF NOT EXISTS other (id INTEGER)')
     parentPort.postMessage('locked')
     setTimeout(() => { database.exec('COMMIT'); database.close() }, workerData.holdMs)`,
    { eval: true, workerData: { path, holdMs: HOLD_MS } },
  )
  const released = once(worker, 'exit')
  await once(worker, 'message')
  return { released }
}

describe('a SQLite file another process has locked', () => {
  it('waits to open a file the other process is still creating', async () => {
    const { released } = await lockElsewhere()
    const driver = new SqliteDriver({ path })
    expect(await driver.listTenants()).toStrictEqual([])
    await driver.close()
    await released
  })

  it('waits to write while the other process is writing', async () => {
    const driver = new SqliteDriver({ path })
    const { handle } = await driver.open(STREAM)
    const { released } = await lockElsewhere()
    await handle.append([{ seq: 1, bytes: new TextEncoder().encode('{"type":"note"}') }])
    expect(await driver.listTenants()).toStrictEqual([STREAM.tenantId])
    await handle.close()
    await driver.close()
    await released
  })
})
