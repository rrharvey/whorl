import { runId as toRunId } from '@rrharvey/whorl-events'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stepRequest, verifyRun } from './context.js'
import {
  clockTools,
  jsonRenderer,
  recordTurn,
  scriptedModel,
  SCOPE,
} from './fixtures.test-support.js'
import type { RenderInput, ProviderRequest, Renderer } from '@rrharvey/whorl-run'

describe('verifyRun', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it("rebuilding with the run's own renderer matches the recorded hash", async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.status).toBe('clean')
    expect(report.steps).toHaveLength(1)
    expect(report.steps[0]).toMatchObject({ status: 'match' })
  })

  it('rebuilds each step with the tool choice its record names', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it?',
      {
        tools: clockTools().registry,
        stepSettings: ({ stepIndex }) =>
          stepIndex === 0
            ? { model: 'small', toolChoice: { kind: 'tool', name: 'clock' } }
            : { model: 'big', toolChoice: { kind: 'none' } },
      },
    )

    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.status).toBe('clean')
    expect(report.steps.map((step) => step.status)).toStrictEqual(['match', 'match'])
  })

  it('rebuilds each step with the system prompt its record names', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it?',
      {
        tools: clockTools().registry,
        stepSettings: ({ stepIndex }) =>
          stepIndex === 0
            ? { toolChoice: { kind: 'tool', name: 'clock' } }
            : {
                toolChoice: { kind: 'none' },
                systemPrompt: { text: 'say the time', version: 'reply@1' },
              },
      },
    )

    // The run's plain renderer is enough. Each step's record holds the prompt it ran with.
    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.status).toBe('clean')
    expect(report.steps.map((step) => step.status)).toStrictEqual(['match', 'match'])
  })

  it('a renderer that produces different bytes is a mismatch, not a false positive', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const driftedRenderer: Renderer = {
      providerId: 'fake',
      version: 'fake/json@1',
      render(input: RenderInput): ProviderRequest {
        const rebuilt = jsonRenderer.render(input)
        return { ...rebuilt, body: new TextEncoder().encode('something else entirely') }
      },
    }

    const report = await verifyRun(driver, SCOPE, runId, { renderer: driftedRenderer })
    expect(report.status).toBe('diverged')
    expect(report.steps[0]?.status).toBe('mismatch')
  })

  it('a step from another renderer version cannot be checked, which is not a mismatch', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const newer: Renderer = { ...jsonRenderer, version: 'fake/json@2' }

    const report = await verifyRun(driver, SCOPE, runId, { renderer: newer })
    expect(report.status).toBe('incomplete')
    expect(report.steps[0]).toMatchObject({
      status: 'unavailable',
      reason: 'this step was rendered by fake/json@1, and this build renders fake/json@2',
    })
  })

  it('a run with no assembled step is incomplete, not diverged — there is nothing to contradict', async () => {
    // A run id that names no run at all reads back as an empty stream, the
    // same shape as one that assembled nothing.
    const report = await verifyRun(driver, SCOPE, toRunId('run_does_not_exist'), {
      renderer: jsonRenderer,
    })
    expect(report.status).toBe('incomplete')
    expect(report.steps).toHaveLength(0)
  })
})

describe('stepRequest', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('lists every block of the request in order, with its region, text and size', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it?',
      { tools: clockTools().registry },
    )

    const request = await stepRequest(driver, SCOPE, runId, 1, { renderer: jsonRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)

    expect(request.blocks.map((block) => `${block.region}/${block.role}`)).toStrictEqual([
      'system/system',
      'transcript/user',
      'transcript/assistant',
      'transcript/tool',
    ])
    const [system, user, assistant, tool] = request.blocks
    // The system section has no message behind it. Every transcript block does.
    expect(system?.nodeId).toBeUndefined()
    expect(user?.nodeId).toBeDefined()
    expect(user?.parts[0]).toMatchObject({ kind: 'text', text: 'what time is it?', bytes: 16 })
    // Bytes over four, rounded up, which is the recorded estimator.
    expect(user?.estimatedTokens).toBe(4)
    expect(assistant?.parts.map((part) => part.kind)).toStrictEqual(['text', 'tool-call'])
    expect(assistant?.parts[1]).toMatchObject({ name: 'clock', toolCallId: 'call_1', text: '{}' })
    expect(tool?.parts[0]).toMatchObject({ kind: 'tool-result', text: '"noon"', isError: false })
    // A block weighs what its parts weigh.
    for (const block of request.blocks) {
      expect(block.bytes).toBe(block.parts.reduce((sum, part) => sum + part.bytes, 0))
    }
    // The last message is where the next step can read from the provider's cache.
    expect(request.blocks.filter((block) => block.cacheBreakpoint === true)).toHaveLength(1)
    expect(tool?.cacheBreakpoint).toBe(true)
    expect(request.tools.map((offered) => offered.name)).toStrictEqual(['clock'])
  })

  it('says which system parts the agent configured and which assembly added', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello', {
      tools: clockTools().registry,
    })

    const request = await stepRequest(driver, SCOPE, runId, 0, { renderer: jsonRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)

    const system = request.blocks.find((block) => block.region === 'system')
    expect(system?.parts[0]).toMatchObject({ text: 'be terse', origin: 'config' })
    // Offering a tool makes assembly add its notice on reading tool results.
    const added = system?.parts.filter((part) => part.origin === 'assembly') ?? []
    expect(added.length).toBeGreaterThan(0)
    expect(system?.parts.map((part) => part.text)).toStrictEqual(request.system)
  })

  it('states the settings the record holds, on a rebuilt step and on one that cannot be rebuilt', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const rebuilt = await stepRequest(driver, SCOPE, runId, 0, { renderer: jsonRenderer })
    if (rebuilt.status !== 'match') throw new Error(`expected a match, got ${rebuilt.status}`)
    expect(rebuilt.record).toMatchObject({
      model: 'fake-model',
      providerId: 'fake',
      sampling: { maxOutputTokens: 64 },
      rendererVersion: 'fake/json@1',
      budgetEstimatorVersion: 'whorl/chars-4@1',
      slotBlockPosition: 'after',
      dataNotice: true,
      deviations: [],
    })
    expect(rebuilt.record.renderedHash).toMatch(/^sha256:/)

    // Another renderer version cannot rebuild the bytes. The record still reads.
    const newer: Renderer = { ...jsonRenderer, version: 'fake/json@2' }
    const unavailable = await stepRequest(driver, SCOPE, runId, 0, { renderer: newer })
    expect(unavailable.status).toBe('unavailable')
    expect(unavailable.record).toStrictEqual(rebuilt.record)
  })

  it('carries the blocks of a rebuild whose hash is not the recorded one', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const drifted: Renderer = {
      providerId: 'fake',
      version: 'fake/json@1',
      render(input: RenderInput): ProviderRequest {
        return { ...jsonRenderer.render(input), body: new TextEncoder().encode('other bytes') }
      },
    }

    const request = await stepRequest(driver, SCOPE, runId, 0, { renderer: drifted })
    if (request.status !== 'mismatch') throw new Error(`expected a mismatch, got ${request.status}`)
    expect(request.body).toBe('other bytes')
    expect(request.blocks.length).toBeGreaterThan(0)
    expect(request.recordedHash).toBe(request.record.renderedHash)
    expect(request.rebuiltHash).not.toBe(request.recordedHash)
  })
})
