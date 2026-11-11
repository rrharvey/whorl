/**
 * What the store guarantees: a declaration comes back as it went in, an edit
 * lands beside the version it edited rather than on top of it, and a bad one
 * never lands at all.
 */

import { principalId, tenantId } from '@rrharvey/whorl-events'
import type { ToolEvalSpec } from '@rrharvey/whorl-tools'
import { describe, expect, it } from 'vitest'
import { ExperimentError, type ExperimentInput } from './experiment.js'
import { MemoryExperimentStore } from './experiment-store.js'

const TENANT = tenantId('acme')
const OTHER = tenantId('globex')
const WHO = principalId('usr_1')

const SEARCH_SPEC: ToolEvalSpec = {
  identityFields: ['query'],
  incidentalFields: [],
  allowPositionalMatch: false,
  safeToReplayLive: false,
  defaultMissPolicy: 'fail',
}

const INPUT: ExperimentInput = {
  experimentId: 'exp_prompt_v3',
  tenantId: TENANT,
  label: 'prompt v3 against v2',
  datasetId: 'ds_regression',
  datasetVersion: 4,
  baseline: { assembly: { budgetLimit: 20_000 } },
  variants: [
    { variantId: 'hot', delta: { sampling: { maxOutputTokens: 2048, temperature: 0.9 } } },
  ],
  trials: 5,
  ceiling: { kind: 'money', currency: 'USD', amount: 40 },
  specs: { search: SEARCH_SPEC },
  scorers: ['whorl/run-completed', 'whorl/tool-failures'],
  declaredBy: WHO,
  declaredAt: 1000,
}

describe('the experiment store', () => {
  it('hands back what it was given, with the two defaults filled in', async () => {
    const store = new MemoryExperimentStore()
    const declared = await store.declare(INPUT)

    expect(declared).toStrictEqual({
      ...INPUT,
      version: 1,
      failFastAfter: 3,
    })
    expect(await store.experiment('exp_prompt_v3')).toStrictEqual(declared)
    expect(await store.experiment('exp_prompt_v3', 1)).toStrictEqual(declared)
  })

  it('writes an edit as the next version and leaves the one before it alone', async () => {
    const store = new MemoryExperimentStore()
    await store.declare(INPUT)
    const second = await store.declare({ ...INPUT, trials: 20 })

    expect(second.version).toBe(2)
    expect(await store.versions('exp_prompt_v3')).toStrictEqual([1, 2])
    // The point of keeping it: a score written under version 1 has to stay
    // readable as a score of the configuration version 1 described.
    expect((await store.experiment('exp_prompt_v3', 1))?.trials).toBe(5)
    expect((await store.experiment('exp_prompt_v3'))?.trials).toBe(20)
  })

  it('refuses an id another tenant already holds', async () => {
    const store = new MemoryExperimentStore()
    await store.declare(INPUT)

    await expect(store.declare({ ...INPUT, tenantId: OTHER })).rejects.toThrow(
      /belongs to another tenant/,
    )
    expect(await store.versions('exp_prompt_v3')).toStrictEqual([1])
  })

  it('stores nothing when the declaration names a knob this build does not have', async () => {
    const store = new MemoryExperimentStore()

    const refused = await store
      .declare({
        ...INPUT,
        variants: [
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a declaration off disk
          { variantId: 'guarded', delta: { guardrailPolicyId: 'gp_3' } as never },
        ],
      })
      .catch((error: unknown) => error)

    expect(refused).toBeInstanceOf(ExperimentError)
    expect(refused instanceof ExperimentError && refused.issues.join(' ')).toMatch(
      /a guardrail is host code passed with the run/,
    )
    expect(await store.versions('exp_prompt_v3')).toStrictEqual([])
  })

  it('has nothing to say about an experiment nobody declared', async () => {
    const store = new MemoryExperimentStore()
    expect(await store.experiment('exp_missing')).toBeUndefined()
    expect(await store.versions('exp_missing')).toStrictEqual([])
  })
})
