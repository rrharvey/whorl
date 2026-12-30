/**
 * `createAgent`: the config a small `whorl` host needs, in one call.
 *
 * The package splits an agent in two. `defineAgent` describes the agent: its
 * prompt, model, model settings, per-step settings, tools, step ceiling, budget,
 * slots, resolvers, hooks, skills and guardrail. The definition names no database and
 * no server. The run helpers then place that one definition somewhere:
 *
 * - `agentServeConfig` builds what `whorl-dev --config` loads, from a
 *   definition plus a provider and a SQLite path. `whorl-dev` is the local
 *   development UI, not a production server.
 * - `agentRunOptions` builds the agent's share of the arguments to `runTurn`,
 *   `resumeTurn`, `replayCase` and `createHttpHost`, from a definition plus a
 *   provider. The host adds its own driver, writer and identity resolver.
 *
 * `agentsServeConfig` builds the `whorl-dev` config for several agents at once.
 *
 * `createAgent` does both steps at once for a host that only uses
 * `whorl-dev`:
 *
 * ```js
 * // whorl.config.ts
 * import { createAgent, tool } from './index.js'
 * import { anthropicProvider, DEFAULT_MODEL } from '@rharvey/whorl-anthropic'
 *
 * export default createAgent({
 *   provider: anthropicProvider(), // reads ANTHROPIC_API_KEY
 *   model: DEFAULT_MODEL,
 *   systemPrompt: 'You are a concise assistant.',
 *   tools: [myTool],
 * })
 * ```
 *
 * `whorl-dev` owns the one writer a conversation gets. A host that also ran
 * its own `runTurn` loop against the same database would take that writer
 * over, and `whorl-dev`'s next write would be rejected.
 *
 * The host supplies the `provider`. This package does not import
 * `@rharvey/whorl-anthropic` itself, so it can be type-checked and tested
 * without a model SDK or an API key.
 *
 * @packageDocumentation
 */

import type { SecretHashKey } from '../conversation/index.js'
import type { HostRecorder, HostRecordsProvider, PriceSheet } from '../metrics/index.js'
import type { AgentRunConfig, ModelProvider, Renderer } from '../run/index.js'
import {
  agentRunOptions,
  defineAgent,
  type AgentDefinition,
  type AgentDefinitionOptions,
} from './definition.js'

export {
  startConversation,
  type AgentConversation,
  type AgentReply,
  type SendOptions,
  type StartConversationOptions,
} from './conversation.js'
export {
  agentRunOptions,
  defineAgent,
  type AgentAssemblyOptions,
  type AgentDefinition,
  type AgentDefinitionOptions,
  type AgentRunOptions,
} from './definition.js'
export type { ModelProvider, ToolCallDecision } from '../run/index.js'
// Re-exported so an agent's hooks, guardrails and slots need no other package.
export {
  inlineText,
  type Guardrail,
  type GuardrailInput,
  type GuardrailVerdict,
  type ProposalHook,
  type ProposalHookContext,
  type Resolver,
  type ResolverContext,
} from '../run/index.js'
export type { SlotDeclaration } from '../slots/index.js'
// Re-exported so a `whorl.config.ts` can write its price sheet and create
// its recorder without installing the metrics package itself.
export {
  createHostRecorder,
  MemoryHostRecordStore,
  staticPriceSheet,
  type HostCost,
  type HostModelAttempt,
  type HostModelCall,
  type HostModelFailure,
  type HostModelMessage,
  type HostModelPart,
  type HostModelRequest,
  type HostModelResponse,
  type HostModelUsage,
  type HostRecord,
  type HostRecordContext,
  type HostRecorder,
  type HostRecorderOptions,
  type HostRecordItem,
  type HostRecordsProvider,
  type HostRecordStart,
  type HostRecordStore,
  type MeteredSpend,
  type MeterPrice,
  type ModelPrice,
  type PriceSheet,
} from '../metrics/index.js'
export { DEFAULT_SKILL_LIMIT, skillTools, type Skill, type SkillFile } from './skills.js'
export {
  clientTool,
  isClientTool,
  tool,
  type AgentTool,
  type ClientTool,
  type ClientToolSpec,
  type EffectfulToolSpec,
  type ReadOnlyToolSpec,
  type ToolOutcome,
  type ToolSpec,
} from './tool.js'
export type {
  ArgumentsOf,
  SchemaIssue,
  SchemaResult,
  StandardToolSchema,
  ToolInputSchema,
} from './schema.js'
export type { JsonValue } from '../events/index.js'
export type { ReplyOf, ReplySchema } from '../run/reply.js'
export type {
  ApprovalRule,
  ToolArguments,
  ToolContext,
  ToolResult,
  ToolSlotMember,
  ToolSlotWrite,
} from '../tools/index.js'

const DEFAULT_DB = 'data/agent.db'

/**
 * Everything `createAgent` takes: the agent's definition and how to serve it.
 *
 * @stable
 */
export interface CreateAgentOptions extends AgentDefinitionOptions, AgentServeOptions {}

/**
 * Where `whorl-dev` runs a definition: the provider and, optionally, the SQLite path.
 *
 * @stable
 */
export interface AgentServeOptions {
  /** The model provider every turn talks to, such as `anthropicProvider()`. */
  readonly provider: ModelProvider
  /**
   * The value every tool, hook and guardrail reads as `host` on each turn
   * `whorl-dev` runs. Whorl never writes it to the log.
   */
  readonly hostContext?: unknown
  /**
   * Where the SQLite file goes. Defaults to `'data/agent.db'`. `whorl-dev`
   * reads a relative path from the config file's folder, and keeps the secret
   * key beside the database as `<db>.secret-key`.
   */
  readonly db?: string
  /**
   * What each model costs, so `whorl-dev` shows money beside tokens. Build it
   * with `staticPriceSheet`. Whorl ships no prices, so without a sheet every
   * cost reads as unpriced and only tokens show.
   */
  readonly prices?: PriceSheet
  /**
   * Reads the records the host keeps of work its tools and checks did, such
   * as a model call a tool made, so `whorl-dev` shows each one beside its run
   * and adds its cost to the run's.
   */
  readonly hostRecords?: HostRecordsProvider
  /**
   * The recorder the agent's tools write to, for a host that keeps no table
   * of its own. `whorl-dev` gives it a store in the SQLite file when it was
   * created without one, and reads its rows when `hostRecords` is not given.
   */
  readonly hostRecorder?: HostRecorder
  /**
   * The readers the host runs against its log, by the name each saves its
   * checkpoints under. A Delete in `whorl-dev` erases a conversation once
   * every one of them has read past it. Omit it and Delete waits for every
   * reader that has saved a place in the database.
   */
  readonly readers?: readonly string[]
  /**
   * Renderers besides the agent's own, so `whorl-dev` can rebuild a step
   * another one wrote, such as an experiment variant on another provider.
   */
  readonly renderers?: readonly Renderer[]
}

/**
 * What `whorl-dev` runs turns with: the agent's run options and, when the host
 * keeps its own, the key the keyed hashes need. Without a key, `whorl-dev`
 * reads it from `<db>.secret-key` beside the database it opens, and generates
 * that file on the first run. It has the same shape as `ConfigHostOptions` in
 * `@rharvey/whorl-devtools`.
 *
 * @stable
 */
export interface AgentHostOptions extends AgentRunConfig {
  readonly secretHashKey?: SecretHashKey
  /** The value every tool, hook and guardrail reads as `host` on each turn. */
  readonly hostContext?: unknown
}

/**
 * The shape `whorl-dev --config` loads: a database path, a host to run turns
 * with and, when given, the price sheet, the host records provider, the
 * recorder, the readers a delete waits for and any more renderers.
 *
 * @stable
 */
export interface AgentConfig {
  readonly db: string
  readonly hostOptions: AgentHostOptions
  readonly prices?: PriceSheet
  readonly hostRecords?: HostRecordsProvider
  readonly hostRecorder?: HostRecorder
  readonly readers?: readonly string[]
  readonly renderers?: readonly Renderer[]
}

/**
 * Places a definition in `whorl-dev`.
 *
 * It reads and writes no files. `whorl-dev` finds the secret key the keyed
 * hashes need once it knows which database it opens, in `<db>.secret-key`
 * beside it.
 *
 * @stable
 */
export function agentServeConfig(
  definition: AgentDefinition,
  options: AgentServeOptions,
): AgentConfig {
  const db = options.db ?? DEFAULT_DB
  return {
    db,
    hostOptions: {
      ...agentRunOptions(definition, options.provider),
      ...(options.hostContext === undefined ? {} : { hostContext: options.hostContext }),
    },
    ...(options.prices === undefined ? {} : { prices: options.prices }),
    ...(options.hostRecords === undefined ? {} : { hostRecords: options.hostRecords }),
    ...(options.hostRecorder === undefined ? {} : { hostRecorder: options.hostRecorder }),
    ...(options.readers === undefined ? {} : { readers: options.readers }),
    ...(options.renderers === undefined ? {} : { renderers: options.renderers }),
  }
}

/**
 * One agent of several in `whorl-dev`: what `agentRunOptions` returns, and the
 * value its tools, hooks and guardrails read as `host`.
 *
 * @stable
 */
export interface ServedAgentOptions extends AgentRunConfig {
  /** The value every tool, hook and guardrail of this agent reads as `host` on each turn. */
  readonly hostContext?: unknown
}

/**
 * Everything `agentsServeConfig` takes: the agents, and what they share.
 *
 * @stable
 */
export interface AgentsServeOptions extends Omit<AgentServeOptions, 'provider' | 'hostContext'> {
  /**
   * The agents by name, each as `agentRunOptions` returns it. The same map
   * works as `agents` in `createHttpHost`.
   */
  readonly agents: Readonly<Record<string, ServedAgentOptions>>
  /**
   * The agent for a conversation that has messages and names none. Defaults to
   * the first in `agents`.
   */
  readonly defaultAgent?: string
}

/**
 * The shape `whorl-dev --config` loads for several agents over one database.
 *
 * @stable
 */
export interface AgentsConfig extends Omit<AgentConfig, 'hostOptions'> {
  readonly agents: Readonly<Record<string, ServedAgentOptions>>
  readonly defaultAgent?: string
}

/**
 * Places several agents in one `whorl-dev`, over one database.
 *
 * ```ts
 * export default agentsServeConfig({
 *   db: 'data/agents.db',
 *   agents: {
 *     notes: agentRunOptions(notesAgent, provider),
 *     weather: agentRunOptions(weatherAgent, provider),
 *   },
 * })
 * ```
 *
 * You pick the agent when you start a conversation, and the first message ties
 * the conversation to it. The database, prices, host records and readers are
 * shared by every agent.
 *
 * @stable
 */
export function agentsServeConfig(options: AgentsServeOptions): AgentsConfig {
  return { ...options, db: options.db ?? DEFAULT_DB }
}

/**
 * Defines an agent and places it in `whorl-dev`, in one call.
 *
 * @stable
 */
export function createAgent(options: CreateAgentOptions): AgentConfig {
  return agentServeConfig(defineAgent(options), options)
}
