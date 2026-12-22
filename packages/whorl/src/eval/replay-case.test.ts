import { beforeEach, describe, expect, it } from 'vitest'
import { MESSAGE_APPENDED, type MessageNode } from '../conversation/index.js'
import {
  conversationId as toConversationId,
  nodeId as toNodeId,
  runId as toRunId,
  toolCallId as toToolCallId,
} from '../events/index.js'
import { type StorageDriver } from '../log/index.js'
import { blobUri } from '../log/driver.js'
import { MemoryDriver } from '../memory/index.js'
import type { SlotDeclaration } from '../slots/index.js'
import {
  CONTEXT_ASSEMBLED,
  inlineText,
  readStream,
  TOOL_CALL_REQUESTED,
  type ContextAssembledPayload,
  type ToolCallRequestedPayload,
} from '../run/index.js'
import { sha256 } from '../run/content.js'
import type { EvalCase } from './case.js'
import { captureCase } from './capture.js'
import { MemoryDatasetStore } from './dataset-store.js'
import { replayCase } from './replay-case.js'
import { replayRun, ReplayError } from './replay.js'
import {
  BASIS,
  CONTEXT,
  countingTools,
  DATASET_ID,
  explodingTools,
  jsonRenderer,
  newDataset,
  NOW,
  recordSlotRun,
  REPLAY_SCOPE,
  MODEL_SETTINGS,
  scriptedModel,
  SECRET_HASH_KEY,
  SOURCE_SCOPE,
  TENANT,
  TICKET_SLOT,
  TICKET_TEXT,
  type ScriptedStep,
} from './replay.test-support.js'

/** The recording: the model reads the slot, searches, then answers from what it found. */
const SEARCHED: readonly ScriptedStep[] = [
  {
    text: 'reading the ticket',
    toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl-42' } }],
  },
  { text: 'the flaky test' },
]

let driver: StorageDriver
let store: MemoryDatasetStore

beforeEach(async () => {
  driver = new MemoryDriver()
  store = new MemoryDatasetStore()
  await newDataset(store)
})

/** Records a slot-holding run and promotes it, which is what a case is for. */
async function captured(script: readonly ScriptedStep[] = SEARCHED): Promise<string> {
  const { registry } = countingTools()
  const recorded = await recordSlotRun(driver, script, { tools: registry })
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
  if (!outcome.ok) throw new Error(`the test could not capture its case: ${outcome.code}`)
  return outcome.case.caseId
}

/**
 * A case whose slot held two keyed members, which is what a set-shaped slot
 * renders. Built by hand because the recording helper here pins a register.
 */
function setSlotCase(caseId: string, slot: string): EvalCase {
  return {
    caseId,
    datasetId: DATASET_ID,
    tenantId: TENANT,
    provenance: {
      sourceTenantId: TENANT,
      sourceConversationId: toConversationId('conv_long_gone'),
      sourceRunId: toRunId('run_source'),
      sourceEntryNodeId: toNodeId('node_entry'),
      capturedAt: NOW(),
      capturedBy: CONTEXT.principal,
    },
    basis: BASIS,
    content: {
      transcript: [{ role: 'user', parts: [inlineText('what do the docs say')] }],
      slots: [
        {
          slot,
          members: [
            { key: 'doc_a', member: { kind: 'value', value: inlineText('alpha') } },
            { key: 'doc_b', member: { kind: 'value', value: inlineText('beta') } },
          ],
        },
      ],
      slotsChangedMidRun: false,
      fixtures: [],
      reference: { outputs: [], terminal: { stopReasons: [] } },
      blobs: [],
    },
  }
}

/** What one run's first recipe recorded as the hash of its slot block. */
async function slotsHashOf(conversationId: string, runId: string): Promise<string | undefined> {
  const events = await readStream(driver, {
    scope: 'run',
    tenantId: TENANT,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    conversationId: conversationId as never,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    runId: runId as never,
  })
  const first = events.find((event) => event.type === CONTEXT_ASSEMBLED)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (first?.payload as ContextAssembledPayload | undefined)?.slots?.hash
}

/** The tool calls one run asked for, in order, off its own log. */
async function callsOf(runId: string): Promise<readonly string[]> {
  const events = await readStream(driver, {
    scope: 'run',
    tenantId: TENANT,
    conversationId: REPLAY_SCOPE.conversationId,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    runId: runId as never,
  })
  return (
    events
      .filter((event) => event.type === TOOL_CALL_REQUESTED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => (event.payload as ToolCallRequestedPayload).name)
  )
}

describe('replayCase', () => {
  it('runs a recording a bare replay refuses, and reaches the same tool calls', async () => {
    const { registry } = countingTools()
    const recorded = await recordSlotRun(driver, SEARCHED, { tools: registry })
    expect(recorded.status).toBe('completed')

    // Mode 1 turns this run down: the slot's member is folded from the source
    // conversation's own stream, and only the message path gets copied.
    await expect(
      replayRun({
        driver,
        source: { scope: SOURCE_SCOPE, runId: recorded.runId },
        into: REPLAY_SCOPE,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter: scriptedModel(SEARCHED),
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        now: NOW,
      }),
    ).rejects.toThrow('slot content')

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

    const { registry: replayTools, entered } = explodingTools()
    const replayed = await replayCase({
      driver,
      store,
      caseId: outcome.case.caseId,
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel(SEARCHED),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      slots: { declarations: [TICKET_SLOT] },
      tools: replayTools,
      now: NOW,
    })

    expect(replayed.result.status).toBe('completed')
    expect(replayed.seededSlotMembers).toBe(1)
    // The same call the recording made, answered from the recording. No handler
    // was reached, which is what a replay promises.
    expect(await callsOf(replayed.result.runId)).toStrictEqual(['search'])
    expect(entered).toStrictEqual([])
  })

  it('puts the slot the case carries back into the prompt', async () => {
    const caseId = await captured([{ text: 'the flaky test' }])
    const sent: string[] = []

    const replayed = await replayCase({
      driver,
      store,
      caseId,
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: {
        ...jsonRenderer,
        render(input) {
          sent.push(JSON.stringify(input.blocks))
          return jsonRenderer.render(input)
        },
      },
      adapter: scriptedModel([{ text: 'the flaky test' }]),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      slots: { declarations: [TICKET_SLOT] },
      now: NOW,
    })

    expect(replayed.result.status).toBe('completed')
    // What the hook pinned in the recording is in the replayed prompt, and it
    // got there from the case rather than from a stream this run can read.
    expect(sent.join('')).toContain(TICKET_TEXT)
  })

  it('names the case and the recording it came from, so a score can be traced either way', async () => {
    const caseId = await captured([{ text: 'the flaky test' }])
    const replayed = await replayCase({
      driver,
      store,
      caseId,
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel([{ text: 'the flaky test' }]),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      slots: { declarations: [TICKET_SLOT] },
      eval: { experimentRef: 'exp_1', variantId: 'v2', trialIndex: 3 },
      now: NOW,
    })

    const events = await readStream(driver, {
      scope: 'run',
      tenantId: TENANT,
      conversationId: REPLAY_SCOPE.conversationId,
      runId: replayed.result.runId,
    })
    expect(events[0]?.payload).toMatchObject({
      runKind: 'eval',
      eval: {
        sourceCaseRef: caseId,
        sourceRunId: replayed.case.provenance.sourceRunId,
        sourceConversationId: SOURCE_SCOPE.conversationId,
        experimentRef: 'exp_1',
        variantId: 'v2',
        trialIndex: 3,
      },
    })
  })

  it('refuses a slot the run declares run-scope, which has nowhere to be seeded', async () => {
    const caseId = await captured([{ text: 'the flaky test' }])

    await expect(
      replayCase({
        driver,
        store,
        caseId,
        into: REPLAY_SCOPE,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter: scriptedModel([{ text: 'nothing' }]),
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        slots: { declarations: [{ ...TICKET_SLOT, scope: 'run' }] },
        now: NOW,
      }),
    ).rejects.toThrow(ReplayError)
    expect(await driver.listStreams(REPLAY_SCOPE)).toStrictEqual([])
  })

  it('refuses when the run declares no slot for what the case holds', async () => {
    const caseId = await captured([{ text: 'the flaky test' }])

    await expect(
      replayCase({
        driver,
        store,
        caseId,
        into: REPLAY_SCOPE,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter: scriptedModel([{ text: 'nothing' }]),
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        now: NOW,
      }),
    ).rejects.toThrow('declares no such slot')
  })

  it('sends the slot block the recording sent, hash for hash', async () => {
    const { registry } = countingTools()
    const recorded = await recordSlotRun(driver, [{ text: 'the flaky test' }], { tools: registry })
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

    const replayed = await replayCase({
      driver,
      store,
      caseId: outcome.case.caseId,
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel([{ text: 'the flaky test' }]),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      slots: { declarations: [TICKET_SLOT] },
      tools: explodingTools().registry,
      now: NOW,
    })

    // The recipe hashes what the prompt's slot block held, so one equality says
    // the seeded state came back as the same members in the same order — which
    // "the text is in there somewhere" would not.
    expect(await slotsHashOf(REPLAY_SCOPE.conversationId, replayed.result.runId)).toBe(
      await slotsHashOf(SOURCE_SCOPE.conversationId, recorded.runId),
    )
  })

  it('seeds a set slot member by member, keys and all', async () => {
    const docs: SlotDeclaration = {
      name: 'docs',
      shape: 'set',
      member: 'value',
      scope: 'conversation',
      addBy: ['system'],
      removeBy: ['system'],
      onRemoved: 'silent',
    }
    expect(await store.addCase(setSlotCase('case_set', docs.name))).toMatchObject({ ok: true })
    const sent: string[] = []

    const replayed = await replayCase({
      driver,
      store,
      caseId: 'case_set',
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: {
        ...jsonRenderer,
        render(input) {
          sent.push(JSON.stringify(input.blocks))
          return jsonRenderer.render(input)
        },
      },
      adapter: scriptedModel([{ text: 'read both' }]),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      slots: { declarations: [docs] },
      now: NOW,
    })

    expect(replayed.result.status).toBe('completed')
    expect(replayed.seededSlotMembers).toBe(2)
    // Both members are in the prompt, which they only can be if each was seeded
    // under its own key. Written keyless they would be one `state.set` after
    // another, and a set ignores every one of them.
    expect(sent.join('')).toContain('alpha')
    expect(sent.join('')).toContain('beta')
  })

  it('refuses a slot the run declares the other shape from the one the case holds', async () => {
    expect(await store.addCase(setSlotCase('case_shape', TICKET_SLOT.name))).toMatchObject({
      ok: true,
    })

    // The declarations are configuration under test, so this is what a variant
    // that changed a slot's shape looks like. Seeded into a register the two
    // keyed members would both be dropped on the way back in, and the prompt
    // would be short by everything the slot held with nothing saying so.
    await expect(
      replayCase({
        driver,
        store,
        caseId: 'case_shape',
        into: REPLAY_SCOPE,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter: scriptedModel([{ text: 'nothing' }]),
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        slots: { declarations: [TICKET_SLOT] },
        now: NOW,
      }),
    ).rejects.toThrow('came out of the other shape')
    expect(await driver.listStreams(REPLAY_SCOPE)).toStrictEqual([])
  })

  it("answers from a fixture whose result was a blob, out of the case's own copy", async () => {
    // A recorded tool result too big for the event, kept beside the log. The
    // conversation it was written in does not exist here at all, so the only
    // way this can answer is out of the bytes the case brought with it.
    const bytes = new TextEncoder().encode('two hits, at length')
    const hash = sha256(bytes)
    const uri = blobUri(hash)
    const built: EvalCase = {
      caseId: 'case_blob',
      datasetId: DATASET_ID,
      tenantId: TENANT,
      provenance: {
        sourceTenantId: TENANT,
        sourceConversationId: toConversationId('conv_long_gone'),
        sourceRunId: toRunId('run_source'),
        sourceEntryNodeId: toNodeId('node_entry'),
        capturedAt: NOW(),
        capturedBy: CONTEXT.principal,
      },
      basis: BASIS,
      content: {
        transcript: [{ role: 'user', parts: [inlineText('find me something')] }],
        slots: [],
        slotsChangedMidRun: false,
        fixtures: [
          {
            sourceRunId: toRunId('run_source'),
            sourceToolCallId: toToolCallId('call_source'),
            name: 'search',
            arguments: { query: 'whorl-42' },
            outcome: {
              kind: 'result',
              isError: false,
              result: {
                kind: 'ref',
                mediaType: 'text/plain',
                bytes: bytes.length,
                hash,
                tags: ['tool-io'],
                uri,
              },
            },
          },
        ],
        reference: { outputs: [], terminal: { stopReasons: [] } },
        blobs: [{ hash, bytes }],
      },
    }
    expect(await store.addCase(built)).toMatchObject({ ok: true })

    const { registry, entered } = explodingTools()
    const replayed = await replayCase({
      driver,
      store,
      caseId: built.caseId,
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel(SEARCHED),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      tools: registry,
      now: NOW,
    })

    expect(replayed.result.status).toBe('completed')
    expect(entered).toStrictEqual([])
    // The bytes were written into the eval conversation before anything read
    // them, and the same address found them there.
    expect(await driver.readBlob(REPLAY_SCOPE, uri)).toStrictEqual(bytes)

    const events = await readStream(driver, {
      scope: 'conversation',
      tenantId: TENANT,
      conversationId: REPLAY_SCOPE.conversationId,
    })
    const answers = events
      .filter((event) => event.type === MESSAGE_APPENDED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as MessageNode)
      .filter((node) => node.role === 'tool')
    expect(answers).toHaveLength(1)
    const [part] = answers[0]?.parts ?? []
    expect(part?.kind === 'inline' && part.data).toBe('two hits, at length')
  })

  it('refuses a case whose recording wrote its slot block again after the first step', async () => {
    const { registry } = countingTools()
    const recorded = await recordSlotRun(driver, SEARCHED, { tools: registry, pinAtStep: 1 })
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
    // Capture keeps the case and records the fact, because the run's own stream
    // is the only place that answer is and it may be gone by the time it matters.
    expect(outcome.case.content?.slotsChangedMidRun).toBe(true)

    await expect(
      replayCase({
        driver,
        store,
        caseId: outcome.case.caseId,
        into: REPLAY_SCOPE,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter: scriptedModel(SEARCHED),
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        slots: { declarations: [TICKET_SLOT] },
        now: NOW,
      }),
    ).rejects.toThrow('slot block again')
  })

  it('refuses a case whose copies were destroyed', async () => {
    const caseId = await captured([{ text: 'the flaky test' }])
    await store.tombstoneCase(caseId, { tombstonedAt: NOW(), reason: 'source-erased' })

    await expect(
      replayCase({
        driver,
        store,
        caseId,
        into: REPLAY_SCOPE,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter: scriptedModel([{ text: 'nothing' }]),
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        slots: { declarations: [TICKET_SLOT] },
        now: NOW,
      }),
    ).rejects.toThrow('nothing left to run')
  })

  it('refuses to write into the conversation the case was copied from', async () => {
    const caseId = await captured([{ text: 'the flaky test' }])

    await expect(
      replayCase({
        driver,
        store,
        caseId,
        into: SOURCE_SCOPE,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter: scriptedModel([{ text: 'nothing' }]),
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        slots: { declarations: [TICKET_SLOT] },
        now: NOW,
      }),
    ).rejects.toThrow('may not write into the conversation')
  })

  it('runs a case whose source conversation has been destroyed', async () => {
    const caseId = await captured([{ text: 'the flaky test' }])

    const streams = await driver.listStreams(SOURCE_SCOPE)
    const verified = await Promise.all(
      streams.map(async (stream) => {
        const records = await driver.read(stream, 1, 4096)
        return { stream, tailSeq: records.at(-1)?.seq ?? 0 }
      }),
    )
    await driver.destroyConversation(SOURCE_SCOPE, verified)

    const replayed = await replayCase({
      driver,
      store,
      caseId,
      into: { tenantId: TENANT, conversationId: toConversationId('conv_after') },
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel([{ text: 'the flaky test' }]),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      slots: { declarations: [TICKET_SLOT] },
      now: NOW,
    })

    // The case is the copy, so nothing here reads the source at all.
    expect(replayed.result.status).toBe('completed')
    expect(replayed.seededMessages).toBe(1)
  })
})
