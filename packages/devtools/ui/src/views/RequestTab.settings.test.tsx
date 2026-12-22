/** The recorded settings in the Request tab, one row per field. */

import type { StepRecord } from '../../../dist/advanced.js'
import { describe, expect, it } from 'vitest'
import { settingRows } from './RequestTab.jsx'

/** What `context.assembled` states about a step. */
const RECORD: StepRecord = {
  model: 'nimbus-large',
  providerId: 'nimbus',
  modelSettings: {
    maxOutputTokens: 512,
    providerOptions: { nimbus: { tier: 'fast' }, cirrus: { seed: 7 } },
  },
  assemblyPolicy: 'whorl/default@3',
  rendererVersion: 'nimbus/json@1',
  budgetEstimatorVersion: 'whorl/chars-4@1',
  includeDate: false,
  dataNotice: true,
  slotBlockPosition: 'after',
  contextIntegrity: 'reconstructible',
  headNodeId: 'n1',
  assembledAt: 490,
  renderedHash: 'sha256:recorded',
  deviations: [],
  substitutions: [],
  reducerVersion: 'whorl/reducer@1',
  resolverVersions: [],
  toolSchemaVersions: [],
  placementPolicy: 'substitute',
  slotOrderingVersions: [],
  restatementSteps: { systemPrompt: 0, tools: 0, slots: 0 },
  includeInterrupted: false,
}

describe('the settings rows', () => {
  it("shows each provider's options, and says which were not sent", () => {
    const rows = settingRows(RECORD).filter(({ label }) => label.startsWith('modelSettings'))
    expect(rows).toStrictEqual([
      { label: 'modelSettings.maxOutputTokens', value: '512' },
      { label: 'modelSettings.providerOptions.nimbus', value: '{"tier":"fast"}' },
      {
        label: 'modelSettings.providerOptions.cirrus',
        value: '{"seed":7} (not sent: this step used nimbus)',
      },
    ])
  })
})
