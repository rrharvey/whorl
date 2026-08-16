import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlDiagnosticSink } from '@rharvey/whorl-diagnostics'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from './cli.js'
import { recordTurn, scriptedModel, SCOPE, TENANT } from './fixtures.test-support.js'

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

  it('tenants lists what the database actually holds', async () => {
    await seed()
    const result = await runCli(['tenants', '--db', dbPath])
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ tenants: [TENANT] })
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
})
