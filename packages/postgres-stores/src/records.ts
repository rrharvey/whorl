/**
 * The table shape audit and metrics share, and the writes and reads over it.
 *
 * The SQLite family writes these out twice, once per store. Here the two
 * stores share one copy, because the SQL is identical but for the table name
 * and the field a record's `label` comes from.
 */

import type { ConversationId, RunId, TenantId } from '@rrharvey/whorl-events'
import type { StreamId } from '@rrharvey/whorl-log'
import { saveCheckpointWith, type PostgresDriver } from '@rrharvey/whorl-postgres'
import { asInteger, checkLimit, lastPerKey, quotedSchema, transaction } from './schema.js'

/** The narrowing the audit and metrics stores' `records` take. */
export interface RecordQuery {
  /** Defaults to every reader in the store. */
  readonly reader?: string
  readonly tenantId?: TenantId
  readonly conversationId?: ConversationId
  /** Records this run wrote, and no others. Sub-runs are not followed. */
  readonly runId?: RunId
  /** No default. Left off, this reads every row. */
  readonly limit?: number
}

/** The fields of a record that become columns. */
export interface RecordColumns {
  readonly reader: string
  readonly id: string
  readonly tenantId: TenantId
  readonly conversationId: ConversationId
  readonly runId?: RunId
  readonly seq: number
  readonly ts: number
  readonly principal: string
}

export type RecordTableName = 'audit_records' | 'metrics_records'

/**
 * Writes a batch's records and the reader's checkpoint in one transaction.
 *
 * One statement for the whole batch, whatever its size: each column travels
 * as one array, and `unnest` turns the arrays back into rows. A record folded
 * twice overwrites itself, because the key is the reader and the source
 * event's id.
 */
export async function appendRecords<TRecord extends RecordColumns>(
  driver: PostgresDriver,
  table: RecordTableName,
  batch: {
    readonly reader: string
    readonly stream: StreamId
    readonly throughSeq: number
    readonly records: readonly TRecord[]
  },
  label: (record: TRecord) => string,
): Promise<void> {
  const s = quotedSchema(driver)
  const rows = lastPerKey(batch.records, (record) => `${record.reader}\u0000${record.id}`)
  await transaction(driver.pool, async (client) => {
    if (rows.length > 0) {
      await client.query(
        `INSERT INTO ${s}.${table}
           (reader, id, tenant, conversation, run, seq, ts, label, principal, record)
         SELECT * FROM unnest(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
           $6::bigint[], $7::bigint[], $8::text[], $9::text[], $10::text[])
         ON CONFLICT (reader, id) DO UPDATE SET
           tenant = excluded.tenant,
           conversation = excluded.conversation,
           run = excluded.run,
           seq = excluded.seq,
           ts = excluded.ts,
           label = excluded.label,
           principal = excluded.principal,
           record = excluded.record`,
        [
          rows.map((record) => record.reader),
          rows.map((record) => record.id),
          rows.map((record) => record.tenantId),
          rows.map((record) => record.conversationId),
          rows.map((record) => record.runId ?? null),
          rows.map((record) => record.seq),
          rows.map((record) => record.ts),
          rows.map(label),
          rows.map((record) => record.principal),
          rows.map((record) => JSON.stringify(record)),
        ],
      )
    }
    // Always, even for a batch that produced nothing. A batch with no records
    // in scope still moves the reader forward.
    await saveCheckpointWith(client, driver.schema, batch.reader, batch.stream, batch.throughSeq)
  })
}

export async function getRecord<TRecord>(
  driver: PostgresDriver,
  table: RecordTableName,
  reader: string,
  id: string,
): Promise<TRecord | undefined> {
  const result = await driver.pool.query<{ record: string }>(
    `SELECT record FROM ${quotedSchema(driver)}.${table} WHERE reader = $1 AND id = $2`,
    [reader, id],
  )
  const row = result.rows[0]
  return row === undefined ? undefined : parse<TRecord>(row.record)
}

/**
 * The rows, grouped by reader, then conversation, then run, and within a run by
 * position in its stream. A conversation's own records sort before its runs',
 * because they carry no run at all, which Postgres has to be told: it sorts an
 * empty value last unless asked otherwise.
 */
export async function selectRecords<TRecord>(
  driver: PostgresDriver,
  table: RecordTableName,
  query: RecordQuery,
): Promise<readonly TRecord[]> {
  const limit = checkLimit(query.limit)
  const result = await driver.pool.query<{ record: string }>(
    `SELECT record FROM ${quotedSchema(driver)}.${table}
     WHERE ${FILTER}
     ORDER BY reader, conversation, run NULLS FIRST, seq, inserted
     LIMIT $5`,
    [...filterValues(query), limit],
  )
  return result.rows.map((row) => parse<TRecord>(row.record))
}

/** How many rows the query selects, reading none of them. `limit` is ignored. */
export async function countRecords(
  driver: PostgresDriver,
  table: RecordTableName,
  query: RecordQuery,
): Promise<number> {
  const result = await driver.pool.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM ${quotedSchema(driver)}.${table} WHERE ${FILTER}`,
    filterValues(query),
  )
  return asInteger(result.rows[0]?.n)
}

const FILTER = `($1::text IS NULL OR reader = $1)
  AND ($2::text IS NULL OR tenant = $2)
  AND ($3::text IS NULL OR conversation = $3)
  AND ($4::text IS NULL OR run = $4)`

function filterValues(query: RecordQuery): (string | null)[] {
  return [
    query.reader ?? null,
    query.tenantId ?? null,
    query.conversationId ?? null,
    query.runId ?? null,
  ]
}

/**
 * The rows were written by this build, and the store refuses tables whose
 * version says otherwise, so this trusts the shape instead of re-validating it.
 */
// The caller names the shape it wrote, which is the whole point of the parameter.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
export function parse<TRecord>(record: string): TRecord {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(record) as TRecord
}
