/**
 * The audit projection: the first reader in this codebase that saved its place.
 *
 * Everything about tailing a stream, checkpointing it, and stopping at a record
 * it cannot read lives in `packages/log` now, because metrics needs the same
 * machinery and two copies of "records durable, then the checkpoint" is how one
 * copy drifts and destroys data nobody read. What is left here is the part that
 * is actually about auditing: which events are in scope, and what a record of
 * one looks like.
 *
 * Audit's fold is stateless — one event in, one record out — so it keeps
 * nothing between events and never reads below its own checkpoint.
 */

import { type Projection, type StorageDriver, type StreamHub, type StreamId } from '../log/index.js'
import { createProjection } from '../log/projection.js'
import { endsRun } from '../run/events.js'
import { DEFAULT_AUDIT_FILTER, type AuditFilter } from './filter.js'
import { DEFAULT_AUDIT_READER, toAuditRecord } from './project.js'
import type { AuditRecord } from './record.js'
import type { AuditStore } from './store.js'

export { UnreadableRecordError } from '../log/projection.js'
/**
 * Thrown when `waitFor` is asked for a position the projection stopped before
 * reaching. Named separately here because it is audit's published surface.
 */
export { ProjectionStoppedError as AuditStoppedError } from '../log/index.js'

/**
 * What the audit reader needs: the driver, the shared stream hub, and the store it writes to.
 *
 * @stable
 */
export interface AuditProjectionConfig {
  readonly driver: StorageDriver
  readonly hub: StreamHub
  readonly store: AuditStore
  /** Defaults to {@link DEFAULT_AUDIT_READER}. Give a rebuild its own name. */
  readonly reader?: string
  /** Defaults to {@link DEFAULT_AUDIT_FILTER}. */
  readonly filter?: AuditFilter
  /** How often a followed conversation asks for new run streams. Defaults to 1s. */
  readonly discoveryIntervalMs?: number
  /**
   * Called when a stream stops advancing. A failure also rejects whatever
   * `follow` or `waitFor` promise is outstanding, so this is how a caller hears
   * about one that arrives after everything has been awaited.
   */
  readonly onError?: (error: unknown, stream?: StreamId) => void
}

/**
 * The audit reader: it follows the log and writes audit records to a store.
 *
 * @internal
 */
export type AuditProjection = Projection

/**
 * Creates the audit reader. It follows each conversation's streams, keeps the
 * events the filter admits, and writes one record per event to the store.
 *
 * @stable
 */
export function createAuditProjection(config: AuditProjectionConfig): AuditProjection {
  const reader = config.reader ?? DEFAULT_AUDIT_READER
  const filter = config.filter ?? DEFAULT_AUDIT_FILTER
  return createProjection<AuditRecord>({
    driver: config.driver,
    hub: config.hub,
    store: config.store,
    reader,
    endsStream: endsRun,
    // No `fromSeq`, because there is no state to rebuild: every record audit
    // writes is decided by the one event in front of it.
    openStream: () => ({
      fold: (event) => {
        const record = toAuditRecord(event, { reader, filter })
        return record === undefined ? [] : [record]
      },
    }),
    ...(config.discoveryIntervalMs === undefined
      ? {}
      : { discoveryIntervalMs: config.discoveryIntervalMs }),
    ...(config.onError === undefined ? {} : { onError: config.onError }),
  })
}
