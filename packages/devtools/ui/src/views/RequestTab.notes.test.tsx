/**
 * A guardrail's notes in the Request tab: the `notes` block of a rebuilt
 * request, and the record's own copy when the request could not be rebuilt.
 */

import type { RequestBlock, StepRecord } from '../../../dist/advanced.js'
import { render } from '@solidjs/testing-library'
import { describe, expect, it } from 'vitest'
import { Block, GuardrailNotes } from './RequestTab.jsx'

const NOTE = '<context source="guardrail:no-links">\nAnswer without a link.\n</context>'

/** What `context.assembled` states about a step, with no notes. */
const RECORD: StepRecord = {
  model: 'nimbus-large',
  providerId: 'nimbus',
  modelSettings: { maxOutputTokens: 512 },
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

describe('a guardrail note in the request', () => {
  it('marks the notes block with its region and a guardrail note mark', () => {
    const block: RequestBlock = {
      region: 'notes',
      role: 'user',
      parts: [{ kind: 'text', text: NOTE, bytes: NOTE.length }],
      bytes: NOTE.length,
    }
    const { container } = render(() => (
      <Block block={block} index={3} drifted={new Set()} onInspect={() => undefined} />
    ))
    expect(container.querySelector('.blk-region-notes')?.textContent).toBe('notes')
    expect(container.textContent).toContain('guardrail note')
    expect(container.textContent).toContain('Answer without a link.')
  })

  it('shows the recorded notes when the request could not be rebuilt', () => {
    const record: StepRecord = {
      ...RECORD,
      guardrailNotes: [{ guardrailId: 'no-links', text: NOTE }],
    }
    const { container } = render(() => <GuardrailNotes record={record} />)
    expect(container.textContent).toContain('guardrail notes · 1')
    expect(container.textContent).toContain('no-links')
    expect(container.textContent).toContain('Answer without a link.')
  })

  it('shows nothing for a step no retry came before', () => {
    const { container } = render(() => <GuardrailNotes record={RECORD} />)
    expect(container.textContent).toBe('')
  })
})
