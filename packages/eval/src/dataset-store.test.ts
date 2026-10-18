import { describe, expect, it } from 'vitest'
import {
  conversationId as toConversationId,
  nodeId as toNodeId,
  principalId,
  runId as toRunId,
  tenantId as toTenantId,
} from '@rrharvey/whorl-events'
import { inlineText } from '@rrharvey/whorl-run'
import type { EvalCase, RetentionBasis } from './case.js'
import { MemoryDatasetStore } from './dataset-store.js'

const TENANT = toTenantId('acme')
const OTHER_TENANT = toTenantId('globex')
const CONVERSATION = toConversationId('conv_1')
const DATASET = 'ds_1'

const BASIS: RetentionBasis = {
  kind: 'consent',
  assertedBy: principalId('usr_ops'),
  assertedAt: 1_770_000_000_000,
  survivesSourceErasure: false,
}

function aCase(caseId: string, over: Partial<EvalCase> = {}): EvalCase {
  return {
    caseId,
    datasetId: DATASET,
    tenantId: TENANT,
    provenance: {
      sourceTenantId: TENANT,
      sourceConversationId: CONVERSATION,
      sourceRunId: toRunId(`run_${caseId}`),
      sourceEntryNodeId: toNodeId(`node_${caseId}`),
      capturedAt: 1_770_000_000_000,
      capturedBy: principalId('usr_ops'),
    },
    basis: BASIS,
    content: {
      transcript: [{ role: 'user', parts: [inlineText('hello')] }],
      slots: [],
      slotsChangedMidRun: false,
      fixtures: [],
      reference: { outputs: [], terminal: { type: 'run.completed', stopReasons: ['end'] } },
      blobs: [{ hash: 'sha256:abc', bytes: new Uint8Array([1, 2, 3]) }],
    },
    ...over,
  }
}

async function store(): Promise<MemoryDatasetStore> {
  const made = new MemoryDatasetStore()
  await made.createDataset({ datasetId: DATASET, tenantId: TENANT, createdAt: 1 })
  return made
}

describe('MemoryDatasetStore', () => {
  it('bumps the dataset version on every case added', async () => {
    const held = await store()
    expect((await held.dataset(DATASET))?.version).toBe(1)

    const first = await held.addCase(aCase('case_1'))
    expect(first).toMatchObject({ ok: true, version: 2 })
    const second = await held.addCase(aCase('case_2'))
    expect(second).toMatchObject({ ok: true, version: 3 })
    expect((await held.dataset(DATASET))?.version).toBe(3)
  })

  it('refuses to overwrite a case, because cases are immutable', async () => {
    const held = await store()
    await held.addCase(aCase('case_1'))
    const again = await held.addCase(aCase('case_1'))

    expect(again).toStrictEqual({ ok: false, reason: 'case-exists' })
    // Nothing moved: a refused write is not a membership change.
    expect((await held.dataset(DATASET))?.version).toBe(2)
  })

  it('answers a second capture of the same exchange with the case already there', async () => {
    const held = await store()
    await held.addCase(aCase('case_1'))
    const retry = await held.addCase({ ...aCase('case_1'), caseId: 'case_retry' })

    expect(retry).toMatchObject({ ok: false, reason: 'duplicate' })
    // The case already there is what comes back, so a retry converges on one row.
    expect(!retry.ok && retry.reason === 'duplicate' && retry.case.caseId).toBe('case_1')
    expect((await held.dataset(DATASET))?.version).toBe(2)
  })

  it('keeps membership as intervals, so an old version still names what it held', async () => {
    const held = await store()
    await held.addCase(aCase('case_1'))
    await held.addCase(aCase('case_2'))
    await held.tombstoneCase('case_1', { tombstonedAt: 5, reason: 'host' })

    expect((await held.dataset(DATASET))?.version).toBe(4)
    expect(await held.members(DATASET)).toStrictEqual(['case_2'])
    // Version 3 is the membership a score written then ran over, and it still is.
    expect([...(await held.members(DATASET, 3))].toSorted()).toStrictEqual(['case_1', 'case_2'])
  })

  it('destroys a tombstoned case content and keeps everything else', async () => {
    const held = await store()
    await held.addCase(aCase('case_1'))
    await held.tombstoneCase('case_1', { tombstonedAt: 5, reason: 'source-erased' })

    const after = await held.case('case_1')
    expect(after?.content).toBeUndefined()
    expect(after?.tombstone).toStrictEqual({ tombstonedAt: 5, reason: 'source-erased' })
    // The row that says where the copy came from and why it was kept survives it.
    expect(after?.provenance.sourceRunId).toBe('run_case_1')
    expect(after?.basis).toStrictEqual(BASIS)
  })

  it('finds every case copied from one conversation', async () => {
    const held = await store()
    await held.addCase(aCase('case_1'))
    await held.addCase(
      aCase('case_2', {
        provenance: {
          ...aCase('case_2').provenance,
          sourceConversationId: toConversationId('conv_2'),
        },
      }),
    )

    const found = await held.casesFromSource(TENANT, CONVERSATION)
    expect(found.map((one) => one.caseId)).toStrictEqual(['case_1'])
  })

  it('records that a source was erased without deciding anything about it', async () => {
    const held = await store()
    await held.addCase(aCase('case_1'))
    expect(await held.recordSourceErased('case_1', 99)).toBe(true)

    const after = await held.case('case_1')
    expect(after?.sourceErasedAt).toBe(99)
    // Kept, because the store judges no basis. The case is still a member.
    expect(after?.tombstone).toBeUndefined()
    expect(await held.members(DATASET)).toStrictEqual(['case_1'])
  })

  it("refuses a case whose tenant is not the dataset's", async () => {
    const held = await store()
    const outcome = await held.addCase(aCase('case_1', { tenantId: OTHER_TENANT }))

    expect(outcome).toStrictEqual({ ok: false, reason: 'wrong-tenant' })
  })

  it('refuses a dataset id another tenant already has', async () => {
    const held = await store()

    // Handing this one back would tell the caller what the other tenant holds,
    // and would report a creation that never happened — every capture into it
    // then refusing as cross-tenant.
    await expect(
      held.createDataset({ datasetId: DATASET, tenantId: OTHER_TENANT, createdAt: 2 }),
    ).rejects.toThrow(/another tenant/)
    expect((await held.dataset(DATASET))?.tenantId).toBe(TENANT)
    // The same tenant asking twice still gets the one it has.
    expect(
      await held.createDataset({ datasetId: DATASET, tenantId: TENANT, createdAt: 2 }),
    ).toEqual(await held.dataset(DATASET))
  })
})
