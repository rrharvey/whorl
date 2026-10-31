/**
 * `createAgent`: the config a small `whorl` host needs, in one call.
 *
 * The package splits an agent in two. `defineAgent` describes the agent: its
 * prompt, model, sampling, per-step settings, tools, step ceiling and budget.
 * The definition names no database and no server. The run helpers then place
 * that one definition somewhere:
 *
 * - `agentServeConfig` builds what `whorl-serve --config` loads, from a
 *   definition plus a provider and a SQLite path.
 * - `agentRunOptions` builds the agent's share of the arguments to `runTurn`,
 *   `resumeTurn`, `replayCase` and `createHttpHost`, from a definition plus a
 *   provider. The host adds its own driver and writer.
 *
 * `createAgent` does both steps at once for a host that only uses
 * `whorl-serve`:
 *
 * ```js
 * // devtools.local.mjs
 * import { createAgent, tool } from '@rrharvey/whorl-agent'
 * import { anthropicAdapter, anthropicRenderer, DEFAULT_MODEL } from '@rrharvey/whorl-anthropic'
 *
 * export default createAgent({
 *   renderer: anthropicRenderer,
 *   adapter: anthropicAdapter({ apiKey: process.env.ANTHROPIC_API_KEY }),
 *   model: DEFAULT_MODEL,
 *   systemPrompt: 'You are a concise assistant.',
 *   tools: [myTool],
 * })
 * ```
 *
 * `whorl-serve` owns the one writer a conversation gets. A host that also ran
 * its own `runTurn` loop against the same database would take that writer
 * over, and `whorl-serve`'s next write would be rejected.
 *
 * The host supplies `renderer` and `adapter`. This package does not import
 * `@rrharvey/whorl-anthropic` itself, so it can be type-checked and tested
 * without a model SDK or an API key.
 */

import type { SecretHashKey } from '@rrharvey/whorl-conversation'
import type {
  AssemblyConfig,
  ModelAdapter,
  Renderer,
  SamplingParams,
  StepSettingsFunction,
} from '@rrharvey/whorl-run'
import type { ToolRegistry } from '@rrharvey/whorl-tools'
import {
  agentRunOptions,
  defineAgent,
  type AgentDefinition,
  type AgentDefinitionOptions,
  type AgentProvider,
} from './definition.js'
import { loadOrCreateSecretHashKey } from './secret-key.js'

export {
  agentRunOptions,
  defineAgent,
  type AgentDefinition,
  type AgentDefinitionOptions,
  type AgentProvider,
  type AgentRunOptions,
} from './definition.js'
export {
  tool,
  type EffectfulToolSpec,
  type ReadOnlyToolSpec,
  type ToolOutcome,
  type ToolSpec,
} from './tool.js'

const DEFAULT_DB = 'data/agent.db'

export interface CreateAgentOptions extends AgentDefinitionOptions, AgentProvider {
  /** Where the SQLite file goes. Defaults to `'data/agent.db'`, resolved from the process's cwd. */
  readonly db?: string
}

/** Where `whorl-serve` runs a definition: the provider and, optionally, the SQLite path. */
export interface AgentServeOptions extends AgentProvider {
  /** Where the SQLite file goes. Defaults to `'data/agent.db'`, resolved from the process's cwd. */
  readonly db?: string
}

/** What a caller injects to run turns live. It has the same shape as `HostOptions` in `@rrharvey/whorl-devtools`. */
export interface AgentHostOptions {
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  readonly model: string
  readonly sampling: SamplingParams
  readonly stepSettings?: StepSettingsFunction
  readonly assembly: AssemblyConfig
  readonly tools?: ToolRegistry
  readonly secretHashKey: SecretHashKey
}

/** The shape `whorl-serve --config` loads: a database path and a host to run turns with. */
export interface AgentConfig {
  readonly db: string
  readonly hostOptions: AgentHostOptions
}

/**
 * Places a definition in `whorl-serve`.
 *
 * On first use it generates the secret key the keyed hashes need and writes
 * it beside the database, as `<db>.secret-key`. Later calls read it back.
 */
export function agentServeConfig(
  definition: AgentDefinition,
  options: AgentServeOptions,
): AgentConfig {
  const db = options.db ?? DEFAULT_DB
  return {
    db,
    hostOptions: {
      ...agentRunOptions(definition, options),
      secretHashKey: loadOrCreateSecretHashKey(db),
    },
  }
}

/** Defines an agent and places it in `whorl-serve`, in one call. */
export function createAgent(options: CreateAgentOptions): AgentConfig {
  return agentServeConfig(defineAgent(options), options)
}
