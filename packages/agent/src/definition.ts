/**
 * An agent definition: what an agent is, with nothing about where it runs.
 *
 * A definition holds the system prompt and its version, the model, the
 * sampling, the per-step settings, the tools, the step ceiling and the budget.
 * It names no database, no server and no model provider. So one definition can
 * feed a host's own HTTP server, its eval suite and `whorl-serve`, and all
 * three run the same agent.
 *
 * The provider stays out on purpose. The renderer and the adapter carry an API
 * key and a network client, and an eval may swap the adapter for a recorded
 * one. `agentRunOptions` joins a definition to a provider at the moment a run
 * needs both.
 */

import type {
  AssemblyConfig,
  Guardrail,
  ModelAdapter,
  ProposalHookRegistry,
  Renderer,
  SamplingParams,
  StepSettingsFunction,
  TurnRequest,
} from '@rrharvey/whorl-run'
import { toolRegistry, type ToolHandler, type ToolRegistry } from '@rrharvey/whorl-tools'

const DEFAULT_BUDGET_LIMIT = 200_000
const DEFAULT_SAMPLING: SamplingParams = { maxOutputTokens: 1024, effort: 'low' }
const DEFAULT_SYSTEM_PROMPT_VERSION = 'agent@1'

export interface AgentDefinitionOptions {
  /**
   * The agent's name, such as `weather`. Written on every run's `run.started`,
   * and the name a host serving several agents binds each conversation to.
   * Leave it out for a host that runs one agent and binds nothing.
   */
  readonly name?: string
  /** The model every step calls, unless `stepSettings` picks another for that step. */
  readonly model: string
  /** What the model is told about who it is. Recorded on every turn, with its version. */
  readonly systemPrompt: string
  /** Bump this when `systemPrompt`'s text changes. Defaults to `'agent@1'`. */
  readonly systemPromptVersion?: string
  readonly tools?: readonly ToolHandler[]
  /** Defaults to 1024 output tokens at low effort. */
  readonly sampling?: SamplingParams
  /**
   * Picks the model, the sampling and the tool choice for each step of a turn.
   * Whatever it leaves out falls back to `model` and `sampling`. Leave it out
   * and every step runs the same way.
   */
  readonly stepSettings?: StepSettingsFunction
  /** How many steps one turn may take. Leave it out for the run loop's own ceiling. */
  readonly maxSteps?: number
  /** In the context estimator's units. Defaults to 200,000. */
  readonly budgetLimit?: number
}

/**
 * A definition with every default filled in.
 *
 * It has the same fields as {@link AgentDefinitionOptions}, so a variant is a
 * spread: `defineAgent({ ...weather, model: 'small-model' })`.
 */
export interface AgentDefinition {
  readonly name?: string
  readonly model: string
  readonly systemPrompt: string
  readonly systemPromptVersion: string
  readonly tools: readonly ToolHandler[]
  readonly sampling: SamplingParams
  readonly stepSettings?: StepSettingsFunction
  readonly maxSteps?: number
  readonly budgetLimit: number
}

/** The model provider a run talks to. A definition never holds one. */
export interface AgentProvider {
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
}

/**
 * The agent's share of a run's arguments.
 *
 * `runTurn`, `resumeTurn`, `replayCase` and `createHttpHost` each take these
 * fields under these names. A host spreads them in and adds what belongs to
 * where it runs, such as the driver and the conversation writer.
 */
export interface AgentRunOptions {
  /** The definition's name, which `run.started` records. Absent when it has none. */
  readonly agent?: string
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  readonly model: string
  readonly sampling: SamplingParams
  readonly stepSettings?: StepSettingsFunction
  readonly assembly: AssemblyConfig
  readonly tools?: ToolRegistry
  /**
   * The run's declared slots, and the resolvers their `ref` members need.
   * `agentRunOptions` never sets this: a host adds it beside the spread.
   */
  readonly slots?: NonNullable<TurnRequest['slots']>
  /**
   * Pre-assembly hooks, run before every step. `agentRunOptions` never sets
   * this, since a hook is host code that reads the host's own data, and a
   * definition names no database. A host adds it beside the spread.
   * `replayCase` takes no hooks. A replay reads its slots from the case.
   */
  readonly hooks?: ProposalHookRegistry
  /**
   * Checks each covered step's text before it is sent or stored.
   * `agentRunOptions` never sets this. A check is host code, often one that
   * records why it refused, so a host adds it beside the spread.
   */
  readonly guardrail?: Guardrail
}

/**
 * Fills in the defaults and checks the tools.
 *
 * Two tools with the same name throw here, at definition time. Without this
 * check the mistake would surface on the first run.
 */
export function defineAgent(options: AgentDefinitionOptions): AgentDefinition {
  const tools = options.tools ?? []
  toolRegistry(tools)
  if (
    options.maxSteps !== undefined &&
    !(Number.isInteger(options.maxSteps) && options.maxSteps >= 1)
  ) {
    throw new RangeError(`maxSteps must be a whole number of at least 1, got ${options.maxSteps}`)
  }
  if (options.name !== undefined && options.name.trim() === '') {
    throw new RangeError('an agent name must not be empty')
  }
  return Object.freeze({
    ...(options.name === undefined ? {} : { name: options.name }),
    model: options.model,
    systemPrompt: options.systemPrompt,
    systemPromptVersion: options.systemPromptVersion ?? DEFAULT_SYSTEM_PROMPT_VERSION,
    tools,
    sampling: options.sampling ?? DEFAULT_SAMPLING,
    ...(options.stepSettings === undefined ? {} : { stepSettings: options.stepSettings }),
    ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
    budgetLimit: options.budgetLimit ?? DEFAULT_BUDGET_LIMIT,
  })
}

/**
 * Joins a definition to a provider, in the shape the run functions take.
 *
 * ```ts
 * await runTurn({ ...agentRunOptions(weather, provider), driver, conversation, context })
 * ```
 *
 * The result leaves `tools` out when the definition has none, which is what
 * the run functions read as "this run offers no tools".
 */
export function agentRunOptions(
  definition: AgentDefinition,
  provider: AgentProvider,
): AgentRunOptions {
  return {
    ...(definition.name === undefined ? {} : { agent: definition.name }),
    renderer: provider.renderer,
    adapter: provider.adapter,
    model: definition.model,
    sampling: definition.sampling,
    ...(definition.stepSettings === undefined ? {} : { stepSettings: definition.stepSettings }),
    assembly: {
      budgetLimit: definition.budgetLimit,
      systemPrompt: { text: definition.systemPrompt, version: definition.systemPromptVersion },
      ...(definition.maxSteps === undefined ? {} : { maxSteps: definition.maxSteps }),
    },
    ...(definition.tools.length === 0 ? {} : { tools: toolRegistry(definition.tools) }),
  }
}
