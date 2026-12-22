/**
 * Kill the process between a tool's intent record and its outcome, then resume.
 *
 * This is stage 4's "done when". Everything else about tools can be checked
 * with a fake and an in-memory database; this cannot. The claim is about what
 * survives a real process death on a real file, and the only honest way to test
 * it is to cause one.
 *
 * The three cases below are the whole argument for flushing the intent
 * record to disk before running an effectful tool:
 *
 * - An effectful tool that honors the key crashes to a `retry`, under the key
 *   the log recorded, which reconciles to exactly-once.
 * - An effectful tool that does not crashes to `unknown-outcome`. That's the
 *   best we can do here, and the test exists to stop someone quietly turning
 *   it into a retry.
 * - A tool that is not effectful never gets its intent record flushed early,
 *   so the crash leaves no intent record at all. This is the control: it
 *   shows the early flush is what makes the other two cases answerable,
 *   rather than something the batching happened to give us for free.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openConversation } from '../conversation/index.js'
import {
  conversationId,
  principalId,
  runId as toRunId,
  tenantId,
  traceId,
} from '../events/index.js'
import type { ConversationScope, StreamId } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readStream } from './read.js'
import { toolRegistry } from '../tools/index.js'
import { fakeModel } from './fake-model.js'
import { recoverRuns } from './recover.js'
import { reconcile } from './resume.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_crash'),
}

const RUN = toRunId('run_crash')

const RUN_STREAM: StreamId = { scope: 'run', ...SCOPE, runId: RUN }

const here = fileURLToPath(new URL('.', import.meta.url))
const runDist = join(here, '..', '..', 'dist', 'run', 'index.js')

/**
 * Plain JavaScript, and it imports only built packages.
 *
 * Not the sources beside this file. Node's type stripping does not rewrite a
 * `./foo.js` specifier to `./foo.ts`, so a child importing `loop.ts` would fail
 * on its first relative import. Everything the child needs is public surface
 * anyway, which is a fair thing for this test to be proving.
 */
const CHILD = `
import { openConversation } from '@rharvey/whorl/conversation'
import { inlineText, runTurn } from '@rharvey/whorl/run'
import { toolRegistry } from '@rharvey/whorl/tools'
import { SqliteDriver } from '@rharvey/whorl/sqlite'

const [path, effectful, honors] = process.argv.slice(2)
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

const declaration = {
  name: 'charge_card',
  description: 'Takes money',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  ...(effectful === 'yes'
    ? { effectful: true, honorsIdempotencyKey: honors === 'yes' }
    : { effectful: false }),
}

const call = {
  toolCallId: 'call_crash',
  name: 'charge_card',
  arguments: inlineText('{"amount":100}', ['tool-io'], 'application/json'),
}

/** The renderer and the adapter, inline. Neither is what this test is about. */
const renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render: (input) => ({
    providerId: 'fake',
    model: input.model,
    rendererVersion: 'fake/json@1',
    body: new TextEncoder().encode(JSON.stringify(input.blocks.length)),
    modelSettings: input.modelSettings,
  }),
}

const adapter = {
  providerId: 'fake',
  send: async () => ({
    parts: [inlineText('charging', ['model-output'])],
    toolCalls: [call],
    deltaCount: 0,
    stopReason: 'tool-use',
    usage: { normalized: { inputTokens: 1, outputTokens: 1 }, provider: {} },
  }),
}

await runTurn({
  driver: store,
  conversation,
  context: { ...context, initiator: 'system' },
  renderer,
  adapter,
  model: 'fake-1',
  modelSettings: { maxOutputTokens: 16 },
  assembly: { budgetLimit: 100000 },
  runId: ${JSON.stringify(RUN)},
  tools: toolRegistry([
    {
      declaration,
      run() {
        // The moment between intent and outcome. No close, no flush, no exit
        // handler — the hardest stop available.
        process.kill(process.pid, 'SIGKILL')
      },
    },
  ]),
})
`

interface Crashed {
  readonly path: string
}

describe('a process killed between a tool’s intent and its outcome', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'whorl-tool-crash-'))
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  /** Runs the child to its own death and hands back the database it left. */
  function crash(effectful: 'yes' | 'no', honors: 'yes' | 'no'): Crashed {
    // A failure and not a skip. This is the test where a subtle bug breaks
    // everything downstream silently, so it must never disappear quietly on a
    // fresh clone where `pnpm test` ran before `pnpm build`.
    if (!existsSync(runDist)) {
      throw new Error(`this test needs the workspace built: no ${runDist}. Run \`pnpm build\`.`)
    }
    const path = join(directory, 'whorl.db')
    // The script lives inside the package, not in the temp directory. Node
    // resolves a bare specifier from the importing file's location, so a child
    // in /tmp would never find `@rharvey/whorl/run`. Package root rather than
    // `src`, so `tsc --build` never sees it.
    const script = join(here, '..', '..', `.tool-crash-child-${process.pid}.mjs`)
    writeFileSync(script, CHILD)

    let child
    try {
      child = spawnSync(process.execPath, [script, path, effectful, honors], {
        cwd: here,
        encoding: 'utf8',
      })
    } finally {
      rmSync(script, { force: true })
    }
    if (child.signal !== 'SIGKILL') {
      throw new Error(`child did not reach the kill: signal=${child.signal}\n${child.stderr}`)
    }
    return { path }
  }

  it('leaves an intent record an honoring tool can be retried from', async () => {
    const { path } = crash('yes', 'yes')
    const driver = new SqliteDriver({ path })
    try {
      const state = reconcile(RUN, await readStream(driver, RUN_STREAM))

      expect(state.finished).toBe(false)
      expect(state.dangling).toHaveLength(1)
      expect(state.dangling[0]?.reconciliation).toBe('retry')
      expect(state.dangling[0]?.toolCallId).toBe('call_crash')
      // The key is on the record, so the retry uses the key the first attempt
      // used. A fresh one would make retrying mean nothing.
      expect(state.dangling[0]?.idempotencyKey).toMatch(/^whorl_[0-9a-f]{32}$/)
    } finally {
      await driver.close()
    }
  })

  it('reports an unknown outcome for a tool that does not honor the key', async () => {
    const { path } = crash('yes', 'no')
    const driver = new SqliteDriver({ path })
    try {
      const state = reconcile(RUN, await readStream(driver, RUN_STREAM))
      // At-least-once with unknown-outcome detection, never exactly-once. The
      // money may or may not have moved and there is no way to find out here.
      expect(state.dangling[0]?.reconciliation).toBe('unknown-outcome')
    } finally {
      await driver.close()
    }
  })

  it('writes no intent record at all when there was no barrier to cross', async () => {
    const { path } = crash('no', 'no')
    const driver = new SqliteDriver({ path })
    try {
      const events = await readStream(driver, RUN_STREAM)
      const state = reconcile(RUN, events)

      // Tier 2 batches at step boundaries, and the step never reached one. So
      // the whole step's tail is gone — which is exactly the loss the tier is
      // allowed, because re-executing a tool with no effects costs only time.
      expect(events.map((event) => event.type)).not.toContain('tool.call.started')
      expect(state.dangling).toStrictEqual([])
    } finally {
      await driver.close()
    }
  })

  it('lets a restarted process end the run, or carry it on under the recorded key', async () => {
    const { path } = crash('yes', 'yes')
    const driver = new SqliteDriver({ path })
    try {
      const recorded = reconcile(RUN, await readStream(driver, RUN_STREAM)).dangling[0]
      const conversation = await openConversation(driver, SCOPE, {
        secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
      })
      const keys: string[] = []
      const [recovered] = await recoverRuns({
        driver,
        conversation,
        context: {
          traceId: traceId('trace_recovery'),
          initiator: 'system',
          principal: principalId('svc_1'),
        },
        carryOn: {
          renderer: {
            providerId: 'fake',
            version: 'fake/json@1',
            render: (input) => ({
              providerId: 'fake',
              model: input.model,
              rendererVersion: 'fake/json@1',
              body: new TextEncoder().encode('{}'),
              modelSettings: input.modelSettings,
            }),
          },
          adapter: fakeModel({ deltas: [{ kind: 'output', text: 'charged' }] }),
          model: 'fake-1',
          modelSettings: { maxOutputTokens: 16 },
          assembly: { budgetLimit: 100_000 },
          tools: toolRegistry([
            {
              declaration: {
                name: 'charge_card',
                description: 'Takes money',
                inputSchema: { type: 'object' },
                schemaVersion: '1',
                effectful: true,
                honorsIdempotencyKey: true,
              },
              run: (_args, context) => {
                keys.push(context.idempotencyKey)
                return { content: 'charged once' }
              },
            },
          ]),
        },
      })

      // The retry carries the key the killed process recorded, so a tool that
      // honors it takes the charge once.
      expect(recovered).toMatchObject({
        action: 'carried-on',
        calls: [{ reconciliation: 'retry', action: 'rerun' }],
        result: { status: 'completed' },
      })
      expect(keys).toStrictEqual([recorded?.idempotencyKey])
      expect(reconcile(RUN, await readStream(driver, RUN_STREAM)).finished).toBe(true)
      await conversation.close()
    } finally {
      await driver.close()
    }
  })
})
