/**
 * The process `runCrashConformance` kills.
 *
 * It opens a driver through the module it is handed, writes events one at a
 * time, saves a reader's checkpoint after each, and kills itself with SIGKILL
 * partway through. No close, no flush, and no exit handler run. The parent then
 * opens the same storage and checks what survived.
 *
 * Arguments, in order: the driver module's path, the storage location, the
 * event count to kill after, and the run stream's tenant, conversation and run
 * ids.
 */

import { pathToFileURL } from 'node:url'
import { conversationId, runId, tenantId } from '@rrharvey/whorl/events'
import { type StorageDriver, type StreamId } from '@rrharvey/whorl/log'
import { openWriter } from '@rrharvey/whorl/log/advanced'

type OpenDriver = (location: string) => StorageDriver | Promise<StorageDriver>

/** The module's default export, checked only as far as being callable. */
function isOpenDriver(value: unknown): value is OpenDriver {
  return typeof value === 'function'
}

const [modulePath, location, killAfter, tenant, conversation, run] = process.argv.slice(2)
if (
  modulePath === undefined ||
  location === undefined ||
  killAfter === undefined ||
  tenant === undefined ||
  conversation === undefined ||
  run === undefined
) {
  throw new Error(
    'usage: crash-child <driver module> <location> <kill after> <tenant> <conversation> <run>',
  )
}

const loaded: unknown = await import(pathToFileURL(modulePath).href)
const open: unknown =
  typeof loaded === 'object' && loaded !== null && 'default' in loaded ? loaded.default : undefined
if (!isOpenDriver(open)) {
  throw new Error(`${modulePath} has no default export that opens a driver`)
}

const driver = await open(location)
const stream: StreamId = {
  scope: 'run',
  tenantId: tenantId(tenant),
  conversationId: conversationId(conversation),
  runId: runId(run),
}
const writer = await openWriter(driver, stream)

for (let n = 1; n <= 20; n += 1) {
  // Strictly in order: each event, then the checkpoint that claims it.
  // oxlint-disable-next-line eslint/no-await-in-loop
  await writer.appendDurable(new TextEncoder().encode(`event-${n}`))
  // A reader folding along behind the writer, saving its place only after the
  // record it just folded is durable. That order is what the crash checks.
  // oxlint-disable-next-line eslint/no-await-in-loop
  await driver.saveCheckpoint('audit', stream, n)
  if (n === Number(killAfter)) {
    // The hardest stop available.
    process.kill(process.pid, 'SIGKILL')
  }
}
