import { runId as toRunId } from '@rrharvey/whorl-events'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { verifyRun } from './context.js'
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
