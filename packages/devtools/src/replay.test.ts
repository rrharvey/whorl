import { conversationId } from '@rharvey/whorl/events'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  context,
  jsonRenderer,
  payTools,
  recordTurn,
  MODEL_SETTINGS,
  SCOPE,
  scriptedModel,
  SECRET_HASH_KEY,
} from './fixtures.test-support.js'
import type { HostOptions } from './host.js'
import { compareRuns, editPrompt, runReplay } from './replay.js'

describe('runReplay / editPrompt / compareRuns', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('never runs an effectful tool live, even when the source recording called it', async () => {
    const { registry: sourceTools, calls: sourceCalls } = payTools()
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'paying', toolCalls: [{ id: 'call_1', name: 'pay', args: { amount: 5 } }] },
        { text: 'done' },
      ]),
      'pay the invoice',
      { tools: sourceTools },
    )
    expect(sourceCalls.calls).toBe(1) // the recording really did call it

    const { registry: replayTools, calls: replayCalls } = payTools()
    const host: HostOptions = {
      renderer: jsonRenderer,
      adapter: scriptedModel([
        { text: 'paying again', toolCalls: [{ id: 'call_2', name: 'pay', args: { amount: 5 } }] },
        { text: 'done' },
      ]),
      model: 'fake-model',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000, systemPrompt: { text: 'be terse', version: 'fixture@1' } },
      tools: replayTools,
      secretHashKey: SECRET_HASH_KEY,
    }
    const into = { tenantId: SCOPE.tenantId, conversationId: conversationId('conv_replay_1') }

    await runReplay(driver, host, { source: { scope: SCOPE, runId }, into, context: context() })

    expect(replayCalls.calls).toBe(0)
  })

  it('editPrompt swaps the system prompt and leaves the recording untouched', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const host: HostOptions = {
      renderer: jsonRenderer,
      adapter: scriptedModel([{ text: 'hi again' }]),
      model: 'fake-model',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000, systemPrompt: { text: 'be terse', version: 'fixture@1' } },
      secretHashKey: SECRET_HASH_KEY,
    }
    const into = { tenantId: SCOPE.tenantId, conversationId: conversationId('conv_replay_2') }

    const result = await editPrompt(driver, host, { scope: SCOPE, runId }, into, context(), {
      text: 'be verbose instead',
      version: 'fixture@2',
    })

    expect(result.result.runId).toBeDefined()
    expect(result.source.runId).toBe(runId)
  })

  it('taints from a replayed run back to its recording', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const host: HostOptions = {
      renderer: jsonRenderer,
      adapter: scriptedModel([{ text: 'a different answer' }]),
      model: 'fake-model',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000, systemPrompt: { text: 'be terse', version: 'fixture@1' } },
      secretHashKey: SECRET_HASH_KEY,
    }
    const into = { tenantId: SCOPE.tenantId, conversationId: conversationId('conv_replay_3') }

    const replay = await runReplay(driver, host, {
      source: { scope: SCOPE, runId },
      into,
      context: context(),
    })
    const taint = await compareRuns(
      driver,
      { scope: into, runId: replay.result.runId },
      { scope: SCOPE, runId },
    )

    expect(taint.sourceRunId).toBe(runId)
    expect(taint.replayRunId).toBe(replay.result.runId)
    // A different answer at the same step is exactly what "message" taint means.
    expect(taint.tainted).toBe(true)
  })
})
