/**
 * The dev tools surface: one function library, an HTTP server, and the
 * `whorl` CLI. The server and the CLI both call these functions and compute
 * nothing of their own, so they cannot disagree.
 *
 * Almost everything here is a reader. `resolveTenant`, `listConversations`,
 * `conversationTree`, `listRuns`, `runTrace`, `conversationCost`/`runCost`,
 * `runReport`/`conversationReport`, `scoreRun`, `runSlots`, and `healthReport` all fold projections and stores that already
 * exist for other reasons. `verifyRun`, `runReplay`/`editPrompt`, and
 * `compareRuns` are the "try things" verbs, and the two that run anything
 * live take a `HostOptions` — this package imports no provider package of its
 * own, the same posture `createHttpHost` already takes.
 *
 * @packageDocumentation
 */

export { openDriver, type DatabaseOptions } from './db.js'

export {
  listTenants,
  type ListTenantsOptions,
  type TenantLabeler,
  type TenantListing,
} from './tenant.js'

export {
  listConversations,
  type ConversationListing,
  type ListConversationsOptions,
} from './conversations.js'

export { type RunListing } from './runs.js'
export { type TimelineRun } from './timeline.js'

export type { AgentsHostOptions, ConfigHostOptions, HostAgentOptions, HostOptions } from './host.js'

export { type HostRecord, type HostRecordsProvider } from './host-records.js'

export { type ReplayResult, type RunAddress, type RunTaint } from './replay.js'

export { type RunLogLine } from './run-log.js'

export { createDevtoolsServer, type DevtoolsServer, type DevtoolsServerOptions } from './server.js'

export { runCli, type CliDeps, type CliResult } from './cli.js'
