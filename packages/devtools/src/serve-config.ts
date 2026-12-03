/**
 * Checks what `whorl-dev` loads from `--config` or `--host-module`.
 *
 * Both files are plain JavaScript, so no compiler has looked at them. Before
 * this check, `whorl-dev` took whatever the file exported on trust. A field it
 * did not know, such as `slots` misplaced at the top level or a misspelled
 * `stepSetings`, was silently dropped, and the agent ran without it. Now any
 * field `whorl-dev` would not use stops it at startup, with the field named.
 */

import type { HostOptions } from './host.js'

/** What a `--config` file's default export holds. `createAgent` builds it. */
export interface ServeConfig {
  readonly db?: string
  readonly port?: number
  readonly bindAddress?: string
  readonly uiDir?: string
  readonly diagnosticsFile?: string
  readonly hostOptions?: HostOptions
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
} as const satisfies Record<keyof ServeConfig, true>

const HOST_OPTION_FIELDS = {
  agent: true,
  renderer: true,
  adapter: true,
  model: true,
  sampling: true,
  stepSettings: true,
  assembly: true,
  tools: true,
  slots: true,
  hooks: true,
  guardrail: true,
  secretHashKey: true,
} as const satisfies Record<keyof HostOptions, true>

const REQUIRED_HOST_OPTIONS = [
  'renderer',
  'adapter',
  'model',
  'sampling',
  'assembly',
  'secretHashKey',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
  'createAgent() and agentServeConfig() in @rrharvey/whorl-agent build this shape. ' +
  'Slots, resolvers, hooks and the guardrail go in the agent definition.'

/** Checks a `--config` file's default export. */
export function checkServeConfig(value: unknown, source: string): ServeConfig {
  if (!isRecord(value)) fail(source, ['the default export must be an object'], HINT)
  const issues = unknownFields(value, SERVE_CONFIG_FIELDS).map(
    (field) => `${field} is not a field whorl-dev uses`,
  )
  if (value['hostOptions'] !== undefined)
    issues.push(...hostIssues(value['hostOptions'], 'hostOptions'))
  if (issues.length > 0) fail(source, issues, HINT)
  // Every field was checked against the type's own field list just above.
  return value
}

/** Checks a `--host-module` file's default export. */
export function checkHostOptions(value: unknown, source: string): HostOptions {
  const issues = hostIssues(value, 'the default export')
  if (issues.length > 0) fail(source, issues, HINT)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked just above
  return value as HostOptions
}
