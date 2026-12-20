/**
 * Where cases live, and how a dataset's membership is versioned.
 *
 * This store owns the bytes it holds. That is deliberate and it is the whole
 * reason a case is not just a conversation of its own. A conversation is the
 * driver's unit of deletion, so destroying one runs through the deletion gate —
 * and a dataset that has to erase a case must not be able to be held up by a
 * reader that is behind. Here the case row and the case's bytes go in one
 * transaction, with nothing in front of it.
 *
 * For the same reason this store is **never registered with the deletion
 * gate**, durable or not. A gating reader is one that holds a deletion until it
 * has caught up. A dataset holds copies under its own claimed reason to hold
 * them, erased by its own decision — registering it would make destroying a
 * user's conversation wait on a suite.
 *
 * **A membership change bumps the dataset version.** Adding a case and
 * tombstoning one both do it. A score is meaningless without the exact
 * membership it ran over, so membership is kept as intervals — a case is in the
 * dataset from the version it was added at until the version it was removed at
 * — and "the membership at version N" is a query rather than a stored snapshot.
 *
 * A capture that ran twice must not churn the version, so adding a case that
 * was already captured from the same run and entry point returns the case
 * already there and changes nothing.
 */

import type { ConversationId, NodeId, RunId, TenantId } from '../events/index.js'
import type { CaseId, CaseTombstone, DatasetId, EvalCase } from './case.js'

/**
 * A named, versioned set of cases in one tenant.
 *
 * @stable
 */
export interface Dataset {
  readonly datasetId: DatasetId
  readonly tenantId: TenantId
  /** For a human. Never parsed, never unique. */
  readonly name?: string
  /** Starts at 1 for an empty dataset and goes up by one on every membership change. */
  readonly version: number
  readonly createdAt: number
}

/**
 * One case's stay in a dataset.
 *
 * `removedAtVersion` is the version the case left at, so it was a member at
 * every version from `addedAtVersion` up to but not including it.
 *
 * @internal
 */
export interface DatasetMember {
  readonly caseId: CaseId
  readonly addedAtVersion: number
  readonly removedAtVersion?: number
}

/**
 * What {@link DatasetStore.addCase} did.
 *
 * @stable
 */
export type AddCaseOutcome =
  | { readonly ok: true; readonly case: EvalCase; readonly version: number }
  /** A case captured from the same run and entry point is already here. Nothing was written. */
  | { readonly ok: false; readonly reason: 'duplicate'; readonly case: EvalCase }
  | { readonly ok: false; readonly reason: 'unknown-dataset' | 'case-exists' | 'wrong-tenant' }

/**
 * What creating a dataset needs.
 *
 * @stable
 */
export interface DatasetInput {
  readonly datasetId: DatasetId
  readonly tenantId: TenantId
  readonly name?: string
  readonly createdAt: number
}

/**
 * Where datasets, their cases and the cases' copied content are kept.
 *
 * @stable
 */
export interface DatasetStore {
  /**
   * Makes a dataset, or returns the one already under that id.
   *
   * Rejects when that id belongs to another tenant. A dataset id is unique
   * within a tenant, and handing back somebody else's dataset would both tell
   * the caller what another tenant holds and quietly answer "created" to a
   * request that created nothing.
   */
  createDataset(input: DatasetInput): Promise<Dataset>
  dataset(datasetId: DatasetId): Promise<Dataset | undefined>

  /** Adds a case and bumps the dataset's version. Cases are immutable, so this never overwrites one. */
  addCase(evalCase: EvalCase): Promise<AddCaseOutcome>

  case(caseId: CaseId): Promise<EvalCase | undefined>

  /**
   * The case this dataset already holds for one recorded run and entry point,
   * if it holds one. This is capture's dedupe key, so a retried capture
   * converges to one row instead of one per attempt.
   */
  capturedFrom(
    datasetId: DatasetId,
    sourceRunId: RunId,
    sourceEntryNodeId: NodeId,
  ): Promise<EvalCase | undefined>

  /**
   * Every case copied from one conversation, across every dataset.
   *
   * This is the query a sweep looking for erased sources runs, which is why the
   * store indexes on it. It answers from recorded ids alone and opens nothing.
   */
  casesFromSource(tenantId: TenantId, conversationId: ConversationId): Promise<readonly EvalCase[]>

  /**
   * Every conversation in a tenant this store still holds copies from, each
   * named once.
   *
   * This is the list a sweep for erased sources walks, and it is deliberately
   * the store's own list rather than the log's. A conversation that was
   * destroyed is no longer in the log at all, so a walk of the log would never
   * reach it — and that is precisely the case where a copy would otherwise
   * outlive an erasure forever.
   *
   * A tombstoned case is not counted: its copies are already gone, so nothing
   * about its source can change what this store holds. The list therefore
   * shrinks as erasure works through, rather than growing without end.
   *
   * In no particular order — a store is free to answer in whatever one is
   * cheapest for it, and the sweep reads every entry either way.
   */
  sources(tenantId: TenantId): Promise<readonly ConversationId[]>

  /**
   * The case ids in a dataset at a given version, or at its current one.
   *
   * A tombstoned case is not a member: its copies are gone, so a run over that
   * membership could not include it.
   */
  members(datasetId: DatasetId, version?: number): Promise<readonly CaseId[]>

  /**
   * Records that the content this case was copied from has been erased.
   *
   * Dumb on purpose. It writes the date and decides nothing: whether the case
   * survives that erasure is read off the basis it recorded at capture, by
   * whatever runs the sweep.
   *
   * The first date written is the one that stays. A sweep that runs every hour
   * would otherwise push the date forward every hour, and the fact worth
   * keeping is when the erasure was first seen, not when it was last confirmed.
   * That makes a repeated call do nothing, which is what a sweep needs.
   *
   * This does not bump the dataset's version. The case is still in the dataset
   * with the same copies, so nothing a score ran over has changed — the version
   * tracks membership and only membership.
   */
  recordSourceErased(caseId: CaseId, at: number): Promise<boolean>

  /**
   * Destroys a case's copies and takes it out of its dataset, bumping the
   * version. The row, the provenance, the basis, and every score naming the
   * case survive.
   */
  tombstoneCase(caseId: CaseId, tombstone: CaseTombstone): Promise<boolean>
}

interface DatasetState {
  dataset: Dataset
  readonly members: Map<CaseId, DatasetMember>
}

/**
 * A dataset store that keeps everything in memory.
 *
 * For tests, and for nothing else. It holds the **only** copy of the content it
 * captured — the whole point of capture is that the copy outlives the log, and
 * this one does not outlive the process. Use the SQLite store in
 * `@rrharvey/whorl/sqlite-stores` for anything a suite is meant to run against
 * twice.
 *
 * @stable
 */
export class MemoryDatasetStore implements DatasetStore {
  readonly #datasets = new Map<DatasetId, DatasetState>()
  readonly #cases = new Map<CaseId, EvalCase>()

  createDataset(input: DatasetInput): Promise<Dataset> {
    const existing = this.#datasets.get(input.datasetId)
    if (existing !== undefined) {
      // The refusal names the id the caller already knows and nothing else.
      // Which tenant holds it, and what they called it, are theirs.
      if (existing.dataset.tenantId !== input.tenantId) {
        return Promise.reject(
          new Error(
            `dataset ${input.datasetId} belongs to another tenant, so it is not this one's`,
          ),
        )
      }
      return Promise.resolve(existing.dataset)
    }
    const dataset: Dataset = {
      datasetId: input.datasetId,
      tenantId: input.tenantId,
      ...(input.name === undefined ? {} : { name: input.name }),
      version: 1,
      createdAt: input.createdAt,
    }
    this.#datasets.set(input.datasetId, { dataset, members: new Map() })
    return Promise.resolve(dataset)
  }

  dataset(datasetId: DatasetId): Promise<Dataset | undefined> {
    return Promise.resolve(this.#datasets.get(datasetId)?.dataset)
  }

  addCase(evalCase: EvalCase): Promise<AddCaseOutcome> {
    const state = this.#datasets.get(evalCase.datasetId)
    if (state === undefined) return Promise.resolve({ ok: false, reason: 'unknown-dataset' })
    if (state.dataset.tenantId !== evalCase.tenantId) {
      return Promise.resolve({ ok: false, reason: 'wrong-tenant' })
    }
    if (this.#cases.has(evalCase.caseId)) {
      return Promise.resolve({ ok: false, reason: 'case-exists' })
    }
    const duplicate = this.#capturedFrom(
      evalCase.datasetId,
      evalCase.provenance.sourceRunId,
      evalCase.provenance.sourceEntryNodeId,
    )
    if (duplicate !== undefined) {
      return Promise.resolve({ ok: false, reason: 'duplicate', case: duplicate })
    }

    const version = state.dataset.version + 1
    state.dataset = { ...state.dataset, version }
    this.#cases.set(evalCase.caseId, evalCase)
    state.members.set(evalCase.caseId, { caseId: evalCase.caseId, addedAtVersion: version })
    return Promise.resolve({ ok: true, case: evalCase, version })
  }

  case(caseId: CaseId): Promise<EvalCase | undefined> {
    return Promise.resolve(this.#cases.get(caseId))
  }

  capturedFrom(
    datasetId: DatasetId,
    sourceRunId: RunId,
    sourceEntryNodeId: NodeId,
  ): Promise<EvalCase | undefined> {
    return Promise.resolve(this.#capturedFrom(datasetId, sourceRunId, sourceEntryNodeId))
  }

  casesFromSource(
    tenantId: TenantId,
    conversationId: ConversationId,
  ): Promise<readonly EvalCase[]> {
    return Promise.resolve(
      [...this.#cases.values()].filter(
        (one) =>
          one.provenance.sourceTenantId === tenantId &&
          one.provenance.sourceConversationId === conversationId,
      ),
    )
  }

  sources(tenantId: TenantId): Promise<readonly ConversationId[]> {
    const found = new Set<ConversationId>()
    for (const one of this.#cases.values()) {
      if (one.tombstone !== undefined) continue
      if (one.provenance.sourceTenantId !== tenantId) continue
      found.add(one.provenance.sourceConversationId)
    }
    return Promise.resolve([...found])
  }

  members(datasetId: DatasetId, version?: number): Promise<readonly CaseId[]> {
    const state = this.#datasets.get(datasetId)
    if (state === undefined) return Promise.resolve([])
    const at = version ?? state.dataset.version
    const ids = [...state.members.values()]
      .filter(
        (member) =>
          member.addedAtVersion <= at &&
          (member.removedAtVersion === undefined || member.removedAtVersion > at),
      )
      .map((member) => member.caseId)
    return Promise.resolve(ids)
  }

  recordSourceErased(caseId: CaseId, at: number): Promise<boolean> {
    const found = this.#cases.get(caseId)
    if (found === undefined) return Promise.resolve(false)
    // First write wins: the fact is when the erasure was first seen, and a
    // sweep that runs again must not move it later.
    if (found.sourceErasedAt !== undefined) return Promise.resolve(true)
    this.#cases.set(caseId, { ...found, sourceErasedAt: at })
    return Promise.resolve(true)
  }

  tombstoneCase(caseId: CaseId, tombstone: CaseTombstone): Promise<boolean> {
    const found = this.#cases.get(caseId)
    if (found === undefined || found.tombstone !== undefined) return Promise.resolve(false)
    const state = this.#datasets.get(found.datasetId)
    if (state === undefined) return Promise.resolve(false)

    const version = state.dataset.version + 1
    state.dataset = { ...state.dataset, version }
    const member = state.members.get(caseId)
    if (member !== undefined) {
      state.members.set(caseId, { ...member, removedAtVersion: version })
    }
    // The copies go here, in the same step as the row that says they are gone.
    // Content half-erased is not erased, and there is no second pass.
    const { content: _dropped, ...rest } = found
    this.#cases.set(caseId, { ...rest, tombstone })
    return Promise.resolve(true)
  }

  #capturedFrom(
    datasetId: DatasetId,
    sourceRunId: RunId,
    sourceEntryNodeId: NodeId,
  ): EvalCase | undefined {
    return [...this.#cases.values()].find(
      (one) =>
        one.datasetId === datasetId &&
        one.provenance.sourceRunId === sourceRunId &&
        one.provenance.sourceEntryNodeId === sourceEntryNodeId,
    )
  }
}
