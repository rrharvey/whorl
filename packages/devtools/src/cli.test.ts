import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openConversation } from '@rharvey/whorl/conversation'
import { JsonlDiagnosticSink } from '@rharvey/whorl/diagnostics'
import { inlineText, readStream, runTurn, type ContextAssembledPayload } from '@rharvey/whorl/run'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { conversationId as toConversationId, runId as toRunId } from '@rharvey/whorl/events'
import { createHostRecorder } from '@rharvey/whorl/metrics'
import { runCli } from './cli.js'
import { hostRecordsFrom } from './host-records.js'
import {
  APPROVE,
  context,
  jsonRenderer,
  recordTurn,
  MODEL_SETTINGS,
  scriptedModel,
  SCOPE,
  SECRET_HASH_KEY,
  TENANT,
} from './fixtures.test-support.js'

const HOST = {
  renderer: jsonRenderer,
  adapter: scriptedModel([{ text: 'hi' }]),
  model: 'fake-model',
  modelSettings: MODEL_SETTINGS,
  assembly: { budgetLimit: 100_000 },
  secretHashKey: SECRET_HASH_KEY,
}

/** A model call a tool made, as a host's record holds it. */
const MODEL_CALL = {
  request: {
    system: 'Answer in one line.',
    messages: [{ role: 'user', parts: [{ kind: 'text', text: 'Summarize the forecast.' }] }],
    tools: ['forecast'],
    modelSettings: { maxOutputTokens: 200 },
  },
  response: { parts: [{ kind: 'text', text: 'Sunny.' }], stopReason: 'end' },
  attempts: [{ ts: 3, status: 529, code: 'overloaded', delayMs: 50 }],
} as const

describe('runCli', () => {
  let dir: string
  let dbPath: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'whorl-devtools-cli-'))
    dbPath = join(dir, 'test.db')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function seed(): Promise<void> {
    const driver = new SqliteDriver({ path: dbPath })
    try {
      await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    } finally {
      await driver.close()
    }
  }

  it.each([
    ['labels an edited prompt from its text', [], /^sha256:[0-9a-f]{12}$/u],
    ['keeps the version given for an edited prompt', ['--prompt-version', 'v2'], /^v2$/u],
  ])('replay %s', async (_, flags, expected) => {
    await seed()
    const driver = new SqliteDriver({ path: dbPath })
    const recorded = await recordTurn(driver, scriptedModel([{ text: 'again' }]), 'hello')
    await driver.close()
    const replayed = await runCli(
      [
        'replay',
        recorded,
        '--db',
        dbPath,
        '--conversation',
        SCOPE.conversationId,
        '--into',
        'conv_replay',
        '--principal',
        'dev',
        '--prompt-text',
        'Be kind.',
        ...flags,
      ],
      {
        host: HOST,
      },
    )
    expect(replayed.exitCode).toBe(0)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const { result } = JSON.parse(replayed.stdout) as { result: { runId: string } }
    const reopened = new SqliteDriver({ path: dbPath })
    const events = await readStream(reopened, {
      scope: 'run',
      ...SCOPE,
      conversationId: toConversationId('conv_replay'),
      runId: toRunId(result.runId),
    })
    await reopened.close()
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(recipe.systemPromptVersion).toMatch(expected)
  })

  /** A run suspended on a client-side tool with no registered handler. */
  async function seedSuspended(): Promise<string> {
    const driver = new SqliteDriver({ path: dbPath })
    try {
      const conversation = await openConversation(driver, SCOPE, {
        secretHashKey: SECRET_HASH_KEY,
      })
      const asked = await conversation.appendMessage({
        ...context(),
        expectedHeadNodeId: conversation.head,
        role: 'user',
        parts: [inlineText('please approve this')],
      })
      if (!asked.ok) throw new Error(`fixture message did not land: ${asked.reason}`)
      const result = await runTurn({
        driver,
        conversation,
        context: { ...context(), initiator: 'system', causedBy: asked.eventId },
        renderer: jsonRenderer,
        adapter: scriptedModel([
          { text: '', toolCalls: [{ id: 'call_approve', name: 'approve', args: {} }] },
        ]),
        model: 'fake-model',
        modelSettings: MODEL_SETTINGS,
        assembly: {
          budgetLimit: 100_000,
          systemPrompt: { text: 'be terse', version: 'fixture@1' },
          tools: [APPROVE],
        },
      })
      return String(result.runId)
    } finally {
      await driver.close()
    }
  }

  it('with no command, fails cleanly rather than throwing out of the process', async () => {
    const result = await runCli(['--db', dbPath])
    expect(result.exitCode).toBe(2)
    expect(JSON.parse(result.stdout)).toMatchObject({ error: expect.any(String) })
  })

  it('an unknown command exits 2, not 0', async () => {
    const result = await runCli(['nonsense', '--db', dbPath])
    expect(result.exitCode).toBe(2)
  })

  it('a --db path that does not exist fails with the path in the message, not a freshly created empty database', async () => {
    const missing = join(dir, 'typo.db')
    const result = await runCli(['tenants', '--db', missing])
    expect(result.exitCode).toBe(2)
    expect(JSON.parse(result.stdout).error).toContain(missing)
  })

  it('reads a driver a host opens asynchronously, and closes it after', async () => {
    await seed()
    const driver = new SqliteDriver({ path: dbPath })
    let closed = false
    const close = driver.close.bind(driver)
    driver.close = async () => {
      closed = true
      await close()
    }
    const result = await runCli(['tenants'], {
      openDriver: async () => {
        await Promise.resolve()
        return driver
      },
    })
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      tenants: [expect.objectContaining({ tenantId: TENANT })],
    })
    expect(closed).toBe(true)
  })

  it('exits 2 with the reason when a host cannot open its driver', async () => {
    const result = await runCli(['tenants'], {
      openDriver: () => Promise.reject(new Error('the database refused the connection')),
    })
    expect(result.exitCode).toBe(2)
    expect(JSON.parse(result.stdout)).toEqual({ error: 'the database refused the connection' })
  })

  it('tenants lists what the database actually holds', async () => {
    await seed()
    const result = await runCli(['tenants', '--db', dbPath])
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      tenants: [expect.objectContaining({ tenantId: TENANT })],
    })
  })

  it('conversations list takes --search, --since and --limit, and counts every match', async () => {
    await seed()

    const listed = await runCli([
      'conversations',
      'list',
      '--db',
      dbPath,
      '--tenant',
      TENANT,
      '--search',
      'HELLO',
      '--limit',
      '1',
    ])
    expect(listed.exitCode).toBe(0)
    expect(JSON.parse(listed.stdout)).toMatchObject({ matched: 1 })

    const future = await runCli([
      'conversations',
      'list',
      '--db',
      dbPath,
      '--tenant',
      TENANT,
      '--since',
      '2999-01-01',
    ])
    expect(JSON.parse(future.stdout)).toMatchObject({ conversations: [], matched: 0 })

    const bad = await runCli(['conversations', 'list', '--db', dbPath, '--limit', 'all'])
    expect(bad.exitCode).toBe(2)
  })

  it('conversations archive and unarchive move a conversation in and out of the list', async () => {
    await seed()
    const list = async (...extra: string[]) =>
      JSON.parse(
        (await runCli(['conversations', 'list', '--db', dbPath, '--tenant', TENANT, ...extra]))
          .stdout,
      )

    const archived = await runCli([
      'conversations',
      'archive',
      SCOPE.conversationId,
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(archived.exitCode).toBe(0)
    expect(JSON.parse(archived.stdout)).toEqual({ ok: true, archived: true, changed: true })
    expect(await list()).toMatchObject({ conversations: [], matched: 0 })
    expect(await list('--archived', 'only')).toMatchObject({ matched: 1 })

    const back = await runCli([
      'conversations',
      'unarchive',
      SCOPE.conversationId,
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(JSON.parse(back.stdout)).toEqual({ ok: true, archived: false, changed: true })
    expect(await list()).toMatchObject({ matched: 1 })

    const missing = await runCli([
      'conversations',
      'archive',
      'conv_nowhere',
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(missing.exitCode).toBe(2)
    const bad = await runCli(['conversations', 'list', '--db', dbPath, '--archived', 'yes'])
    expect(bad.exitCode).toBe(2)
  })

  it('conversations delete waits for the readers seen in the database by default', async () => {
    await seed()
    const at = ['--db', dbPath, '--tenant', TENANT]
    // A reader that has read only the first event of the conversation.
    const store = new SqliteDriver({ path: dbPath })
    try {
      const [stream] = await store.listStreams(SCOPE)
      if (stream === undefined) throw new Error('seed wrote no stream')
      await store.saveCheckpoint('audit', stream, 1)
    } finally {
      await store.close()
    }

    const waiting = await runCli(['conversations', 'delete', SCOPE.conversationId, ...at])
    expect(waiting.exitCode).toBe(1)
    expect(JSON.parse(waiting.stdout)).toEqual({ destroyed: false, waitingOn: ['audit'] })

    // An empty list waits for none.
    const destroyed = await runCli(['conversations', 'destroy', ...at], { readers: [] })
    expect(destroyed.exitCode).toBe(0)
    const listed = await runCli(['conversations', 'list', ...at, '--deleted', 'include'])
    expect(JSON.parse(listed.stdout)).toMatchObject({ conversations: [], matched: 0 })
  })

  it('a delete a reader holds up waits, shows in health, and destroy finishes it', async () => {
    await seed()
    const at = ['--db', dbPath, '--tenant', TENANT]

    const waiting = await runCli(['conversations', 'delete', SCOPE.conversationId, ...at], {
      readers: ['audit'],
    })
    expect(waiting.exitCode).toBe(1)
    expect(JSON.parse(waiting.stdout)).toEqual({ destroyed: false, waitingOn: ['audit'] })

    const health = await runCli(['health', '--conversation', SCOPE.conversationId, ...at], {
      readers: ['audit'],
    })
    expect(JSON.parse(health.stdout)).toMatchObject({
      markedForDeletion: [{ conversationId: SCOPE.conversationId }],
    })

    // Still held up, so destroy says so with exit 1.
    const held = await runCli(['conversations', 'destroy', ...at], { readers: ['audit'] })
    expect(held.exitCode).toBe(1)

    // With the reader taken out of the list, destroy lets it through.
    const destroyed = await runCli(['conversations', 'destroy', ...at], { readers: [] })
    expect(destroyed.exitCode).toBe(0)
    expect(JSON.parse(destroyed.stdout)).toMatchObject({
      conversations: [{ conversationId: SCOPE.conversationId, outcome: { destroyed: true } }],
    })
  })

  it('conversations list -> runs list -> runs trace is a working pipeline of ids', async () => {
    await seed()

    const conversations = JSON.parse(
      (await runCli(['conversations', 'list', '--db', dbPath, '--tenant', TENANT])).stdout,
    )
    const conversationId = conversations.conversations[0].conversationId
    expect(conversationId).toBe(SCOPE.conversationId)

    const runs = JSON.parse(
      (await runCli(['runs', 'list', conversationId, '--db', dbPath, '--tenant', TENANT])).stdout,
    )
    const runId = runs.runs[0].runId

    const trace = await runCli([
      'runs',
      'trace',
      runId,
      '--conversation',
      conversationId,
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(trace.exitCode).toBe(0)
    const parsed = JSON.parse(trace.stdout)
    expect(parsed.runId).toBe(runId)
    expect(parsed.outcome).toBe('completed')
    expect(parsed.hostRecords).toEqual([])
  })

  async function firstRunId(): Promise<string> {
    const runs = JSON.parse(
      (await runCli(['runs', 'list', SCOPE.conversationId, '--db', dbPath, '--tenant', TENANT]))
        .stdout,
    )
    return runs.runs[0].runId
  }

  it('runs report prints the report the route answers with', async () => {
    await seed()
    const runId = await firstRunId()
    const report = (id: string) =>
      runCli([
        'runs',
        'report',
        id,
        '--conversation',
        SCOPE.conversationId,
        '--db',
        dbPath,
        '--tenant',
        TENANT,
      ])
    const found = await report(runId)
    expect(found.exitCode).toBe(0)
    const parsed = JSON.parse(found.stdout)
    expect(parsed.report.runId).toBe(runId)
    expect(parsed.hostRecords).toEqual({ state: 'none' })
    expect(parsed.priceSheet).toBeUndefined()

    expect((await report('run_missing')).exitCode).toBe(2)
  })

  it('conversations report prints the rollup the route answers with', async () => {
    await seed()
    const runId = await firstRunId()
    const result = await runCli([
      'conversations',
      'report',
      SCOPE.conversationId,
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(result.exitCode).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.runs.map((row: { runId: string }) => row.runId)).toEqual([runId])
    expect(parsed.hostRecords).toEqual({ state: 'none' })
    expect(parsed.priceSheet).toBeUndefined()
  })

  it('--config supplies the price sheet, the host records and the database', async () => {
    await seed()
    const runId = await firstRunId()
    // A config beside the database, naming it relative to itself, the way a
    // `whorl.config.mjs` for `whorl-dev` does.
    const configPath = join(dir, 'whorl.config.mjs')
    await writeFile(
      configPath,
      [
        'export default {',
        "  db: './test.db',",
        '  prices: {',
        "    version: 'cli-1',",
        "    currency: 'USD',",
        '    priceFor: (providerId, model) =>',
        "      providerId === 'fake' && model === 'fake-model'",
        '        ? { inputPerMillion: 1000, outputPerMillion: 1000 }',
        '        : undefined,',
        '  },',
        '  hostRecords: async (_scope, runIds) =>',
        '    runIds.map((runId) => ({',
        "      id: 'r1', ts: 0, runId, kind: 'search', label: 'forecast', costUsd: 0.25,",
        '    })),',
        '}',
        '',
      ].join('\n'),
    )

    const report = await runCli([
      'runs',
      'report',
      runId,
      '--conversation',
      SCOPE.conversationId,
      '--config',
      configPath,
      '--tenant',
      TENANT,
    ])
    expect(report.exitCode).toBe(0)
    const parsed = JSON.parse(report.stdout)
    expect(parsed.priceSheet).toEqual({ version: 'cli-1', currency: 'USD' })
    expect(parsed.hostRecords).toEqual({ state: 'read', records: 1 })
    expect(parsed.report.cost.parts.hostStated).toBe(0.25)
    expect(parsed.report.cost.total.amount).toBeGreaterThan(0.25)

    const noConfig = await runCli(['tenants', '--config', join(dir, 'missing.mjs')])
    expect(noConfig.exitCode).toBe(2)
  })

  it('names and filters each conversation by agent, as a --config with several serves them', async () => {
    const driver = new SqliteDriver({ path: dbPath })
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi' }]), 'hello', {
      agent: 'weather',
    })
    await driver.close()
    const list = async (...extra: string[]) =>
      JSON.parse(
        (await runCli(['conversations', 'list', '--db', dbPath, '--tenant', TENANT, ...extra]))
          .stdout,
      )
    expect(await list()).toMatchObject({ conversations: [{ agent: 'weather' }] })
    expect(await list('--agent', 'weather')).toMatchObject({ matched: 1, agents: ['weather'] })
    expect(await list('--agent', 'notes')).toMatchObject({ matched: 0, agents: ['weather'] })

    // Weather is not in this config, so its default agent answers here.
    const agent = `{ renderer: {}, adapter: {}, model: 'm', modelSettings: {}, assembly: {} }`
    const configPath = join(dir, 'whorl.config.mjs')
    await writeFile(configPath, `export default { agents: { notes: ${agent}, tasks: ${agent} } }`)
    expect(await list('--config', configPath, '--agent', 'notes')).toMatchObject({ matched: 1 })

    // A bin given several agents replays a run with the one that ran it, or refuses.
    const { secretHashKey, ...only } = HOST
    const replay = (agents: Record<string, typeof only>, into: string) =>
      runCli(
        ['replay', runId, '--db', dbPath, '--tenant', TENANT, '--principal', 'usr_1'].concat([
          '--conversation',
          SCOPE.conversationId,
          '--into',
          into,
        ]),
        { host: { agents, secretHashKey } },
      )
    expect((await replay({ notes: only, weather: only }, 'again')).exitCode).toBe(0)
    expect(await list('--agent', 'weather')).toMatchObject({ matched: 2 })
    const refused = await replay({ notes: only, tasks: only }, 'more')
    expect(refused.exitCode).toBe(2)
    expect(refused.stdout).toContain('not in the config')
  })

  it('--config with a recorder reads the rows its tools wrote to the database', async () => {
    await seed()
    const runId = await firstRunId()

    // What `whorl-dev` did earlier: bind the recorder to the SQLite file, and
    // let a tool record one outside call.
    const driver = new SqliteDriver({ path: dbPath })
    try {
      const recorder = createHostRecorder()
      hostRecordsFrom({ hostRecorder: recorder }, driver)
      await recorder.record(
        { scope: SCOPE, runId: toRunId(runId) },
        { kind: 'map', label: 'map tile' },
        (item) => {
          item.costUsd(0.25)
        },
      )
    } finally {
      await driver.close()
    }

    // A fresh process loads the same config, whose recorder has no store yet.
    const configPath = join(dir, 'recorder.config.mjs')
    const metrics = import.meta.resolve('@rharvey/whorl/metrics')
    await writeFile(
      configPath,
      [
        `import { createHostRecorder, staticPriceSheet } from '${metrics}'`,
        'export default {',
        "  db: './test.db',",
        "  prices: staticPriceSheet({ version: 'cli-2', prices: {} }),",
        '  hostRecorder: createHostRecorder(),',
        '}',
        '',
      ].join('\n'),
    )
    const report = () =>
      runCli([
        'runs',
        'report',
        runId,
        '--conversation',
        SCOPE.conversationId,
        '--config',
        configPath,
        '--tenant',
        TENANT,
      ])

    // Twice, because the config module is loaded once per process, and the
    // second command binds its recorder to a newly opened database.
    for (const result of [await report(), await report()]) {
      expect(result.exitCode).toBe(0)
      const parsed = JSON.parse(result.stdout)
      expect(parsed.hostRecords).toEqual({ state: 'read', records: 1 })
      expect(parsed.report.cost.parts.hostStated).toBe(0.25)
    }

    // The conversation's report reads the same rows through the same recorder.
    const rolled = await runCli([
      'conversations',
      'report',
      SCOPE.conversationId,
      '--config',
      configPath,
      '--tenant',
      TENANT,
    ])
    expect(rolled.exitCode).toBe(0)
    const parsed = JSON.parse(rolled.stdout)
    expect(parsed.hostRecords).toEqual({ state: 'read', records: 1 })
    expect(parsed.cost.parts.hostStated).toBe(0.25)
    expect(parsed.priceSheet).toEqual({ version: 'cli-2', currency: 'USD' })
  })

  it('runs trace --step keeps one step, and --tool-call keeps one call', async () => {
    const runId = await seedSuspended()
    const trace = (...flags: string[]) =>
      runCli([
        'runs',
        'trace',
        runId,
        '--conversation',
        String(SCOPE.conversationId),
        '--db',
        dbPath,
        '--tenant',
        TENANT,
        ...flags,
      ])

    const whole = JSON.parse((await trace()).stdout)
    const step = JSON.parse((await trace('--step', '0')).stdout)
    expect(step.entries.length).toBeGreaterThan(0)
    expect(step.entries.length).toBeLessThan(whole.entries.length)
    expect(step.entries.every((entry: { stepIndex?: number }) => entry.stepIndex === 0)).toBe(true)
    // The counts still describe the run, not the entries that were kept.
    expect(step.modelCalls).toBe(whole.modelCalls)

    const call = JSON.parse((await trace('--tool-call', 'call_approve')).stdout)
    expect(call.entries.length).toBeGreaterThan(0)
    expect(
      call.entries.every((entry: { toolCallId?: string }) => entry.toolCallId === 'call_approve'),
    ).toBe(true)

    expect((await trace('--step', 'two')).exitCode).toBe(2)
  })

  it('runs trace prints the host records beside the entries', async () => {
    await seed()
    const runs = JSON.parse(
      (
        await runCli([
          'runs',
          'list',
          String(SCOPE.conversationId),
          '--db',
          dbPath,
          '--tenant',
          TENANT,
        ])
      ).stdout,
    )
    const runId = runs.runs[0].runId
    const trace = await runCli(
      [
        'runs',
        'trace',
        runId,
        '--conversation',
        String(SCOPE.conversationId),
        '--db',
        dbPath,
        '--tenant',
        TENANT,
      ],
      {
        hostRecords: async (_scope, runIds) =>
          runIds.map((id) => ({
            id: 'summary_1',
            ts: 5,
            runId: id,
            kind: 'model',
            label: 'forecast-summary · small-model',
            input: { place: 'Lisbon' },
            output: { summary: 'Sunny.' },
            modelCall: MODEL_CALL,
          })),
      },
    )
    const parsed = JSON.parse(trace.stdout)
    expect(parsed.entries.length).toBeGreaterThan(0)
    expect(parsed.hostRecords).toEqual([
      {
        id: 'summary_1',
        ts: 5,
        runId,
        kind: 'model',
        label: 'forecast-summary · small-model',
        input: { place: 'Lisbon' },
        output: { summary: 'Sunny.' },
        modelCall: MODEL_CALL,
      },
    ])
  })

  it('verify with only a renderer checks the context', async () => {
    await seed()
    const runs = JSON.parse(
      (
        await runCli([
          'runs',
          'list',
          String(SCOPE.conversationId),
          '--db',
          dbPath,
          '--tenant',
          TENANT,
        ])
      ).stdout,
    )
    const result = await runCli(
      [
        'runs',
        'verify',
        runs.runs[0].runId,
        '--conversation',
        String(SCOPE.conversationId),
        '--db',
        dbPath,
        '--tenant',
        TENANT,
      ],
      { renderer: jsonRenderer },
    )
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout).status).toBe('clean')
  })

  it('verify without a host reports it needs one, and exits 2 rather than pretending success', async () => {
    await seed()
    const runs = JSON.parse(
      (
        await runCli([
          'runs',
          'list',
          String(SCOPE.conversationId),
          '--db',
          dbPath,
          '--tenant',
          TENANT,
        ])
      ).stdout,
    )
    const runId = runs.runs[0].runId

    const result = await runCli([
      'runs',
      'verify',
      runId,
      '--conversation',
      String(SCOPE.conversationId),
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(result.exitCode).toBe(2)
    expect(JSON.parse(result.stdout).error).toMatch(/host/)
  })

  it('health with no --diagnostics-file omits faults; with one, reads its tail', async () => {
    await seed()
    const bare = await runCli([
      'health',
      '--conversation',
      String(SCOPE.conversationId),
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(JSON.parse(bare.stdout).faults).toBeUndefined()

    const diagnosticsFile = join(dir, 'diagnostics.jsonl')
    const sink = new JsonlDiagnosticSink({ path: diagnosticsFile })
    sink.emit({
      kind: 'fault',
      at: 1,
      severity: 'error',
      detail: { kind: 'other', message: 'boom' },
    })
    await sink.flush()
    await sink.close()

    const withFile = await runCli([
      'health',
      '--conversation',
      String(SCOPE.conversationId),
      '--db',
      dbPath,
      '--tenant',
      TENANT,
      '--diagnostics-file',
      diagnosticsFile,
    ])
    expect(JSON.parse(withFile.stdout).faults).toHaveLength(1)
  })

  it('runs suspended reads what a run is waiting on, and exits 1 while it is', async () => {
    const runId = await seedSuspended()

    const waiting = await runCli([
      'runs',
      'suspended',
      runId,
      '--conversation',
      String(SCOPE.conversationId),
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(waiting.exitCode).toBe(1)
    expect(JSON.parse(waiting.stdout).call).toMatchObject({
      toolCallId: 'call_approve',
      name: 'approve',
    })
  })

  it('runs suspended exits 0 with a null call once nothing is waiting', async () => {
    await seed()
    const runs = JSON.parse(
      (
        await runCli([
          'runs',
          'list',
          String(SCOPE.conversationId),
          '--db',
          dbPath,
          '--tenant',
          TENANT,
        ])
      ).stdout,
    )
    const runId = runs.runs[0].runId

    const result = await runCli([
      'runs',
      'suspended',
      runId,
      '--conversation',
      String(SCOPE.conversationId),
      '--db',
      dbPath,
      '--tenant',
      TENANT,
    ])
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ call: null })
  })
})
