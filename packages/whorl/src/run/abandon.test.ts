/**
 * Kill the process while a model request is in flight, then recover.
 *
 * A request is spend: the provider may bill it whether or not anyone is left
 * to read the answer. So the claim tested here has two halves. The request has
 * to be on disk before it goes out, or no one can ever know it was made. And a
 * restart has to close it with an event of its own, so the metrics projection
 * can count it as a pure reading of the log.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openConversation, type ConversationWriter } from '../conversation/index.js'
import {
  conversationId,
  principalId,
  runId as toRunId,
  stepId,
  tenantId,
  traceId,
  type RunId,
} from '../events/index.js'
import {
  StaleEpochError,
  type ConversationScope,
  type StorageDriver,
  type StreamId,
} from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REQUEST_ABANDONED } from './abandon.js'
import { readStream } from './read.js'
import { recoverRuns } from './recover.js'
import { reconcile } from './resume.js'
import { openRun, type RunWriter } from './writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_abandon'),
}
const RUN = toRunId('run_abandon')
const RUN_STREAM: StreamId = { scope: 'run', ...SCOPE, runId: RUN }
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const CONTEXT = {
  traceId: traceId('trace_recovery'),
  initiator: 'system' as const,
  principal: principalId('svc_recovery'),
}

const here = fileURLToPath(new URL('.', import.meta.url))
const runDist = join(here, '..', '..', 'dist', 'run', 'index.js')

/** Plain JavaScript importing built packages, for the reason `crash.test.ts` gives. */
const CHILD = `
import { openConversation } from '@rharvey/whorl/conversation'
import { inlineText, runTurn } from '@rharvey/whorl/run'
import { SqliteDriver } from '@rharvey/whorl/sqlite'

const [path] = process.argv.slice(2)
const scope = ${JSON.stringify(SCOPE)}
const store = new SqliteDriver({ path })
const conversation = await openConversation(store, scope, {
  secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
})
const context = { traceId: 'trace_crash', initiator: 'user', principal: 'usr_1' }
await conversation.appendMessage({
  ...context,
  expectedHeadNodeId: undefined,
  role: 'user',
  parts: [inlineText('go')],
})

await runTurn({
  driver: store,
  conversation,
  context: { ...context, initiator: 'system' },
  renderer: {
    providerId: 'fake',
    version: 'fake/json@1',
    render: (input) => ({
      providerId: 'fake',
      model: input.model,
      rendererVersion: 'fake/json@1',
      body: new TextEncoder().encode(JSON.stringify(input.blocks.length)),
      modelSettings: input.modelSettings,
    }),
  },
  adapter: {
    providerId: 'fake',
    // The request is out and the provider is working on it. No close, no
    // flush, no exit handler: the hardest stop available.
    send: () => process.kill(process.pid, 'SIGKILL'),
  },
  model: 'fake-1',
  modelSettings: { maxOutputTokens: 16 },
  assembly: { budgetLimit: 100000 },
  runId: ${JSON.stringify(RUN)},
})
`

describe('a process killed while a model request is in flight', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'whorl-request-crash-'))
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  /** Runs the child to its own death and hands back the database it left. */
  function crash(): string {
    if (!existsSync(runDist)) {
      throw new Error(`this test needs the workspace built: no ${runDist}. Run \`pnpm build\`.`)
    }
    const path = join(directory, 'whorl.db')
    const script = join(here, '..', '..', `.request-crash-child-${process.pid}.mjs`)
    writeFileSync(script, CHILD)
    let child
    try {
      child = spawnSync(process.execPath, [script, path], { cwd: here, encoding: 'utf8' })
    } finally {
      rmSync(script, { force: true })
    }
    if (child.signal !== 'SIGKILL') {
      throw new Error(`child did not reach the kill: signal=${child.signal}\n${child.stderr}`)
    }
    return path
  }

  it('leaves the request on disk, where recovery finds it and closes it', async () => {
    const path = crash()
    const driver = new SqliteDriver({ path })
    try {
      // The request reached disk before it went out.
      const before = await readStream(driver, RUN_STREAM)
      expect(before.at(-1)?.type).toBe('model.request.started')
      expect(reconcile(RUN, before).finished).toBe(false)

      // The restarted process holds the conversation's writer now.
      const conversation = await openConversation(driver, SCOPE, {
        secretHashKey: SECRET_HASH_KEY,
      })
      const recovered = await recoverRuns({ driver, conversation, context: CONTEXT })
      expect(recovered).toHaveLength(1)
      expect(recovered[0]).toMatchObject({ runId: RUN, action: 'ended', calls: [] })
      expect(recovered[0]?.abandoned).toMatchObject({
        runId: RUN,
        stepIndex: 0,
        requestEventId: before.at(-1)?.id,
        providerId: 'fake',
        model: 'fake-1',
      })

      const after = await readStream(driver, RUN_STREAM)
      expect(after.slice(before.length).map((event) => event.type)).toStrictEqual([
        'run.recovered',
        'model.request.abandoned',
        'step.failed',
        'run.failed',
      ])
      const marker = after[before.length]
      expect(marker?.causedBy).toBe(before.at(-1)?.id)
      expect(marker?.payload).toStrictEqual({ action: 'ended', stepIndex: 0, calls: [] })
      const abandoned = after[before.length + 1]
      expect(abandoned?.initiator).toBe('system')
      expect(abandoned?.payload).toMatchObject({ code: REQUEST_ABANDONED })
      expect(after.at(-1)?.payload).toMatchObject({ code: REQUEST_ABANDONED })
      expect(reconcile(RUN, after).finished).toBe(true)

      // Once closed it is not found again, so a host may run recovery on every
      // start without writing anything twice.
      expect(await recoverRuns({ driver, conversation, context: CONTEXT })).toStrictEqual([])
      expect(await readStream(driver, RUN_STREAM)).toHaveLength(after.length)
      await conversation.close()
    } finally {
      await driver.close()
    }
  })
})

describe('recovering a run with a request left open', () => {
  let driver: StorageDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  /**
   * A run stream holding these events, flushed, with its handle left open the
   * way a crash leaves it. Hands back that handle.
   */
  async function crashedRun(
    write: (run: RunWriter) => void,
    options: { readonly parentRunId?: RunId } = {},
  ): Promise<RunWriter> {
    const dead = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    const run = await openRun(
      driver,
      dead,
      CONTEXT,
      options.parentRunId === undefined ? { runId: RUN } : { parentRunId: options.parentRunId },
    )
    write(run)
    await run.flushThrough(run.bufferedSeq)
    return run
  }

  /** The conversation writer a restarted process opens, which takes over from the dead one. */
  function restarted(): Promise<ConversationWriter> {
    return openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
  }

  it('ends a run whose request was answered without calling it abandoned', async () => {
    await crashedRun((run) => {
      run.stage('run.started', { runKind: 'conversation' })
      run.stage('model.request.started', { providerId: 'fake', model: 'fake-1', renderedBytes: 9 })
      run.stage('model.response.completed', {
        stopReason: 'end',
        usage: { normalized: { inputTokens: 1, outputTokens: 1 }, provider: {} },
        deltaCount: 1,
      })
    })
    const [recovered] = await recoverRuns({
      driver,
      conversation: await restarted(),
      context: CONTEXT,
    })
    expect(recovered).toMatchObject({ runId: RUN, action: 'ended' })
    expect(recovered?.abandoned).toBeUndefined()
    const events = await readStream(driver, RUN_STREAM)
    expect(events.map((event) => event.type)).not.toContain('model.request.abandoned')
    expect(events.at(-1)?.payload).toMatchObject({ code: 'process-ended' })
  })

  it('skips a run that ended, whatever it left open', async () => {
    await crashedRun((run) => {
      run.stage('run.started', { runKind: 'conversation' })
      run.stage('model.request.started', { providerId: 'fake', model: 'fake-1', renderedBytes: 9 })
      run.stage('run.failed', { code: 'something', message: 'it ended' })
    })
    expect(
      await recoverRuns({ driver, conversation: await restarted(), context: CONTEXT }),
    ).toStrictEqual([])
  })

  it('finds a sub-run’s request and keeps its parent on what it writes', async () => {
    const parent = toRunId('run_parent')
    const child = await crashedRun(
      (run) => {
        run.stage('run.started', { runKind: 'conversation' })
        run.stage('step.started', { stepIndex: 0 }, { stepId: stepId('step_judge') })
        run.stage(
          'model.request.started',
          { providerId: 'judge', model: 'judge-1', renderedBytes: 3 },
          { stepId: stepId('step_judge') },
        )
      },
      { parentRunId: parent },
    )

    const [found] = await recoverRuns({ driver, conversation: await restarted(), context: CONTEXT })
    expect(found).toMatchObject({ runId: child.runId, parentRunId: parent, action: 'ended' })
    expect(found?.abandoned).toMatchObject({ parentRunId: parent, stepId: 'step_judge' })

    const events = await readStream(driver, { scope: 'run', ...SCOPE, runId: child.runId })
    expect(events.slice(-4).map((event) => event.type)).toStrictEqual([
      'run.recovered',
      'model.request.abandoned',
      'step.failed',
      'run.failed',
    ])
    expect(events.slice(-4).every((event) => event.parentRunId === parent)).toBe(true)
    expect(events.at(-3)?.stepId).toBe('step_judge')
    expect(events.at(-2)?.stepId).toBe('step_judge')
    // A sub-run writes no conversation-stream marker. The run it belongs to is
    // the one a client follows.
    const markers = (await readStream(driver, { scope: 'conversation', ...SCOPE })).filter(
      (event) => event.type === 'run.status.changed',
    )
    expect(markers).toStrictEqual([])
  })

  it('takes over the run’s stream, so a process that was only stalled cannot write again', async () => {
    const stalled = await crashedRun((run) => {
      run.stage('run.started', { runKind: 'conversation' })
      run.stage('model.request.started', { providerId: 'fake', model: 'fake-1', renderedBytes: 9 })
    })

    await recoverRuns({ driver, conversation: await restarted(), context: CONTEXT })

    // The stalled process wakes up with its answer, and its write is rejected.
    const late = stalled.stage('model.response.completed', {
      stopReason: 'end',
      usage: { normalized: { inputTokens: 1, outputTokens: 1 }, provider: {} },
      deltaCount: 0,
    })
    await expect(stalled.flushThrough(late.seq)).rejects.toBeInstanceOf(StaleEpochError)
  })

  it('writes the conversation-stream marker for a top-level run', async () => {
    await crashedRun((run) => {
      run.stage('run.started', { runKind: 'conversation' })
      run.stage('model.request.started', { providerId: 'fake', model: 'fake-1', renderedBytes: 9 })
    })
    await recoverRuns({ driver, conversation: await restarted(), context: CONTEXT })
    const markers = (await readStream(driver, { scope: 'conversation', ...SCOPE })).filter(
      (event) => event.type === 'run.status.changed',
    )
    expect(markers.at(-1)?.payload).toStrictEqual({ runId: RUN, status: 'finished' })
  })
})
