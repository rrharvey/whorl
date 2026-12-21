/**
 * `whorl-dev` closes requests a dead process left open, the first time it
 * takes a conversation's writer.
 */

import { openConversation } from '@rharvey/whorl/conversation'
import { conversationId, principalId, runId, tenantId, traceId } from '@rharvey/whorl/events'
import type { ConversationScope } from '@rharvey/whorl/log'
import { readStream } from '@rharvey/whorl/run'
import { openRun } from '@rharvey/whorl/run/advanced'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { ConversationWriters } from './send.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_restart'),
}
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const PRINCIPAL = principalId('usr_1')
const RUN = runId('run_died')

const opened: SqliteDriver[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((driver) => driver.close()))
})

describe('opening a conversation writer', () => {
  it('ends a run an earlier process left open before handing the writer out', async () => {
    const driver = new SqliteDriver({ path: ':memory:' })
    opened.push(driver)

    // The earlier process: its request reached disk, and then it died.
    const dead = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    const run = await openRun(
      driver,
      dead,
      { traceId: traceId('trace_1'), initiator: 'system', principal: PRINCIPAL },
      { runId: RUN },
    )
    run.stage('run.started', { runKind: 'conversation' })
    run.stage('step.started', { stepIndex: 0 })
    run.stage('model.request.started', { providerId: 'fake', model: 'fake-1', renderedBytes: 9 })
    await run.flushThrough(run.bufferedSeq)

    const writers = new ConversationWriters(driver, SECRET_HASH_KEY)
    try {
      await writers.writer(SCOPE, PRINCIPAL)
      const events = await readStream(driver, { scope: 'run', ...SCOPE, runId: RUN })
      expect(events.map((event) => event.type).slice(-4)).toStrictEqual([
        'run.recovered',
        'model.request.abandoned',
        'step.failed',
        'run.failed',
      ])
    } finally {
      await writers.close()
    }
  })
})
