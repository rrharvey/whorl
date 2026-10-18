/**
 * `createAgent`: the config a small `whorl` host needs, in one call.
 *
 * The framework's own pieces — a driver, a conversation writer, an assembly
 * policy, a run loop — are each a package for the same reason the log is
 * append-only: so nothing has to agree with anything else about what a "host"
 * is. That is right for the framework and heavy for a first project. This
 * package is the opposite kind of thing: one function, opinionated defaults,
 * and no ambition to be anything else that already has a name.
 *
 * `createAgent` does not run turns. It builds the `ServeConfig` shape
 * `whorl-serve --config` reads — `db` and a `hostOptions` — so `whorl-serve`
 * owns the one writer this conversation gets and the dev tools UI is how you
 * talk to it. A host that also ran its own `runTurn` loop against the same
 * database would open a second writer and fence whichever one wrote second;
 * see `docs/devtools.md` in the main repo for why that rule exists. So the
 * whole surface here is:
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
 * then `whorl-serve --config devtools.local.mjs`, and the UI is the client.
 *
 * `renderer`/`adapter`/`model` stay host-supplied rather than this package
 * importing `@rrharvey/whorl-anthropic` itself: every package here but that one
 * has no runtime dependency on a model provider, and a facade that broke that
 * would be the one package in the framework you could not typecheck or test
 * without an SDK and an API key.
 */

import type { SecretHashKey } from '@rrharvey/whorl-conversation'
import type {
  AssemblyConfig,
  ModelAdapter,
  Renderer,
  SamplingParams,
  StepSettingsFunction,
} from '@rrharvey/whorl-run'
import { toolRegistry, type ToolHandler, type ToolRegistry } from '@rrharvey/whorl-tools'
import { loadOrCreateSecretHashKey } from './secret-key.js'

export {
  tool,
  type EffectfulToolSpec,
  type ReadOnlyToolSpec,
  type ToolOutcome,
  type ToolSpec,
} from './tool.js'

const DEFAULT_DB = 'data/agent.db'
const DEFAULT_BUDGET_LIMIT = 200_000
const DEFAULT_SAMPLING: SamplingParams = { maxOutputTokens: 1024, effort: 'low' }

export interface CreateAgentOptions {
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  readonly model: string
  /** What the model is told about who it is. Recorded and rebuildable — see `context.assembled`. */
  readonly systemPrompt: string
  /** Bump this when `systemPrompt`'s text changes. Defaults to `'agent@1'`. */
  readonly systemPromptVersion?: string
  readonly tools?: readonly ToolHandler[]
  /** Where the SQLite file goes. Defaults to `'data/agent.db'`, resolved from the process's cwd. */
  readonly db?: string
  readonly budgetLimit?: number
  readonly sampling?: SamplingParams
  /**
   * Picks the model, the sampling and the tool choice for each step of a turn.
   * Whatever it leaves out falls back to `model` and `sampling`. Leave it out
   * and every step runs the same way.
   */
  readonly stepSettings?: StepSettingsFunction
}

/** What a caller injects to run turns live — see `@rrharvey/whorl-devtools`'s `HostOptions`, same shape. */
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

export function createAgent(options: CreateAgentOptions): AgentConfig {
  const db = options.db ?? DEFAULT_DB
  return {
    db,
    hostOptions: {
      renderer: options.renderer,
      adapter: options.adapter,
      model: options.model,
      sampling: options.sampling ?? DEFAULT_SAMPLING,
      ...(options.stepSettings === undefined ? {} : { stepSettings: options.stepSettings }),
      assembly: {
        budgetLimit: options.budgetLimit ?? DEFAULT_BUDGET_LIMIT,
        systemPrompt: {
          text: options.systemPrompt,
          version: options.systemPromptVersion ?? 'agent@1',
        },
      },
      ...(options.tools === undefined ? {} : { tools: toolRegistry(options.tools) }),
      secretHashKey: loadOrCreateSecretHashKey(db),
    },
  }
}
