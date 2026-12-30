import { beforeEach, describe, expect, it } from 'vitest'
import {
  conversationId as toConversationId,
  runId as toRunId,
  tenantId as toTenantId,
  type ContentPart,
} from '../events/index.js'
import { openConversation } from '../conversation/index.js'
import { type StorageDriver, type VerifiedTail } from '../log/index.js'
import { blobUri } from '../log/driver.js'
import { MemoryDriver } from '../memory/index.js'
import { sha256 } from '../run/content.js'
import { toolRegistry } from '../tools/index.js'
import type { EvalCase } from './case.js'
import { captureCase } from './capture.js'
import { MemoryDatasetStore, type AddCaseOutcome } from './dataset-store.js'
import {
  BASIS,
  CONTEXT,
  countingTools,
  DATASET_ID,
  failingTools,
  newDataset,
  NOW,
  recordRun,
  recordSlotRun,
  SEARCH,
  SECRET_HASH_KEY,
  SOURCE_SCOPE,
  STORM_CALLED,
  TENANT,
  TICKET_TEXT,
  type ScriptedStep,
} from './replay.test-support.js'

/** The recording every test here captures: the model searches, then answers. */
const SEARCHED: readonly ScriptedStep[] = [
  { text: 'looking', toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl' } }] },
  { text: 'two hits' },
]

let driver: StorageDriver
let store: MemoryDatasetStore

beforeEach(async () => {
  driver = new MemoryDriver()
  store = new MemoryDatasetStore()
  await newDataset(store)
})

/** Removes every stream and blob the source conversation has, the way an erasure does. */
async function destroySource(): Promise<void> {
  const streams = await driver.listStreams(SOURCE_SCOPE)
  const verified: VerifiedTail[] = []
  for (const stream of streams) {
    let tailSeq = 0
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const batch = await driver.read(stream, tailSeq + 1, 256)
      if (batch.length === 0) break
      tailSeq = batch.at(-1)?.seq ?? tailSeq
    }
    verified.push({ stream, tailSeq })
  }
  await driver.destroyConversation(SOURCE_SCOPE, verified)
}

/** Whatever text a message's parts hold, for a part written inline. */
function textOf(parts: readonly ContentPart[]): string {
  return parts.map((part) => (part.kind === 'inline' ? part.data : part.kind)).join('')
}

/**
 * A store that erases the source the moment the case row lands.
 *
 * That is the window capture's second check exists for, and the only way to
 * stand in it on purpose: the copy is written and the conversation it was taken
 * out of is gone before capture looks again.
 */
class ErasingStore extends MemoryDatasetStore {
  override async addCase(evalCase: EvalCase): Promise<AddCaseOutcome> {
    const added = await super.addCase(evalCase)
    await destroySource()
    return added
  }
}

describe('captureCase', () => {
  it('round-trips a captured case through the store', async () => {
    const { registry } = countingTools()
    const recorded = await recordRun(driver, SEARCHED, registry)

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })

    expect(outcome).toMatchObject({ ok: true, written: true, datasetVersion: 2 })
    if (!outcome.ok) return

    const read = await store.case(outcome.case.caseId)
    expect(read).toStrictEqual(outcome.case)
    expect(read?.provenance.sourceRunId).toBe(recorded.runId)
    expect(read?.provenance.sourceConversationId).toBe(SOURCE_SCOPE.conversationId)
    expect(read?.basis).toStrictEqual(BASIS)
    // One exchange: the user's message on the way in, and what the run wrote on
    // the way out — the assistant's two messages and the tool's result.
    expect(read?.content?.transcript.map((one) => one.role)).toStrictEqual(['user'])
    expect(read?.content?.reference.outputs.map((one) => one.role)).toStrictEqual([
      'assistant',
      'tool',
      'assistant',
    ])
    expect(read?.content?.reference.terminal).toMatchObject({
      type: 'run.completed',
      stepCount: 2,
      stopReasons: ['tool-use', 'end'],
    })
    expect(read?.content?.fixtures.map((one) => one.name)).toStrictEqual(['search'])
    expect(await store.members(DATASET_ID)).toStrictEqual([outcome.case.caseId])
  })

  it('refuses with no asserted basis, and the refusal says so', async () => {
    const { registry } = countingTools()
    const recorded = await recordRun(driver, SEARCHED, registry)

    // A basis arriving as data, with the one field that has no default missing.
    // The type refuses this at compile time; this is the runtime half.
    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      basis: { kind: 'consent', assertedBy: CONTEXT.principal, assertedAt: 1 } as typeof BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })

    expect(outcome).toMatchObject({ ok: false, code: 'no-retention-basis' })
    // A case captured without one never existed: nothing was written at all.
    expect(await store.members(DATASET_ID)).toStrictEqual([])
    expect((await store.dataset(DATASET_ID))?.version).toBe(1)
  })

  it('carries the slot state its source step had', async () => {
    const recorded = await recordSlotRun(driver, [{ text: 'the flaky test' }])

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })

    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const slots = outcome.case.content?.slots ?? []
    expect(slots).toHaveLength(1)
    expect(slots[0]?.slot).toBe('ticket')
    const [member] = slots[0]?.members ?? []
    expect(member?.member.kind).toBe('value')
    expect(member?.member.kind === 'value' && member.member.value.kind === 'inline').toBe(true)
    expect(
      member?.member.kind === 'value' &&
        member.member.value.kind === 'inline' &&
        member.member.value.data,
    ).toBe(TICKET_TEXT)
  })

  it('copies blobs rather than referencing them, so the case survives the source going', async () => {
    // The model answers with a reference to a blob rather than words in the
    // event, which is what a large answer looks like on the log.
    const bytes = new TextEncoder().encode('a long answer, kept beside the log rather than in it')
    const hash = sha256(bytes)
    const uri = await driver.putBlob(SOURCE_SCOPE, { hash, bytes })
    const answer: ContentPart = {
      kind: 'ref',
      mediaType: 'text/plain',
      bytes: bytes.length,
      hash,
      tags: ['model-output'],
      uri,
    }

    const { registry } = countingTools()
    const script: readonly ScriptedStep[] = [
      SEARCHED[0] ?? { text: 'looking' },
      { text: 'here it is', parts: [answer] },
    ]
    const recorded = await recordRun(driver, script, registry)
    expect(recorded.status).toBe('completed')

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    expect(outcome).toMatchObject({ ok: true })
    if (!outcome.ok) return

    await destroySource()

    // The source's namespace is gone, and the case still has the bytes.
    expect(await driver.readBlob(SOURCE_SCOPE, uri)).toBeUndefined()
    const read = await store.case(outcome.case.caseId)
    expect(read?.content?.blobs.find((one) => one.hash === hash)?.bytes).toStrictEqual(bytes)
    // The part was copied untouched, because its address holds no conversation:
    // put those bytes under that hash anywhere and the same part resolves there.
    const output = read?.content?.reference.outputs.at(-1)
    expect(output?.parts[0]).toMatchObject({ kind: 'ref', uri })
    expect(uri).toBe(blobUri(hash))
  })

  it('copies a slot value a tool wrote from a blob, so a replay can write it again', async () => {
    const bytes = new TextEncoder().encode('a note too long to keep in the event')
    const hash = sha256(bytes)
    const uri = await driver.putBlob(SOURCE_SCOPE, { hash, bytes })
    const note: ContentPart = {
      kind: 'ref',
      mediaType: 'text/plain',
      bytes: bytes.length,
      hash,
      tags: [],
      uri,
    }
    const registry = toolRegistry([
      {
        declaration: SEARCH,
        run: () => ({
          content: 'two hits',
          slots: [{ op: 'state.set', slot: 'open-note', member: { kind: 'value', value: note } }],
        }),
      },
    ])
    const recorded = await recordRun(driver, SEARCHED, registry)
    expect(recorded.status).toBe('completed')

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    if (!outcome.ok) throw new Error('capture should have succeeded')
    await destroySource()

    const read = await store.case(outcome.case.caseId)
    expect(read?.content?.blobs.find((one) => one.hash === hash)?.bytes).toStrictEqual(bytes)
  })

  it('reads a slot block the recording wrote out to a blob', async () => {
    // Past the cutoff the recipe writes its slot block beside the log rather
    // than into the event, so the case has to fetch it while the source is
    // still there.
    const recorded = await recordSlotRun(driver, [{ text: 'the flaky test' }], {
      blobStatementsOver: 1,
    })

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    expect(outcome).toMatchObject({ ok: true })
    if (!outcome.ok) return

    await destroySource()

    const member = (await store.case(outcome.case.caseId))?.content?.slots[0]?.members[0]?.member
    expect(member?.kind === 'value' && member.value.kind === 'inline' && member.value.data).toBe(
      TICKET_TEXT,
    )
  })

  it('does not bump the version when the same exchange is captured twice', async () => {
    const { registry } = countingTools()
    const recorded = await recordRun(driver, SEARCHED, registry)
    const ask = () =>
      captureCase({
        driver,
        store,
        datasetId: DATASET_ID,
        source: { scope: SOURCE_SCOPE, runId: recorded.runId },
        basis: BASIS,
        capturedBy: CONTEXT.principal,
        now: NOW,
      })

    const first = await ask()
    const second = await ask()

    expect(first).toMatchObject({ ok: true, written: true })
    expect(second).toMatchObject({ ok: true, written: false, datasetVersion: 2 })
    expect(first.ok && second.ok && first.case.caseId === second.case.caseId).toBe(true)
    expect(await store.members(DATASET_ID)).toHaveLength(1)
  })

  it('refuses to copy out of a conversation whose owner has asked for it to go', async () => {
    const { registry } = countingTools()
    const recorded = await recordRun(driver, SEARCHED, registry)

    const conversation = await openConversation(driver, SOURCE_SCOPE, {
      secretHashKey: SECRET_HASH_KEY,
      now: NOW,
    })
    const marked = await conversation.markDeleted({ ...CONTEXT, reason: 'user-request' })
    await conversation.close()
    expect(marked.ok).toBe(true)

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })

    // The bytes are all still there. What stops the copy is the mark.
    expect(outcome).toMatchObject({ ok: false, code: 'source-deleted' })
    expect(await store.members(DATASET_ID)).toStrictEqual([])
  })

  it('refuses a run whose conversation has already been destroyed', async () => {
    const { registry } = countingTools()
    const recorded = await recordRun(driver, SEARCHED, registry)
    await destroySource()

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })

    // Nothing is left to read, so the run has no recipe and no entry point.
    expect(outcome).toMatchObject({ ok: false, code: 'nothing-assembled' })
    expect(await store.members(DATASET_ID)).toStrictEqual([])
  })

  it('destroys the copy when the source is destroyed while the capture runs', async () => {
    const { registry } = countingTools()
    const recorded = await recordRun(driver, SEARCHED, registry)
    const erasing = new ErasingStore()
    await newDataset(erasing)

    const outcome = await captureCase({
      driver,
      store: erasing,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })

    // A destroyed conversation has no mark left to read — the record carrying
    // it went with everything else — so the empty stream is the only answer
    // there is. Without reading it that way the capture would report success
    // over a copy of bytes that had just been erased.
    expect(outcome).toMatchObject({ ok: false, code: 'source-deleted' })
    const [caseId] = [...(await erasing.casesFromSource(TENANT, SOURCE_SCOPE.conversationId))]
    expect(caseId?.content).toBeUndefined()
    expect(caseId?.tombstone?.reason).toBe('source-erased')
    expect(await erasing.members(DATASET_ID)).toStrictEqual([])
  })

  it('refuses to re-capture an exchange whose case was destroyed', async () => {
    const { registry } = countingTools()
    const recorded = await recordRun(driver, SEARCHED, registry)
    const ask = () =>
      captureCase({
        driver,
        store,
        datasetId: DATASET_ID,
        source: { scope: SOURCE_SCOPE, runId: recorded.runId },
        basis: BASIS,
        capturedBy: CONTEXT.principal,
        now: NOW,
      })

    const first = await ask()
    if (!first.ok) throw new Error(first.code)
    // A host withdrawing the reason it held the copy under. The source is still
    // there, so nothing upstream of the dedupe refuses the second attempt.
    await store.tombstoneCase(first.case.caseId, {
      tombstonedAt: NOW(),
      reason: 'basis-withdrawn',
    })

    const second = await ask()

    // Not re-copying is right; calling it a success is not. The row is here and
    // there is nothing behind it, which is a different answer from "already
    // captured".
    expect(second).toMatchObject({ ok: false, code: 'case-tombstoned' })
  })

  it('copies the skills a message called, text and all', async () => {
    const recorded = await recordRun(driver, SEARCHED, failingTools(), { skills: [STORM_CALLED] })
    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    if (!outcome.ok) throw new Error(outcome.code)
    expect(outcome.case.content?.transcript[0]?.skills).toStrictEqual([STORM_CALLED])
  })

  it('copies what makes a message more than its text', async () => {
    const recorded = await recordRun(driver, SEARCHED, failingTools())

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    if (!outcome.ok) throw new Error(outcome.code)

    // Without these a case is a flat list of texts: nothing says which call the
    // assistant asked for, which answer belongs to it, or that the answer was a
    // failure — and a scorer reading the reference outputs needs all three.
    const outputs = outcome.case.content?.reference.outputs ?? []
    const asked = outputs.find((one) => one.role === 'assistant')
    expect(asked?.toolCalls?.map((call) => call.name)).toStrictEqual(['search'])
    const answered = outputs.find((one) => one.role === 'tool')
    expect(answered?.toolCallId).toBe(asked?.toolCalls?.[0]?.toolCallId)
    expect(answered?.isError).toBe(true)
  })

  it('does not count a hook’s message as both transcript and output', async () => {
    // A retrieval hook that puts what it found on the path before the first
    // step assembles. The run wrote that message, and the prompt was built from
    // it — so it is the last thing in the transcript and not an output.
    const found = 'found: ticket whorl-42'
    const recorded = await recordSlotRun(driver, [{ text: 'the flaky test' }], { announce: found })

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    if (!outcome.ok) throw new Error(outcome.code)

    const content = outcome.case.content
    expect(content?.transcript.map((one) => one.role)).toStrictEqual(['user', 'system'])
    expect(textOf(content?.transcript.at(-1)?.parts ?? [])).toBe(found)
    // Counted once. Counted twice, a scorer walking the replay's answers against
    // these would compare the model's first answer to the hook's message and
    // every pair after that would be one out.
    expect(content?.reference.outputs.map((one) => one.role)).toStrictEqual(['assistant'])
  })

  it('refuses a dataset in another tenant', async () => {
    const { registry } = countingTools()
    const recorded = await recordRun(driver, SEARCHED, registry)
    await store.createDataset({
      datasetId: 'ds_elsewhere',
      tenantId: toTenantId('globex'),
      createdAt: 1,
    })

    const outcome = await captureCase({
      driver,
      store,
      datasetId: 'ds_elsewhere',
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })

    expect(outcome).toMatchObject({ ok: false, code: 'cross-tenant-capture' })
  })

  it('refuses a run that never assembled a step', async () => {
    const { registry } = countingTools()
    await recordRun(driver, SEARCHED, registry, {
      scope: { tenantId: TENANT, conversationId: toConversationId('conv_other') },
    })

    const outcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: toRunId('run_never') },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })

    expect(outcome).toMatchObject({ ok: false, code: 'nothing-assembled' })
  })
})
