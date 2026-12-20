/**
 * A dataset store that keeps its cases in the Postgres database the log lives
 * in.
 *
 * A case that does not survive a restart has promoted nothing, so this is the
 * store that matters most for eval. The case row, its membership, and its bytes
 * go in one transaction. That lets a tombstone destroy the copies with nothing
 * in front of it, because content half-erased is not erased.
 *
 * **Never registered with the deletion gate**, durable though it is. A dataset
 * holds its own copies under its own asserted reason and erases them by its own
 * decision. Registering it would put a suite in front of a person's erasure.
 *
 * Many connections write here at once, unlike SQLite. So every step that reads
 * a row and then writes it locks the row first. A capture locks its dataset's
 * row, so two captures into one dataset take turns at the version. A tombstone
 * and an erasure date lock the case's row, so neither writes over the other.
 */

import {
  conversationId,
  tenantId as toTenantId,
  type ConversationId,
  type NodeId,
  type RunId,
  type TenantId,
} from '@rrharvey/whorl/events'
import type {
  AddCaseOutcome,
  CaseTombstone,
  Dataset,
  DatasetInput,
  DatasetStore,
  EvalCase,
} from '@rrharvey/whorl/eval'
import type { CaseId, DatasetId } from '@rrharvey/whorl/eval/advanced'
import type { BlobRecord } from '@rrharvey/whorl/log'
import type { PostgresDriver } from '../index.js'
import { parse } from './records.js'
import {
  asBytes,
  asInteger,
  lastPerKey,
  prepareStoreSchema,
  quotedSchema,
  transaction,
  type Queryable,
} from './schema.js'

interface DatasetRow {
  readonly tenant: string
  readonly name: string | null
  readonly version: number
  readonly created: string
}

/**
 * A dataset store that keeps eval datasets in Postgres.
 *
 * @stable
 */
export class PostgresDatasetStore implements DatasetStore {
  readonly #driver: PostgresDriver
  readonly #s: string

  /** Creates the tables if they are missing, and refuses ones written by another version. */
  static async open(driver: PostgresDriver): Promise<PostgresDatasetStore> {
    await prepareStoreSchema(driver, 'dataset_cases')
    return new PostgresDatasetStore(driver)
  }

  private constructor(driver: PostgresDriver) {
    this.#driver = driver
    this.#s = quotedSchema(driver)
  }

  async createDataset(input: DatasetInput): Promise<Dataset> {
    // DO NOTHING on the id, so two callers creating one dataset at once both
    // end up reading the one row that won.
    const inserted = await this.#driver.pool.query(
      `INSERT INTO ${this.#s}.datasets (dataset, tenant, name, version, created)
       VALUES ($1, $2, $3, 1, $4)
       ON CONFLICT (dataset) DO NOTHING`,
      [input.datasetId, input.tenantId, input.name ?? null, input.createdAt],
    )
    if (inserted.rowCount === 1) {
      return {
        datasetId: input.datasetId,
        tenantId: input.tenantId,
        ...(input.name === undefined ? {} : { name: input.name }),
        version: 1,
        createdAt: input.createdAt,
      }
    }
    const existing = await this.#dataset(this.#driver.pool, input.datasetId)
    if (existing === undefined) {
      throw new Error(`dataset ${input.datasetId} was neither created nor found`)
    }
    // The id is keyed on its own, so a second tenant asking for the same name
    // finds this row. Handing it over would tell them what another tenant
    // holds. The refusal names the id the caller already knows and nothing
    // else.
    if (existing.tenantId !== input.tenantId) {
      throw new Error(
        `dataset ${input.datasetId} belongs to another tenant, so it is not this one's`,
      )
    }
    return existing
  }

  dataset(datasetId: DatasetId): Promise<Dataset | undefined> {
    return this.#dataset(this.#driver.pool, datasetId)
  }

  /**
   * Every check, the version bump, and every write in one transaction, with
   * the dataset's row locked from the first read.
   *
   * The lock is what makes two captures into one dataset safe. Without it both
   * would read version N, both write N+1, and the dataset would end one
   * version on from two membership changes, leaving a score that names N+1
   * claiming a membership no run ever saw.
   */
  addCase(evalCase: EvalCase): Promise<AddCaseOutcome> {
    const s = this.#s
    return transaction(this.#driver.pool, async (client): Promise<AddCaseOutcome> => {
      const dataset = await this.#dataset(client, evalCase.datasetId, 'FOR UPDATE')
      if (dataset === undefined) return { ok: false, reason: 'unknown-dataset' }
      if (dataset.tenantId !== evalCase.tenantId) return { ok: false, reason: 'wrong-tenant' }
      if ((await this.#case(client, evalCase.caseId)) !== undefined) {
        return { ok: false, reason: 'case-exists' }
      }
      const duplicate = await this.#capturedFrom(
        client,
        evalCase.datasetId,
        evalCase.provenance.sourceRunId,
        evalCase.provenance.sourceEntryNodeId,
      )
      if (duplicate !== undefined) return { ok: false, reason: 'duplicate', case: duplicate }

      const version = dataset.version + 1
      await client.query(`UPDATE ${s}.datasets SET version = $1 WHERE dataset = $2`, [
        version,
        evalCase.datasetId,
      ])
      await client.query(
        `INSERT INTO ${s}.dataset_cases
           (case_id, dataset, tenant, source_tenant, source_conversation, source_run,
            source_entry_node, captured_at, tombstoned_at, record)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9)`,
        [
          evalCase.caseId,
          evalCase.datasetId,
          evalCase.tenantId,
          evalCase.provenance.sourceTenantId,
          evalCase.provenance.sourceConversationId,
          evalCase.provenance.sourceRunId,
          evalCase.provenance.sourceEntryNodeId,
          evalCase.provenance.capturedAt,
          JSON.stringify(withoutBlobs(evalCase)),
        ],
      )
      await client.query(
        `INSERT INTO ${s}.dataset_members (dataset, case_id, added_at_version, removed_at_version)
         VALUES ($1, $2, $3, NULL)`,
        [evalCase.datasetId, evalCase.caseId, version],
      )
      const blobs = lastPerKey(evalCase.content?.blobs ?? [], (blob) => blob.hash)
      if (blobs.length > 0) {
        await client.query(
          `INSERT INTO ${s}.dataset_blobs (case_id, hash, bytes)
           SELECT $1, hash, bytes FROM unnest($2::text[], $3::bytea[]) AS blob (hash, bytes)
           ON CONFLICT (case_id, hash) DO UPDATE SET bytes = excluded.bytes`,
          [evalCase.caseId, blobs.map((blob) => blob.hash), blobs.map((blob) => blob.bytes)],
        )
      }
      return { ok: true, case: evalCase, version }
    })
  }

  case(caseId: CaseId): Promise<EvalCase | undefined> {
    return this.#case(this.#driver.pool, caseId)
  }

  capturedFrom(
    datasetId: DatasetId,
    sourceRunId: RunId,
    sourceEntryNodeId: NodeId,
  ): Promise<EvalCase | undefined> {
    return this.#capturedFrom(this.#driver.pool, datasetId, sourceRunId, sourceEntryNodeId)
  }

  async casesFromSource(
    tenantId: TenantId,
    conversation: ConversationId,
  ): Promise<readonly EvalCase[]> {
    const result = await this.#driver.pool.query<{ record: string }>(
      `SELECT record FROM ${this.#s}.dataset_cases
       WHERE source_tenant = $1 AND source_conversation = $2
       ORDER BY captured_at, case_id`,
      [tenantId, conversation],
    )
    const pool = this.#driver.pool
    return Promise.all(result.rows.map((row) => this.#rebuild(pool, row.record)))
  }

  async sources(tenantId: TenantId): Promise<readonly ConversationId[]> {
    // One index scan and no case opened. `tombstoned_at` is a column for this
    // query: a case whose copies are gone has nothing an erasure could reach.
    const result = await this.#driver.pool.query<{ source_conversation: string }>(
      `SELECT DISTINCT source_conversation FROM ${this.#s}.dataset_cases
       WHERE source_tenant = $1 AND tombstoned_at IS NULL
       ORDER BY source_conversation`,
      [tenantId],
    )
    return result.rows.map((row) => conversationId(row.source_conversation))
  }

  async members(datasetId: DatasetId, version?: number): Promise<readonly CaseId[]> {
    const at = version ?? (await this.#dataset(this.#driver.pool, datasetId))?.version ?? 0
    const result = await this.#driver.pool.query<{ case_id: string }>(
      `SELECT case_id FROM ${this.#s}.dataset_members
       WHERE dataset = $1
         AND added_at_version <= $2
         AND (removed_at_version IS NULL OR removed_at_version > $2)
       ORDER BY case_id`,
      [datasetId, at],
    )
    return result.rows.map((row) => row.case_id)
  }

  /**
   * The read and the write in one transaction, with the case's row locked from
   * the read. Reading the whole case outside one and writing it whole back
   * would put the row back as it was read, copies and all, over a tombstone
   * that landed in the gap.
   */
  recordSourceErased(caseId: CaseId, at: number): Promise<boolean> {
    return transaction(this.#driver.pool, async (client) => {
      const found = await this.#case(client, caseId, 'FOR UPDATE')
      if (found === undefined) return false
      // First write wins: the fact is when the erasure was first seen, and a
      // sweep that runs again must not move it later.
      if (found.sourceErasedAt !== undefined) return true
      await client.query(`UPDATE ${this.#s}.dataset_cases SET record = $1 WHERE case_id = $2`, [
        JSON.stringify(withoutBlobs({ ...found, sourceErasedAt: at })),
        caseId,
      ])
      return true
    })
  }

  /**
   * The read, the version bump, the row, its membership interval, and its
   * bytes in one step. Anything that erased only some of these would leave a
   * case half-erased. The case's row is locked from the read, so two sweeps
   * over one case take turns and the second finds the tombstone.
   */
  tombstoneCase(caseId: CaseId, tombstone: CaseTombstone): Promise<boolean> {
    const s = this.#s
    return transaction(this.#driver.pool, async (client) => {
      const found = await this.#case(client, caseId, 'FOR UPDATE')
      if (found === undefined || found.tombstone !== undefined) return false

      const dataset = await this.#dataset(client, found.datasetId, 'FOR UPDATE')
      if (dataset === undefined) return false
      const version = dataset.version + 1

      const { content: _dropped, ...rest } = found
      await client.query(`UPDATE ${s}.datasets SET version = $1 WHERE dataset = $2`, [
        version,
        found.datasetId,
      ])
      await client.query(
        `UPDATE ${s}.dataset_cases SET record = $1, tombstoned_at = $2 WHERE case_id = $3`,
        [JSON.stringify({ ...rest, tombstone }), tombstone.tombstonedAt, caseId],
      )
      await client.query(
        `UPDATE ${s}.dataset_members SET removed_at_version = $1
         WHERE dataset = $2 AND case_id = $3 AND removed_at_version IS NULL`,
        [version, found.datasetId, caseId],
      )
      await client.query(`DELETE FROM ${s}.dataset_blobs WHERE case_id = $1`, [caseId])
      return true
    })
  }

  async #dataset(
    queryable: Queryable,
    datasetId: DatasetId,
    lock: '' | 'FOR UPDATE' = '',
  ): Promise<Dataset | undefined> {
    const result = await queryable.query<DatasetRow>(
      `SELECT tenant, name, version, created FROM ${this.#s}.datasets WHERE dataset = $1 ${lock}`,
      [datasetId],
    )
    const row = result.rows[0]
    if (row === undefined) return undefined
    return {
      datasetId,
      tenantId: toTenantId(row.tenant),
      ...(row.name === null ? {} : { name: row.name }),
      version: row.version,
      createdAt: asInteger(row.created),
    }
  }

  async #case(
    queryable: Queryable,
    caseId: CaseId,
    lock: '' | 'FOR UPDATE' = '',
  ): Promise<EvalCase | undefined> {
    const result = await queryable.query<{ record: string }>(
      `SELECT record FROM ${this.#s}.dataset_cases WHERE case_id = $1 ${lock}`,
      [caseId],
    )
    const row = result.rows[0]
    return row === undefined ? undefined : this.#rebuild(queryable, row.record)
  }

  async #capturedFrom(
    queryable: Queryable,
    datasetId: DatasetId,
    sourceRunId: RunId,
    sourceEntryNodeId: NodeId,
  ): Promise<EvalCase | undefined> {
    const result = await queryable.query<{ record: string }>(
      `SELECT record FROM ${this.#s}.dataset_cases
       WHERE dataset = $1 AND source_run = $2 AND source_entry_node = $3`,
      [datasetId, sourceRunId, sourceEntryNodeId],
    )
    const row = result.rows[0]
    return row === undefined ? undefined : this.#rebuild(queryable, row.record)
  }

  /** The stored row plus its bytes, which live in their own table because JSON cannot hold them. */
  async #rebuild(queryable: Queryable, record: string): Promise<EvalCase> {
    const parsed = parse<EvalCase>(record)
    if (parsed.content === undefined) return parsed
    const result = await queryable.query<{ hash: string; bytes: Buffer }>(
      `SELECT hash, bytes FROM ${this.#s}.dataset_blobs WHERE case_id = $1 ORDER BY hash`,
      [parsed.caseId],
    )
    const blobs: BlobRecord[] = result.rows.map((row) => ({
      // The hash went in as a `ContentHash` and comes back as the same text.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      hash: row.hash as BlobRecord['hash'],
      bytes: asBytes(row.bytes),
    }))
    return { ...parsed, content: { ...parsed.content, blobs } }
  }
}

/** The case as JSON holds no bytes. Those go to `dataset_blobs`, keyed by the case and the hash. */
function withoutBlobs(evalCase: EvalCase): EvalCase {
  if (evalCase.content === undefined) return evalCase
  return { ...evalCase, content: { ...evalCase.content, blobs: [] } }
}
