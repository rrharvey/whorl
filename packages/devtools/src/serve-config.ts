/**
 * Checks what `whorl-dev` loads from `--config` or `--host-module`.
 *
 * Both files are plain JavaScript, so no compiler has looked at them. Before
 * this check, `whorl-dev` took whatever the file exported on trust. A field it
 * did not know, such as `slots` misplaced at the top level or a misspelled
 * `stepSetings`, was silently dropped, and the agent ran without it. Now any
 * field `whorl-dev` would not use stops it at startup, with the field named.
 */

import type { HostRecorder, HostRecordsProvider, PriceSheet } from '@rharvey/whorl/metrics'
import type { Renderer } from '@rharvey/whorl/run'
import type { ConfigHostOptions } from './host.js'

/** What a `--config` file's default export holds. `createAgent` builds it. */
export interface ServeConfig {
  readonly db?: string
  readonly port?: number
  readonly bindAddress?: string
  readonly uiDir?: string
  readonly diagnosticsFile?: string
  /**
   * The host `whorl-dev` runs turns with. Leave out its `secretHashKey` and
   * `whorl-dev` keeps the key in `<database>.secret-key`, beside the database
   * it opens.
   */
  readonly hostOptions?: ConfigHostOptions
  /**
   * What each model costs, so the screen can show money beside tokens.
   * `staticPriceSheet` in `@rharvey/whorl/metrics` builds one from a plain
   * table. Without it, every cost reads as unpriced.
   */
  readonly prices?: PriceSheet
  /**
   * Reads the records the host keeps of work its tools and checks did, such
   * as a model call a tool made. The screen shows each one beside its run.
   * Without it, no host records show.
   */
  readonly hostRecords?: HostRecordsProvider
  /**
   * The recorder the agent's tools write to. When it was created without a
   * store, `whorl-dev` gives it one in the SQLite file. When `hostRecords` is
   * not given, the screen reads the recorder's rows.
   */
  readonly hostRecorder?: HostRecorder
  /**
   * The readers the host runs against its log, by the name each saves its
   * checkpoints under. A deleted conversation is erased once every one of them
   * has read past it. Omit it and Delete waits for every reader that has saved
   * a place in the database.
   * The health strip also lists one that never started.
   */
  readonly readers?: readonly string[]
  /**
   * Renderers besides the agent's own, so the screen can rebuild a step
   * another one wrote, such as an experiment variant on another provider.
   * Each step is rebuilt by the one whose version it recorded.
   */
  readonly renderers?: readonly Renderer[]
}

// `satisfies` makes the compiler list every field of each type here, so a new
// field cannot be added to the type and forgotten in this check.
const SERVE_CONFIG_FIELDS = {
  db: true,
  port: true,
  bindAddress: true,
  uiDir: true,
  diagnosticsFile: true,
  hostOptions: true,
  prices: true,
  hostRecords: true,
  hostRecorder: true,
  readers: true,
  renderers: true,
} as const satisfies Record<keyof ServeConfig, true>

const HOST_OPTION_FIELDS = {
  agent: true,
  renderer: true,
  adapter: true,
  model: true,
  modelSettings: true,
  stepSettings: true,
  replySchema: true,
  replyRetries: true,
  assembly: true,
  tools: true,
  slots: true,
  hooks: true,
  guardrails: true,
  guardrail: true,
  policy: true,
  secretHashKey: true,
  hostContext: true,
} as const satisfies Record<keyof ConfigHostOptions, true>

const REQUIRED_HOST_OPTIONS = ['renderer', 'adapter', 'model', 'modelSettings', 'assembly'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A renderer names its version and renders. */
function isRenderer(value: unknown): boolean {
  return (
    isRecord(value) && typeof value['version'] === 'string' && typeof value['render'] === 'function'
  )
}

/** A recorder records, binds, and answers as a provider. */
function isHostRecorder(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value['record'] === 'function' &&
    typeof value['bind'] === 'function' &&
    typeof value['provider'] === 'function'
  )
}

/** A price sheet names its version and currency and answers `priceFor`. */
function isPriceSheet(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value['version'] === 'string' &&
    typeof value['currency'] === 'string' &&
    typeof value['priceFor'] === 'function'
  )
}

function unknownFields(value: Record<string, unknown>, known: object): string[] {
  return Object.keys(value).filter((key) => !Object.hasOwn(known, key))
}

function hostIssues(value: unknown, label: string): string[] {
  if (!isRecord(value)) return [`${label} must be an object`]
  const issues: string[] = []
  for (const field of REQUIRED_HOST_OPTIONS) {
    if (value[field] === undefined) issues.push(`${label}.${field} is missing`)
  }
  for (const field of unknownFields(value, HOST_OPTION_FIELDS)) {
    issues.push(`${label}.${field} is not a field whorl-dev uses`)
  }
  return issues
}

function fail(source: string, issues: readonly string[], hint: string): never {
  throw new Error(`${source} is not a config whorl-dev can run:\n- ${issues.join('\n- ')}\n${hint}`)
}

const HINT =
  'createAgent() and agentServeConfig() in @rharvey/whorl build this shape. ' +
  'Slots, resolvers, hooks and the guardrail go in the agent definition.'

/** Checks a `--config` file's default export. */
export function checkServeConfig(value: unknown, source: string): ServeConfig {
  if (!isRecord(value)) fail(source, ['the default export must be an object'], HINT)
  const issues = unknownFields(value, SERVE_CONFIG_FIELDS).map(
    (field) => `${field} is not a field whorl-dev uses`,
  )
  if (value['hostOptions'] !== undefined)
    issues.push(...hostIssues(value['hostOptions'], 'hostOptions'))
  if (value['prices'] !== undefined && !isPriceSheet(value['prices'])) {
    issues.push(
      'prices must be a price sheet, such as one staticPriceSheet() in @rharvey/whorl/metrics builds',
    )
  }
  if (value['hostRecords'] !== undefined && typeof value['hostRecords'] !== 'function') {
    issues.push('hostRecords must be a function that answers with the records for a set of runs')
  }
  if (value['hostRecorder'] !== undefined && !isHostRecorder(value['hostRecorder'])) {
    issues.push(
      'hostRecorder must be a recorder, such as one createHostRecorder() in @rharvey/whorl/metrics builds',
    )
  }
  const readers = value['readers']
  if (
    readers !== undefined &&
    !(Array.isArray(readers) && readers.every((reader) => typeof reader === 'string'))
  ) {
    issues.push('readers must be a list of reader names, such as ["metrics", "audit"]')
  }
  const renderers = value['renderers']
  if (renderers !== undefined && !(Array.isArray(renderers) && renderers.every(isRenderer))) {
    issues.push('renderers must be a list of renderers, each with a version and a render function')
  }
  if (issues.length > 0) fail(source, issues, HINT)
  // Every field was checked against the type's own field list just above.
  return value
}

/** Checks a `--host-module` file's default export. */
export function checkHostOptions(value: unknown, source: string): ConfigHostOptions {
  const issues = hostIssues(value, 'the default export')
  if (issues.length > 0) fail(source, issues, HINT)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked just above
  return value as ConfigHostOptions
}
