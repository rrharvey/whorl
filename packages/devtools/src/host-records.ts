/**
 * Records a host keeps of the work a tool did inside its call, asked for by
 * run and shown beside the run.
 *
 * Whorl hands every tool its run id and tool call id. A host that keeps its own
 * table of what a handler did, such as each paid call it made, keys that table
 * on those ids. A `HostRecordsProvider` is how the dev tools ask the host for
 * those rows. The host owns the rows and their schema. Whorl only asks for
 * them by run and lays them out. A host with no table of its own uses the
 * recorder in `whorl/metrics`, and {@link hostRecordsFrom} binds that recorder
 * to the dev tools' database and reads its rows the same way.
 *
 * A record is never an event. It has no `seq` and no place in a stream, so it
 * never enters a fold. It attaches to its run, and to its tool call when it
 * has one, and keeps its own id.
 */

import type { RunId } from '@rrharvey/whorl/events'
import type { ConversationEraser } from '@rrharvey/whorl/conversation'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl/log'
import type { HostRecord, HostRecorder, HostRecordsProvider } from '@rrharvey/whorl/metrics'
import { SqliteDriver } from '@rrharvey/whorl/sqlite'
import { SqliteHostRecordStore } from '@rrharvey/whorl/sqlite-stores'
import { listRuns } from './runs.js'

// The types live in the metrics package, so a host's agent config can name a
// provider without depending on the dev tools.
export type { HostRecord, HostRecordsProvider } from '@rrharvey/whorl/metrics'

/**
 * The host's records for a run and every run beneath it, such as a sub-agent
 * the run set going, oldest first.
 *
 * With no provider the answer is an empty list, which is what a host that keeps no
 * records of its own has to show.
 *
 * @internal
 */
export async function runHostRecords(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  provider: HostRecordsProvider | undefined,
): Promise<readonly HostRecord[]> {
  if (provider === undefined) return []
  const runIds = runsBeneath(await listRuns(driver, scope), runId)
  return byStart(await provider(scope, runIds))
}

/**
 * The host's records for every run in a conversation, oldest first.
 *
 * @internal
 */
export async function conversationHostRecords(
  driver: StorageDriver,
  scope: ConversationScope,
  provider: HostRecordsProvider | undefined,
): Promise<readonly HostRecord[]> {
  if (provider === undefined) return []
  const runs = await listRuns(driver, scope)
  if (runs.length === 0) return []
  return byStart(
    await provider(
      scope,
      runs.map((run) => run.runId),
    ),
  )
}

/**
 * A run and every run beneath it, the run itself first.
 *
 * A run beneath another names it as `parentRunId`, and a run beneath that one
 * names it in turn. A child can be listed before its parent, so the walk
 * repeats until a pass adds nothing.
 */
export function runsBeneath(
  runs: readonly { readonly runId: RunId; readonly parentRunId?: RunId | undefined }[],
  runId: RunId,
): readonly RunId[] {
  const found: RunId[] = [runId]
  const wanted = new Set<string>([String(runId)])
  let grew = true
  while (grew) {
    grew = false
    for (const run of runs) {
      if (wanted.has(String(run.runId)) || run.parentRunId === undefined) continue
      if (!wanted.has(String(run.parentRunId))) continue
      wanted.add(String(run.runId))
      found.push(run.runId)
      grew = true
    }
  }
  return found
}

/** Oldest first, and by id where two started in the same millisecond, so the order is stable. */
function byStart(records: readonly HostRecord[]): readonly HostRecord[] {
  return records.toSorted((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** Where the dev tools find a host's records: a provider, a recorder, or both. */
export interface HostRecordSources {
  readonly hostRecords?: HostRecordsProvider
  readonly hostRecorder?: HostRecorder
}

/**
 * Gives a recorder created without a store the SQLite store in the dev tools'
 * own database, and answers with the provider the screen and the commands read.
 *
 * A host's own `hostRecords` wins over the recorder's rows. The recorder is
 * still bound when both are given, because its tools write to it either way.
 * A driver that is not SQLite gets no store here. A host on another database
 * passes its store to `createHostRecorder` itself, such as the Postgres one.
 */
export function hostRecordsFrom(
  sources: HostRecordSources,
  driver: StorageDriver,
): HostRecordsProvider | undefined {
  const recorder = sources.hostRecorder
  if (recorder?.canBind === true && driver instanceof SqliteDriver) {
    recorder.bind(new SqliteHostRecordStore(driver))
  }
  return sources.hostRecords ?? recorder?.provider
}

/**
 * The erasers a delete calls for the host's records: the recorder's own
 * `erase`, when the host gave a recorder. A host that keeps its records in a
 * table of its own erases them itself. Call it after {@link hostRecordsFrom},
 * which gives the recorder its store.
 */
export function hostRecordErasers(
  sources: Pick<HostRecordSources, 'hostRecorder'>,
): readonly ConversationEraser[] {
  const recorder = sources.hostRecorder
  if (recorder === undefined) return []
  return [{ name: 'host-records', erase: (scope) => recorder.erase(scope) }]
}
