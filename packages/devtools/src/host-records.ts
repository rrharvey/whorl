/**
 * Records a host keeps of the work a tool did inside its call, asked for by
 * run and shown beside the run.
 *
 * Whorl hands every tool its run id and tool call id. A host that keeps its own
 * table of what a handler did, such as each paid call it made, keys that table
 * on those ids. A `HostRecordsProvider` is how the dev tools ask the host for
 * those rows. The host owns the rows and their schema. Whorl only asks for
 * them by run and lays them out.
 *
 * A record is never an event. It has no `seq` and no place in a stream, so it
 * never enters a fold. It attaches to its run, and to its tool call when it
 * has one, and keeps its own id.
 */

import type { RunId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import type { HostRecord, HostRecordsProvider } from '@rrharvey/whorl-metrics'
import { listRuns } from './runs.js'

// The types live in the metrics package, so a host's agent config can name a
// provider without depending on the dev tools.
export type { HostRecord, HostRecordsProvider }

/**
 * The host's records for a run and every run beneath it, such as a sub-agent
 * the run set going, oldest first.
 *
 * With no provider the answer is an empty list, which is what a host that keeps no
 * records of its own has to show.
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

/** The host's records for every run in a conversation, oldest first. */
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
