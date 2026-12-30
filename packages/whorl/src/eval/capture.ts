/**
 * Capture: promoting one recorded exchange into a case.
 *
 * Everything the case needs is copied. The transcript up to the entry point,
 * the slot members the prompt held there, the recorded tool calls, what the run
 * produced, and the bytes of every blob any of those point at. Nothing is left
 * as a reference into the operational log, because log retention is bounded and
 * a suite must not be — and because a dataset that pinned bytes in place would
 * make erasing a person's conversation wait on a suite.
 *
 * **Copying blobs is nearly free**, and one fact is why: a blob's address is
 * `blob:` plus the content hash, with no conversation in it. So a `ContentPart`
 * that points at one is copied untouched and resolves in whatever namespace
 * later holds those bytes under that hash. Nothing rewrites a part, here or at
 * replay.
 *
 * **Capture is all or nothing.** A blob it cannot read refuses the whole case
 * rather than writing one with a hole in it. A hole would come back weeks later
 * as a fixture miss inside a replay, which is exactly what promoting the
 * exchange was meant to prevent.
 *
 * **Capture refuses without an asserted retention basis.** What counts as a
 * valid one is a legal question this framework does not answer. What it can
 * refuse is to hold a copy of someone's content that nothing claims a reason to
 * hold, and a case captured without a claim is not one to be re-litigated
 * later — it never existed.
 */

import { MESSAGE_APPENDED, pathTo, type MessageNode } from '../conversation/index.js'
import { applyEvent, EMPTY_TREE } from '../conversation/fold.js'
import {
  ulid,
  type ContentHash,
  type ContentPart,
  type DurableEvent,
  type PrincipalId,
} from '../events/index.js'
import { type BlobRecord, type StorageDriver } from '../log/index.js'
import { blobHash } from '../log/driver.js'
import {
  hasValue,
  isStated,
  MODEL_RESPONSE_COMPLETED,
  readStatement,
  readStream,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  type ContextAssembledPayload,
  type Failure,
  type ModelResponseCompletedPayload,
  type RenderedSlot,
  type RunCompletedPayload,
} from '../run/index.js'
import type {
  CaseId,
  CaseMessage,
  CaseTerminal,
  DatasetId,
  EvalCase,
  RetentionBasis,
} from './case.js'
import type { DatasetStore } from './dataset-store.js'
import { entryNodeOf, recipesIn, slotsChangedMidRun } from './entry.js'
import { loadFixtures, type Fixture } from './fixtures.js'
import type { RunAddress } from './replay.js'

/**
 * What capturing a recorded run as a case needs: the run, the dataset, and the
 * basis for keeping its content.
 *
 * @stable
 */
export interface CaptureRequest {
  readonly driver: StorageDriver
  readonly store: DatasetStore
  readonly datasetId: DatasetId
  /** The recorded run to promote, and the conversation whose streams and blobs hold it. */
  readonly source: RunAddress
  /**
   * The host's claim that it has a reason to keep this copy. Required: there is
   * no capture without one, and no default that could stand in for a host that
   * has not decided.
   */
  readonly basis: RetentionBasis
  /** Who ran the capture. Recorded on the case beside when. */
  readonly capturedBy: PrincipalId
  /** Minted when left out. Callers pass one only to make a test's ids readable. */
  readonly caseId?: CaseId
  /** Injectable so tests get deterministic timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * Why a capture was refused.
 *
 * Nothing was written in any of these but the last kind of `source-deleted`:
 * a mark that landed while the capture was reading leaves a case that was
 * written and then destroyed again, which is two membership changes.
 *
 * @stable
 */
export type CaptureRefusal =
  /** The basis arrived as data and is not one: no kind, no principal, or no answer about erasure. */
  | 'no-retention-basis'
  | 'unknown-dataset'
  /** A case belongs to one tenant. A dataset in another one is not a place this exchange can go. */
  | 'cross-tenant-capture'
  /** The run never assembled a step, so there is no exchange to cut. */
  | 'nothing-assembled'
  /** The entry point is not in the source conversation's tree. */
  | 'entry-not-in-tree'
  /** The source is marked deleted, or was erased while the capture ran. */
  | 'source-deleted'
  /**
   * This exchange was captured before and that case's copies have since been
   * destroyed. Handing the caller the empty row as a success would read as
   * "already captured" when what happened is "captured and then erased".
   */
  | 'case-tombstoned'
  /** A blob something copied points at could not be read. */
  | 'missing-blob'
  /** The recipe put its slot block in a blob that has since gone, or pointed at a step that never stated one. */
  | 'unreadable-slots'
  | 'store-refused'

/**
 * Whether a run was captured as a case, and if not, why.
 *
 * @stable
 */
export type CaptureOutcome =
  | {
      readonly ok: true
      readonly case: EvalCase
      /** The dataset's version now. It went up by one exactly when `written` is true. */
      readonly datasetVersion: number
      /**
       * False when this exchange had already been captured into this dataset
       * and the case already there is what came back. A retried capture
       * converges to one row rather than churning the version.
       */
      readonly written: boolean
    }
  | { readonly ok: false; readonly code: CaptureRefusal; readonly message: string }

/**
 * Promotes one recorded exchange into a case in `datasetId`.
 *
 * @stable
 */
export async function captureCase(request: CaptureRequest): Promise<CaptureOutcome> {
  const { driver, store, datasetId, source } = request
  const now = request.now ?? Date.now

  if (!isBasis(request.basis)) {
    return refuse(
      'no-retention-basis',
      'capture needs an asserted reason to keep a copy: a kind, who asserted it, when, and' +
        ' whether it outlives erasure of what it was copied from',
    )
  }

  const dataset = await store.dataset(datasetId)
  if (dataset === undefined) {
    return refuse('unknown-dataset', `no dataset ${datasetId} to capture into`)
  }
  if (dataset.tenantId !== source.scope.tenantId) {
    return refuse(
      'cross-tenant-capture',
      `a case stays in its source's tenant, and dataset ${datasetId} is in ${dataset.tenantId},` +
        ` not ${source.scope.tenantId}`,
    )
  }

  const runEvents = await readStream(driver, {
    scope: 'run',
    tenantId: source.scope.tenantId,
    conversationId: source.scope.conversationId,
    runId: source.runId,
  })
  const recipes = recipesIn(runEvents)
  const entryNodeId = entryNodeOf(recipes)
  if (entryNodeId === undefined) {
    return refuse(
      'nothing-assembled',
      `run ${source.runId} never assembled a step, so there is no exchange to capture`,
    )
  }

  const already = await store.capturedFrom(datasetId, source.runId, entryNodeId)
  if (already !== undefined) {
    if (already.tombstone !== undefined) {
      return refuse(
        'case-tombstoned',
        `this exchange was captured as case ${already.caseId}, whose copies were destroyed on` +
          ` ${already.tombstone.tombstonedAt} because ${already.tombstone.reason} — so there is a` +
          ` row here and nothing behind it`,
      )
    }
    return { ok: true, case: already, datasetVersion: dataset.version, written: false }
  }

  const conversationStream = {
    scope: 'conversation',
    tenantId: source.scope.tenantId,
    conversationId: source.scope.conversationId,
  } as const
  const conversationEvents = await readStream(driver, conversationStream)
  let tree = EMPTY_TREE
  for (const event of conversationEvents) tree = applyEvent(tree, event)

  // Asked before anything is copied. A conversation whose owner has already
  // asked for it to go is not one to take a fresh copy out of.
  if (tree.deleted) {
    return refuse(
      'source-deleted',
      `conversation ${source.scope.conversationId} is marked deleted, so nothing may be copied out of it`,
    )
  }

  const path = pathTo(tree, entryNodeId)
  if (path.length === 0) {
    return refuse(
      'entry-not-in-tree',
      `run ${source.runId} assembled from node ${entryNodeId}, which the source conversation does not hold`,
    )
  }

  const slots = await entrySlots(driver, source, recipes[0]?.slots)
  if (slots === undefined) {
    return refuse(
      'unreadable-slots',
      `run ${source.runId} recorded a slot block this build cannot read back, so the case could` +
        ` not carry the state its prompt had`,
    )
  }

  const fixtureSet = await loadFixtures(driver, source.scope, source.runId)
  const terminal = terminalOf(runEvents)

  const transcript = path.map(toCaseMessage)
  const outputs = appendedBy(
    runEvents,
    conversationEvents,
    new Set(path.map((node) => node.nodeId)),
  )
  const blobs = await copyBlobs(driver, source, [
    ...partsOfMessages(transcript),
    ...partsOfMessages(outputs),
    ...partsOfSlots(slots),
    ...partsOfFixtures(fixtureSet.fixtures),
  ])
  if (blobs === undefined) {
    return refuse(
      'missing-blob',
      `a blob run ${source.runId} referenced could not be read, and a case with a hole in it` +
        ` would come back as a fixture miss inside a replay weeks later`,
    )
  }

  const evalCase: EvalCase = {
    caseId: request.caseId ?? `case_${ulid(now())}`,
    datasetId,
    tenantId: source.scope.tenantId,
    provenance: {
      sourceTenantId: source.scope.tenantId,
      sourceConversationId: source.scope.conversationId,
      sourceRunId: source.runId,
      sourceEntryNodeId: entryNodeId,
      capturedAt: now(),
      capturedBy: request.capturedBy,
    },
    basis: request.basis,
    content: {
      transcript,
      slots,
      slotsChangedMidRun: slotsChangedMidRun(recipes),
      fixtures: fixtureSet.fixtures,
      reference: { outputs, terminal },
      blobs,
    },
  }

  const added = await store.addCase(evalCase)
  if (!added.ok) {
    if (added.reason === 'duplicate') {
      return { ok: true, case: added.case, datasetVersion: dataset.version, written: false }
    }
    return refuse('store-refused', `the dataset store refused the case: ${added.reason}`)
  }

  // Asked again now the copy exists, because the erasure could have landed
  // while this was reading. A copy taken across that line goes the same way the
  // source is going.
  //
  // Two answers mean erased, and the empty one is the harder of the two: a
  // conversation that was destroyed has no records left, so there is no mark to
  // read and an empty fold is not a deleted one. This capture read the exchange
  // out of that same stream a moment ago, which is the proof it was not always
  // empty.
  const after = await readStream(driver, conversationStream)
  let recheck = EMPTY_TREE
  for (const event of after) recheck = applyEvent(recheck, event)
  if (after.length === 0 || recheck.deleted) {
    await store.recordSourceErased(evalCase.caseId, recheck.deletedAt ?? now())
    await store.tombstoneCase(evalCase.caseId, {
      tombstonedAt: now(),
      reason: 'source-erased',
    })
    return refuse(
      'source-deleted',
      `conversation ${source.scope.conversationId} was erased while the capture ran, so the copy` +
        ` it took was destroyed again`,
    )
  }

  return { ok: true, case: added.case, datasetVersion: added.version, written: true }
}

function refuse(code: CaptureRefusal, message: string): CaptureOutcome {
  return { ok: false, code, message }
}

/**
 * Whether a basis is one at all.
 *
 * Nothing here judges whether the reason is a good one — that is the legal
 * question the framework does not answer. It checks only that a host actually
 * said something, including the one answer that has no default:
 * `survivesSourceErasure`. A host that decided and a host that forgot must not
 * produce the same row, so an absent answer is no basis rather than a false one.
 */
function isBasis(basis: RetentionBasis | undefined): boolean {
  if (basis === undefined) return false
  if (typeof basis.kind !== 'string' || basis.kind.length === 0) return false
  if (typeof basis.assertedBy !== 'string' || basis.assertedBy.length === 0) return false
  if (typeof basis.assertedAt !== 'number') return false
  return typeof basis.survivesSourceErasure === 'boolean'
}

/**
 * The slot members the recorded prompt held at the entry point.
 *
 * `undefined` means the block was recorded and cannot be read back — a blob
 * that has gone, or a first step that pointed at a statement instead of making
 * one. Both are a case that could not carry what its prompt had, which is a
 * refusal rather than an empty slot.
 */
async function entrySlots(
  driver: StorageDriver,
  source: RunAddress,
  slots: ContextAssembledPayload['slots'],
): Promise<readonly RenderedSlot[] | undefined> {
  if (slots === undefined) return []
  if (hasValue(slots)) return slots.value
  if (!isStated(slots)) return undefined
  return readStatement(driver, source.scope, slots)
}

/** A copied message: the node's own fields, minus the ids that belong to the tree it came from. */
function toCaseMessage(node: MessageNode): CaseMessage {
  return {
    role: node.role,
    parts: node.parts,
    ...(node.skills === undefined ? {} : { skills: node.skills }),
    ...(node.interrupted === undefined ? {} : { interrupted: node.interrupted }),
    ...(node.reasoning === undefined ? {} : { reasoning: node.reasoning }),
    ...(node.toolCalls === undefined ? {} : { toolCalls: node.toolCalls }),
    ...(node.toolCallId === undefined ? {} : { toolCallId: node.toolCallId }),
    ...(node.isError === undefined ? {} : { isError: node.isError }),
    ...(node.fromToolCall === undefined ? {} : { fromToolCall: node.fromToolCall }),
  }
}

/**
 * Every message the run appended after the entry point, oldest first.
 *
 * The run's own output is not on its stream — it rides `message.appended` on the
 * conversation. What ties the two together is `causedBy`: the writer threads the
 * chain across the streams, so a message the run wrote names an event on the
 * run's stream as its cause. That covers the model's messages and the tool
 * results alike, which one join on the response event would not.
 *
 * `inTranscript` is the cut. A pre-assembly hook can append a message before the
 * run assembles, and that message is both something the run wrote and part of
 * the path the prompt was built from — so it is already in the transcript, and
 * counting it here too would leave a scorer comparing the hook's message against
 * the model's first answer.
 */
function appendedBy(
  runEvents: readonly DurableEvent[],
  conversationEvents: readonly DurableEvent[],
  inTranscript: ReadonlySet<string>,
): readonly CaseMessage[] {
  const ours = new Set(runEvents.map((event) => event.id))
  const outputs: CaseMessage[] = []
  for (const event of conversationEvents) {
    if (event.type !== MESSAGE_APPENDED || event.causedBy === undefined) continue
    if (!ours.has(event.causedBy)) continue
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    if (inTranscript.has((event.payload as MessageNode).nodeId)) continue
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    outputs.push(toCaseMessage(event.payload as MessageNode))
  }
  return outputs
}

/** How the run ended, and why each model response stopped. */
function terminalOf(runEvents: readonly DurableEvent[]): CaseTerminal {
  const stopReasons: string[] = []
  let terminal: CaseTerminal = { stopReasons }

  for (const event of runEvents) {
    if (event.type === MODEL_RESPONSE_COMPLETED) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      stopReasons.push((event.payload as ModelResponseCompletedPayload).stopReason)
      continue
    }
    if (event.type === RUN_COMPLETED) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { stepCount } = event.payload as RunCompletedPayload
      terminal = { type: RUN_COMPLETED, stepCount, stopReasons }
      continue
    }
    if (event.type === RUN_FAILED) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      terminal = { type: RUN_FAILED, failure: event.payload as Failure, stopReasons }
      continue
    }
    if (event.type === RUN_CANCELLED) {
      terminal = { type: RUN_CANCELLED, stopReasons }
    }
  }

  return terminal
}

function partsOfMessages(messages: readonly CaseMessage[]): readonly ContentPart[] {
  const parts: ContentPart[] = []
  for (const message of messages) {
    parts.push(...message.parts)
    if (message.reasoning !== undefined) parts.push(message.reasoning.block)
    for (const skill of message.skills ?? []) {
      if (skill.content !== undefined) parts.push(skill.content)
    }
    for (const call of message.toolCalls ?? []) parts.push(call.arguments)
  }
  return parts
}

function partsOfSlots(slots: readonly RenderedSlot[]): readonly ContentPart[] {
  const parts: ContentPart[] = []
  for (const slot of slots) {
    for (const rendered of slot.members) {
      // A `ref` member is a pin at host content outside the framework, not a
      // blob. There is nothing here to fetch and nothing this could copy.
      if (rendered.member.kind === 'value') parts.push(rendered.member.value)
    }
  }
  return parts
}

function partsOfFixtures(fixtures: readonly Fixture[]): readonly ContentPart[] {
  const parts: ContentPart[] = []
  for (const fixture of fixtures) {
    if (fixture.outcome.kind !== 'result') continue
    parts.push(fixture.outcome.result)
    if (fixture.outcome.endTurn !== undefined) parts.push(fixture.outcome.endTurn)
    for (const write of fixture.outcome.slots ?? []) {
      if ((write.op === 'state.set' || write.op === 'state.add') && write.member.kind === 'value') {
        parts.push(write.member.value)
      }
    }
  }
  return parts
}

/**
 * The bytes behind every blob-backed part, or `undefined` if one could not be
 * read.
 *
 * A `dropped` part is copied as it stands and never resolved. It says a secret
 * was here and was thrown away before the event was written, so there is
 * nothing to fetch and its absence is not a missing blob.
 */
async function copyBlobs(
  driver: StorageDriver,
  source: RunAddress,
  parts: readonly ContentPart[],
): Promise<readonly BlobRecord[] | undefined> {
  const wanted = new Map<ContentHash, string>()
  for (const part of parts) {
    if (part.kind !== 'ref') continue
    const hash = blobHash(part.uri)
    // A uri this driver does not issue is not a blob address, so there is
    // nothing under it to copy and nothing that will go missing later.
    if (hash !== undefined) wanted.set(hash, part.uri)
  }

  const copied: BlobRecord[] = []
  for (const [hash, uri] of wanted) {
    // One at a time, and few of them: a case is one exchange.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const bytes = await driver.readBlob(source.scope, uri)
    if (bytes === undefined) return undefined
    copied.push({ hash, bytes })
  }
  return copied
}
