/**
 * A dataset store that keeps its cases in the driver's own database.
 *
 * This is the one that matters. `MemoryDatasetStore` holds the only copy of the
 * content it captured and loses it when the process ends, which is the exact
 * opposite of the reason capture exists: the log's retention is bounded and a
 * suite's must not be. A case that does not survive a restart has promoted
 * nothing.
 *
 * The case row, its membership, and its bytes go in one transaction. That is
 * what lets a tombstone destroy copies with nothing in front of it — no
 * deletion gate, no reader to wait for, no second pass. Content half-erased is
 * not erased, and there is no other way to make one step of it.
 *
 * **This store is never registered with the deletion gate**, durable though it
 * is. A gating reader holds a deletion until it has caught up; a dataset holds
 * its own copies under its own asserted reason and erases them by its own
 * decision. Registering it would put a suite in front of a person's erasure.
 *
 * `destroyConversation` does not touch these tables, and that is correct rather
 * than a gap: these are copies with their own recorded basis, not the source's
 * bytes. What reaches them is a sweep that reads which cases came from a
 * conversation and asks each case's basis whether it survives — which is why
 * the source tenant and conversation are indexed columns rather than JSON.
 *
 * Scope, the same as the driver underneath it: single-user development and test.
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ConversationId, NodeId, RunId, TenantId } from '../events/index.js'
import type {
  AddCaseOutcome,
  CaseTombstone,
  Dataset,
  DatasetInput,
  DatasetStore,
  EvalCase,
} from '../eval/index.js'
import type { CaseId, DatasetId } from '../eval/case.js'
import type { BlobRecord } from '../log/index.js'
import type { SqliteDriver } from '../sqlite/index.js'
import { asInteger, asText, prepareStoreSchema, transaction } from './schema.js'

/**
 * A dataset store that keeps eval datasets in SQLite.
 *
 * @stable
 */
export class SqliteDatasetStore implements DatasetStore {
  readonly #database: DatabaseSync

  /**
   * Takes the driver rather than a connection, so this shares the one the
   * driver already holds. SQLite allows a single writer per file, and a second
   * connection on the same path would sit behind the driver's write lock with
   * no busy timeout to wait it out.
   */
  constructor(driver: SqliteDriver) {
    this.#database = driver.database
    prepareStoreSchema(this.#database, 'dataset_cases')
  }

  // `async` although `node:sqlite` is not, so a failure rejects the promise the
  // interface promises rather than throwing past every caller's `catch`.
  async createDataset(input: DatasetInput): Promise<Dataset> {
    const existing = await this.dataset(input.datasetId)
    if (existing !== undefined) {
      // The id is keyed on its own here, so a second tenant asking for the same
      // name finds this row. Handing it over would tell them what another
      // tenant holds and report a creation that did not happen. The refusal
      // names the id the caller already knows and nothing else.
      if (existing.tenantId !== input.tenantId) {
        throw new Error(
          `dataset ${input.datasetId} belongs to another tenant, so it is not this one's`,
        )
      }
      return existing
    }
    this.#database
      .prepare(
        'INSERT INTO datasets (dataset, tenant, name, version, created) VALUES (?, ?, ?, 1, ?)',
      )
      .run(input.datasetId, input.tenantId, input.name ?? null, input.createdAt)
    return {
      datasetId: input.datasetId,
      tenantId: input.tenantId,
      ...(input.name === undefined ? {} : { name: input.name }),
      version: 1,
      createdAt: input.createdAt,
    }
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async dataset(datasetId: DatasetId): Promise<Dataset | undefined> {
    return this.#dataset(datasetId)
  }

  /**
   * Every check, the version bump, and every write in one transaction.
   *
   * `node:sqlite` is synchronous, so a transaction body runs to the end with
   * nothing else in this process in between. Reading the version outside one
   * and writing it inside is what would break: two captures into the same
   * dataset would both read version N, both write N+1, and the dataset would
   * end up one version on from two membership changes — leaving a score that
   * names N+1 claiming a membership no run ever saw.
   */
  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async addCase(evalCase: EvalCase): Promise<AddCaseOutcome> {
    return transaction(this.#database, (): AddCaseOutcome => {
      const dataset = this.#dataset(evalCase.datasetId)
      if (dataset === undefined) return { ok: false, reason: 'unknown-dataset' }
      if (dataset.tenantId !== evalCase.tenantId) return { ok: false, reason: 'wrong-tenant' }
      if (this.#case(evalCase.caseId) !== undefined) return { ok: false, reason: 'case-exists' }
      const duplicate = this.#capturedFrom(
        evalCase.datasetId,
        evalCase.provenance.sourceRunId,
        evalCase.provenance.sourceEntryNodeId,
      )
      if (duplicate !== undefined) return { ok: false, reason: 'duplicate', case: duplicate }

      const version = dataset.version + 1
      this.#database
        .prepare('UPDATE datasets SET version = ? WHERE dataset = ?')
        .run(version, evalCase.datasetId)
      this.#database
        .prepare(
          `INSERT INTO dataset_cases
             (case_id, dataset, tenant, source_tenant, source_conversation, source_run,
              source_entry_node, captured_at, tombstoned_at, record)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .run(
          evalCase.caseId,
          evalCase.datasetId,
          evalCase.tenantId,
          evalCase.provenance.sourceTenantId,
          evalCase.provenance.sourceConversationId,
          evalCase.provenance.sourceRunId,
          evalCase.provenance.sourceEntryNodeId,
          evalCase.provenance.capturedAt,
          JSON.stringify(withoutBlobs(evalCase)),
        )
      this.#database
        .prepare(
          `INSERT INTO dataset_members (dataset, case_id, added_at_version, removed_at_version)
           VALUES (?, ?, ?, NULL)`,
        )
        .run(evalCase.datasetId, evalCase.caseId, version)
      const insertBlob = this.#database.prepare(
        'INSERT OR REPLACE INTO dataset_blobs (case_id, hash, bytes) VALUES (?, ?, ?)',
      )
      for (const blob of evalCase.content?.blobs ?? []) {
        insertBlob.run(evalCase.caseId, blob.hash, blob.bytes)
      }
      return { ok: true, case: evalCase, version }
    })
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async case(caseId: CaseId): Promise<EvalCase | undefined> {
    return this.#case(caseId)
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async capturedFrom(
    datasetId: DatasetId,
    sourceRunId: RunId,
    sourceEntryNodeId: NodeId,
  ): Promise<EvalCase | undefined> {
    return this.#capturedFrom(datasetId, sourceRunId, sourceEntryNodeId)
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async casesFromSource(
    tenantId: TenantId,
    conversationId: ConversationId,
  ): Promise<readonly EvalCase[]> {
    const rows = this.#database
      .prepare(
        `SELECT record FROM dataset_cases
         WHERE source_tenant = ? AND source_conversation = ?
         ORDER BY captured_at, case_id`,
      )
      .all(tenantId, conversationId)
    return rows.map((row) => this.#rebuild(asText(row['record'])))
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async sources(tenantId: TenantId): Promise<readonly ConversationId[]> {
    // One index scan and no case opened. `tombstoned_at` is a column for this
    // query: a case whose copies are gone has nothing an erasure could reach.
    const rows = this.#database
      .prepare(
        `SELECT DISTINCT source_conversation FROM dataset_cases
         WHERE source_tenant = ? AND tombstoned_at IS NULL
         ORDER BY source_conversation`,
      )
      .all(tenantId)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return rows.map((row) => asText(row['source_conversation']) as ConversationId)
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async members(datasetId: DatasetId, version?: number): Promise<readonly CaseId[]> {
    const at =
      version ??
      asInteger(
        this.#database.prepare('SELECT version FROM datasets WHERE dataset = ?').get(datasetId)?.[
          'version'
        ] ?? 0,
      )
    const rows = this.#database
      .prepare(
        `SELECT case_id FROM dataset_members
         WHERE dataset = ?
           AND added_at_version <= ?
           AND (removed_at_version IS NULL OR removed_at_version > ?)
         ORDER BY case_id`,
      )
      .all(datasetId, at, at)
    return rows.map((row) => asText(row['case_id']))
  }

  /**
   * The read and the write in one transaction, so a tombstone cannot commit
   * between them. Reading the whole case outside one and writing it whole back
   * inside would put the row back as it was read — copies and all — over a
   * tombstone that landed in the gap.
   */
  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async recordSourceErased(caseId: CaseId, at: number): Promise<boolean> {
    return transaction(this.#database, () => {
      const found = this.#case(caseId)
      if (found === undefined) return false
      // First write wins: the fact is when the erasure was first seen, and a
      // sweep that runs again must not move it later.
      if (found.sourceErasedAt !== undefined) return true
      this.#database
        .prepare('UPDATE dataset_cases SET record = ? WHERE case_id = ?')
        .run(JSON.stringify(withoutBlobs({ ...found, sourceErasedAt: at })), caseId)
      return true
    })
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async tombstoneCase(caseId: CaseId, tombstone: CaseTombstone): Promise<boolean> {
    // The read, the version bump, the row, its membership interval, and its
    // bytes in one step. Anything that erased only some of these would leave a
    // case half-erased, which is not erased — and a version read before the
    // transaction would let two sweeps bump it twice for one case leaving.
    return transaction(this.#database, () => {
      const found = this.#case(caseId)
      if (found === undefined || found.tombstone !== undefined) return false

      const dataset = this.#dataset(found.datasetId)
      if (dataset === undefined) return false
      const version = dataset.version + 1

      const { content: _dropped, ...rest } = found
      this.#database
        .prepare('UPDATE datasets SET version = ? WHERE dataset = ?')
        .run(version, found.datasetId)
      this.#database
        .prepare('UPDATE dataset_cases SET record = ?, tombstoned_at = ? WHERE case_id = ?')
        .run(JSON.stringify({ ...rest, tombstone }), tombstone.tombstonedAt, caseId)
      this.#database
        .prepare(
          `UPDATE dataset_members SET removed_at_version = ?
           WHERE dataset = ? AND case_id = ? AND removed_at_version IS NULL`,
        )
        .run(version, found.datasetId, caseId)
      this.#database.prepare('DELETE FROM dataset_blobs WHERE case_id = ?').run(caseId)
      return true
    })
  }

  #dataset(datasetId: DatasetId): Dataset | undefined {
    const row = this.#database
      .prepare('SELECT tenant, name, version, created FROM datasets WHERE dataset = ?')
      .get(datasetId)
    if (row === undefined) return undefined
    const name = row['name']
    return {
      datasetId,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      tenantId: asText(row['tenant']) as TenantId,
      ...(typeof name === 'string' ? { name } : {}),
      version: asInteger(row['version']),
      createdAt: asInteger(row['created']),
    }
  }

  #case(caseId: CaseId): EvalCase | undefined {
    const row = this.#database
      .prepare('SELECT record FROM dataset_cases WHERE case_id = ?')
      .get(caseId)
    return row === undefined ? undefined : this.#rebuild(asText(row['record']))
  }

  #capturedFrom(
    datasetId: DatasetId,
    sourceRunId: RunId,
    sourceEntryNodeId: NodeId,
  ): EvalCase | undefined {
    const row = this.#database
      .prepare(
        `SELECT record FROM dataset_cases
         WHERE dataset = ? AND source_run = ? AND source_entry_node = ?`,
      )
      .get(datasetId, sourceRunId, sourceEntryNodeId)
    return row === undefined ? undefined : this.#rebuild(asText(row['record']))
  }

  /** The stored row plus its bytes, which are kept in their own table because JSON cannot hold them. */
  #rebuild(record: string): EvalCase {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const parsed = JSON.parse(record) as EvalCase
    if (parsed.content === undefined) return parsed
    const rows = this.#database
      .prepare('SELECT hash, bytes FROM dataset_blobs WHERE case_id = ? ORDER BY hash')
      .all(parsed.caseId)
    const blobs: BlobRecord[] = rows.map((row) => ({
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      hash: asText(row['hash']) as BlobRecord['hash'],
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      bytes: row['bytes'] as Uint8Array,
    }))
    return { ...parsed, content: { ...parsed.content, blobs } }
  }
}

/** The case as JSON holds no bytes: those go to `dataset_blobs`, keyed by the case and the hash. */
function withoutBlobs(evalCase: EvalCase): EvalCase {
  if (evalCase.content === undefined) return evalCase
  return { ...evalCase, content: { ...evalCase.content, blobs: [] } }
}
