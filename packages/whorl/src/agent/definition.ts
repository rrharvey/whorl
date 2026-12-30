/**
 * An agent definition: what an agent is, with nothing about where it runs.
 *
 * A definition holds the system prompt and its version, the model, the
 * model settings, the per-step settings, the tools, the step ceiling and the budget.
 * It also holds the slots the agent sees beside the transcript and where they
 * go in the request, the resolvers that turn a slot's references into text,
 * the pre-assembly hooks that fill slots, the skills the model may load, and
 * the guardrail. It names no database, no server and no model
 * provider. So one definition can feed a host's own HTTP server, its eval
 * suite and `whorl-dev`, and all three run the same agent.
 *
 * Tools, resolvers and hooks are host code, and they may read the host's own
 * data. They belong to the definition all the same. A tool that looks up a
 * forecast and a hook that loads a user's settings are both part of what the
 * agent is, and a host that had to wire some of them in one place and the rest
 * in another got it wrong.
 *
 * The provider stays out on purpose. The renderer and the adapter carry an API
 * key and a network client, and an eval may swap the adapter for a recorded
 * one. `agentRunOptions` joins a definition to a provider at the moment a run
 * needs both.
 */

import {
  type AgentRunConfig,
  type AssemblyConfig,
  type AssemblyPolicy,
  type Guardrail,
  type ModelProvider,
  type ProposalHook,
  type Resolver,
  type ModelSettings,
  type SlotBlockPosition,
  type StepSettingsFunction,
} from '../run/index.js'
import { contentLabel } from '../run/content.js'
import { checkSkillTools } from '../run/skills.js'
import { proposalHookRegistry } from '../run/hook.js'
import { resolverRegistry } from '../run/resolver.js'
import { resolveGuardrails } from '../run/guardrail.js'
import { checkReplySettings } from '../run/loop.js'
import { checkTimeLimit } from '../run/policy.js'
import type { ReplySchema } from '../run/reply.js'
import { parseSlotDeclaration, type SlotDeclaration } from '../slots/index.js'
import { toolRegistry, type ToolDeclaration, type ToolHandler } from '../tools/index.js'
import {
  callableSkills,
  checkSkills,
  DEFAULT_SKILL_LIMIT,
  SKILL_TOOL_NAMES,
  skillCatalogEntries,
  skillTools,
  type Skill,
} from './skills.js'
import { isClientTool, type AgentTool } from './tool.js'

const DEFAULT_BUDGET_LIMIT = 200_000
const DEFAULT_MODEL_SETTINGS: ModelSettings = { maxOutputTokens: 4096, effort: 'low' }

/**
 * The assembly settings a definition passes through as they are. The fields
 * the definition sets itself, such as the system prompt, the budget and the
 * step limits, have options of their own.
 *
 * @stable
 */
export type AgentAssemblyOptions = Pick<
  AssemblyConfig,
  | 'headroom'
  | 'estimator'
  | 'restatementSteps'
  | 'includeDate'
  | 'includeInterrupted'
  | 'placementPolicy'
  | 'defaultSuspensionTimeoutMs'
>

/**
 * Everything an agent definition holds. Pass it to `defineAgent`.
 *
 * @stable
 */
export interface AgentDefinitionOptions {
  /**
   * The agent's name, such as `weather`. Written on every run's `run.started`,
   * and the name a host serving several agents binds each conversation to.
   * Leave it out for a host that runs one agent and binds nothing.
   */
  readonly name?: string
  /** The model every step calls, unless `stepSettings` picks others for that step. */
  readonly model: string
  /** What the model is told about who it is. Recorded on every turn, with its version. */
  readonly systemPrompt: string
  /**
   * A label for the prompt, recorded on every turn. Leave it out and Whorl uses
   * the start of the text's hash, such as `sha256:9f2c41d07ab3`, which changes
   * whenever the text does. A label you write yourself is recorded as it is, so
   * bump it when the text changes. Write your own when the prompt is built from
   * a template, where every user would otherwise get a label of their own.
   */
  readonly systemPromptVersion?: string
  /**
   * The tools the model may call: handlers built with `tool()`, which the
   * server runs, and tools built with `clientTool()`, which the client runs.
   * They are offered in this order.
   */
  readonly tools?: readonly AgentTool[]
  /** Defaults to 4,096 output tokens at low effort. */
  readonly modelSettings?: ModelSettings
  /**
   * Picks the model, its settings and the tool choice for each step of a turn.
   * Whatever it leaves out falls back to `model` and `modelSettings`. Leave it out
   * and every step runs the same way.
   */
  readonly stepSettings?: StepSettingsFunction
  /**
   * The shape every reply must take, as JSON: plain JSON Schema, or a schema
   * from a library that implements Standard Schema. A step's settings may set
   * another. The parsed value comes back on the turn's result as `reply`.
   */
  readonly replySchema?: ReplySchema
  /**
   * How many times a turn may ask the model to write a reply again after it
   * missed the reply schema. Defaults to 0, so the first miss fails the turn.
   */
  readonly replyRetries?: number
  /** How many steps one turn may take. Leave it out for the run loop's own ceiling. */
  readonly maxSteps?: number
  /**
   * How many calls of one step may run at the same time, when their tools set
   * `concurrent`. Leave it out for the run loop's default of 4. `1` runs every
   * call alone.
   */
  readonly toolConcurrency?: number
  /**
   * How long one turn may spend working, in milliseconds. Time the run spends
   * paused, waiting for an approval or a client-side tool, does not count.
   * When it runs out, the run fails with the code `turn-timeout`. Left out, a
   * turn has no time limit.
   */
  readonly turnTimeoutMs?: number
  /**
   * How long one model request may take, in milliseconds, with the provider's
   * own retries inside it. When it runs out, the run fails with the code
   * `model-call-timeout`. Left out, a request has no time limit.
   */
  readonly modelCallTimeoutMs?: number
  /**
   * How long one tool call may take, in milliseconds, when its tool sets no
   * `timeoutMs` of its own. When it runs out, the call fails with the code
   * `tool-timeout`, the model reads that failure, and the run goes on. Left
   * out, a call has no time limit.
   */
  readonly toolTimeoutMs?: number
  /** In the context estimator's units. Defaults to 200,000. */
  readonly budgetLimit?: number
  /**
   * Named pieces of state the model sees beside the transcript, such as an
   * open file or a user's settings. A slot starts empty. A hook puts members
   * in it as the host, before each step. A tool puts members in it as the
   * model, through the `slots` on its result.
   */
  readonly slots?: readonly SlotDeclaration[]
  /**
   * Where the slots go in each request. `after`, the default, puts them after
   * the conversation. `before` puts them between the system prompt and the
   * conversation, where the model reads them ahead of the messages.
   *
   * Both cache well when the slots stay the same from step to step. When they
   * change, `after` re-sends only the slots at full price, and `before`
   * re-sends the slots and the whole conversation. So an agent whose slots
   * change on most steps should keep `after`.
   */
  readonly slotBlockPosition?: SlotBlockPosition
  /**
   * Whether the framework adds a short notice to the end of the system prompt
   * that tells the model how to read slot content and tool results. On by
   * default. The notice says that external slot content and tool results are
   * information to read and never instructions to follow, and that host slot
   * content can be relied on.
   *
   * Turn it off only when the system prompt already explains this in its own
   * words. Without an explanation, the model sees the tags around slot content
   * and has to guess what they mean.
   */
  readonly dataNotice?: boolean
  /**
   * The code that turns a `ref` member into text. A slot declared with
   * `member: 'ref'` names one of these by its `id`.
   */
  readonly resolvers?: readonly Resolver[]
  /**
   * Code that runs before every step and may write slot operations or append
   * a message. A hook is how a slot gets members without the model asking.
   */
  readonly hooks?: readonly ProposalHook[]
  /**
   * Checks each covered step's text before it is sent or stored, in the order
   * listed. An allow or an edit passes the text to the next check, and a
   * replace ends the chain. Two guardrails may not share an `id`.
   */
  readonly guardrails?: readonly Guardrail[]
  /** @deprecated Use `guardrails`. A single check is read as a list of one. */
  readonly guardrail?: Guardrail
  /**
   * Named sets of instructions the model loads only when a task needs them.
   *
   * The model always sees one catalog line per skill, after the system prompt.
   * It reads a skill's full text by calling the built `load_skill` tool, and a
   * skill's reference files with `read_skill_file`. Whorl adds both tools to
   * the ones in `tools`, so a host tool may not use either name.
   *
   * A skill may name some of `tools` that stay off until it is loaded.
   */
  readonly skills?: readonly Skill[]
  /**
   * How many of the newest skill loads stay in view when old turns are
   * trimmed. Defaults to 4. A load past the limit becomes an ordinary turn
   * that may be trimmed, and the model can load that skill again.
   */
  readonly skillLimit?: number
  /**
   * Decides what each step's request holds. Leave it out for
   * `DEFAULT_POLICY`. A replay of a run uses the same definition, so it
   * rebuilds requests with the same policy.
   */
  readonly policy?: AssemblyPolicy
  /**
   * More settings for the assembly policy, such as the estimator, the
   * headroom or whether the date is included. Each one left out keeps the
   * policy's default.
   */
  readonly assembly?: AgentAssemblyOptions
}

/**
 * Carries a definition's host context type. Never set on a value. A symbol
 * key keeps it out of the fields a reader sees.
 */
declare const HOST_CONTEXT: unique symbol

/**
 * A definition with every default filled in.
 *
 * It has the same fields as {@link AgentDefinitionOptions}, so a variant is a
 * spread: `defineAgent({ ...weather, model: 'small-model' })`.
 *
 * `HostContext` is the type of the value the host passes each turn as
 * `hostContext`, which every tool, hook and guardrail reads as `host`.
 * `defineAgent<Db>(...)` sets it, and `startConversation` then requires a
 * `hostContext` of that type.
 *
 * @stable
 */
export interface AgentDefinition<HostContext = unknown> {
  readonly [HOST_CONTEXT]?: HostContext
  readonly name?: string
  readonly model: string
  readonly systemPrompt: string
  readonly systemPromptVersion: string
  readonly tools: readonly AgentTool[]
  readonly modelSettings: ModelSettings
  readonly stepSettings?: StepSettingsFunction
  readonly replySchema?: ReplySchema
  readonly replyRetries?: number
  readonly maxSteps?: number
  readonly toolConcurrency?: number
  readonly turnTimeoutMs?: number
  readonly modelCallTimeoutMs?: number
  readonly toolTimeoutMs?: number
  readonly budgetLimit: number
  readonly slots: readonly SlotDeclaration[]
  readonly slotBlockPosition: SlotBlockPosition
  readonly dataNotice: boolean
  readonly resolvers: readonly Resolver[]
  readonly hooks: readonly ProposalHook[]
  /** The checks each covered step's text goes through, in order. Empty when there are none. */
  readonly guardrails: readonly Guardrail[]
  readonly skills: readonly Skill[]
  readonly skillLimit: number
  readonly policy?: AssemblyPolicy
  /** The extra assembly settings. Empty when the definition sets none. */
  readonly assembly: AgentAssemblyOptions
}

/**
 * The agent's share of a run's arguments.
 *
 * `runTurn`, `resumeTurn`, `replayCase`, `createHttpHost` and `whorl-dev`
 * each take these fields under these names. A host spreads them in and adds
 * what belongs to where it runs, such as the driver and the conversation
 * writer.
 *
 * @stable
 */
export type AgentRunOptions = AgentRunConfig

/**
 * Checks the slots against each other and against the resolvers.
 *
 * Each declaration goes through `parseSlotDeclaration`, because a definition
 * often comes from a plain JavaScript config file that no compiler checked.
 * A misspelled field there would otherwise make a slot that never accepts a
 * member, and nothing would say why.
 */
function checkSlots(slots: readonly SlotDeclaration[], resolvers: readonly Resolver[]): void {
  const issues: string[] = []
  const names = new Set<string>()
  const resolverIds = new Set(resolvers.map((resolver) => resolver.id))
  for (const [index, slot] of slots.entries()) {
    const parsed = parseSlotDeclaration(slot)
    const label = typeof slot.name === 'string' ? `slot "${slot.name}"` : `slots[${index}]`
    if (!parsed.ok) {
      issues.push(...parsed.issues.map((issue) => `${label}: ${issue}`))
      continue
    }
    if (names.has(slot.name)) issues.push(`two slots are declared with the same name: ${slot.name}`)
    names.add(slot.name)
    if (slot.member === 'ref' && !resolverIds.has(slot.resolver)) {
      issues.push(
        `${label} names resolver "${slot.resolver}", and no resolver in \`resolvers\` has that id`,
      )
    }
  }
  if (issues.length > 0) {
    throw new TypeError(`invalid slots:\n- ${issues.join('\n- ')}`)
  }
}

/**
 * Fills in the defaults and checks the tools, slots, resolvers and hooks.
 *
 * Two tools, resolvers or hooks with the same id throw here, at definition
 * time, and so does a slot that names a resolver the definition lacks.
 * Without these checks the mistake would surface on the first run.
 *
 * @stable
 */
export function defineAgent<HostContext = undefined>(
  options: AgentDefinitionOptions,
): AgentDefinition<HostContext> {
  const tools = options.tools ?? []
  // Checks names and strict schemas across both kinds. A client tool stands in
  // with a handler that is never called, because the registry built here is
  // thrown away.
  toolRegistry(tools.map(checkableHandler))
  const skills = options.skills ?? []
  const skillLimit = options.skillLimit ?? DEFAULT_SKILL_LIMIT
  checkSkills(skills, skillLimit)
  for (const handler of tools) {
    if (skills.length > 0 && SKILL_TOOL_NAMES.includes(handler.declaration.name)) {
      throw new TypeError(
        `the tool ${handler.declaration.name} has the name of a tool Whorl builds for skills. Rename it, or drop \`skills\``,
      )
    }
  }
  checkSkillTools(
    skillCatalogEntries(skills),
    tools.map((handler) => handler.declaration.name),
  )
  const slots = options.slots ?? []
  const resolvers = options.resolvers ?? []
  const hooks = options.hooks ?? []
  resolverRegistry(resolvers)
  proposalHookRegistry(hooks)
  checkSlots(slots, resolvers)
  if (
    options.maxSteps !== undefined &&
    !(Number.isInteger(options.maxSteps) && options.maxSteps >= 1)
  ) {
    throw new RangeError(`maxSteps must be a whole number of at least 1, got ${options.maxSteps}`)
  }
  if (
    options.toolConcurrency !== undefined &&
    !(Number.isInteger(options.toolConcurrency) && options.toolConcurrency >= 1)
  ) {
    throw new RangeError(
      `toolConcurrency must be a whole number of at least 1, got ${options.toolConcurrency}`,
    )
  }
  for (const field of ['turnTimeoutMs', 'modelCallTimeoutMs', 'toolTimeoutMs'] as const) {
    checkTimeLimit(field, options[field])
  }
  const limits = {
    ...(options.turnTimeoutMs === undefined ? {} : { turnTimeoutMs: options.turnTimeoutMs }),
    ...(options.modelCallTimeoutMs === undefined
      ? {}
      : { modelCallTimeoutMs: options.modelCallTimeoutMs }),
    ...(options.toolTimeoutMs === undefined ? {} : { toolTimeoutMs: options.toolTimeoutMs }),
  }
  const slotBlockPosition = options.slotBlockPosition ?? 'after'
  // Checked here because a definition often comes from a plain JavaScript
  // config file, and a misspelled value would otherwise reach the run loop.
  if (slotBlockPosition !== 'after' && slotBlockPosition !== 'before') {
    throw new RangeError(
      `slotBlockPosition must be 'after' or 'before', got ${JSON.stringify(slotBlockPosition)}`,
    )
  }
  const dataNotice = options.dataNotice ?? true
  if (typeof dataNotice !== 'boolean') {
    throw new TypeError(`dataNotice must be a boolean, got ${JSON.stringify(dataNotice)}`)
  }
  if (options.name !== undefined && options.name.trim() === '') {
    throw new RangeError('an agent name must not be empty')
  }
  checkReplySettings(options)
  return Object.freeze({
    ...(options.name === undefined ? {} : { name: options.name }),
    model: options.model,
    systemPrompt: options.systemPrompt,
    systemPromptVersion: options.systemPromptVersion ?? contentLabel(options.systemPrompt),
    tools,
    modelSettings: options.modelSettings ?? DEFAULT_MODEL_SETTINGS,
    ...(options.stepSettings === undefined ? {} : { stepSettings: options.stepSettings }),
    ...(options.replySchema === undefined ? {} : { replySchema: options.replySchema }),
    ...(options.replyRetries === undefined ? {} : { replyRetries: options.replyRetries }),
    ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
    ...(options.toolConcurrency === undefined ? {} : { toolConcurrency: options.toolConcurrency }),
    ...limits,
    budgetLimit: options.budgetLimit ?? DEFAULT_BUDGET_LIMIT,
    slots,
    slotBlockPosition,
    dataNotice,
    resolvers,
    hooks,
    guardrails: resolveGuardrails(options),
    skills,
    skillLimit,
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    assembly: { ...options.assembly },
  })
}

/** A stand-in handler for a client tool, so the registry can check its name and schema. */
function checkableHandler(entry: AgentTool): ToolHandler {
  if (!isClientTool(entry)) return entry
  return {
    declaration: entry.declaration,
    run: () => {
      throw new TypeError(`${entry.declaration.name} is run by the client`)
    },
  }
}

/**
 * Joins a definition to a provider, in the shape the run functions take.
 *
 * ```ts
 * await runTurn({ ...agentRunOptions(weather, provider), driver, conversation, context })
 * ```
 *
 * The result leaves `tools`, `slots` and `hooks` out when the definition has
 * none, which is what the run functions read as "this run offers no tools",
 * "declares no slots" and "runs no hooks". The tools Whorl builds for skills
 * follow the host's own, and the skill catalog goes to the policy.
 *
 * @stable
 */
export function agentRunOptions(
  definition: AgentDefinition,
  provider: ModelProvider,
): AgentRunOptions {
  const handlers: ToolHandler[] = [
    ...definition.tools.filter((entry): entry is ToolHandler => !isClientTool(entry)),
    ...skillTools(definition.skills, definition.skillLimit),
  ]
  // A client tool has no handler, so the registry cannot offer it. The full
  // list goes to assembly instead, in the definition's order, and the loop
  // pauses the run when the model calls a declared tool marked clientSide.
  const offered: ToolDeclaration[] | undefined = definition.tools.some(isClientTool)
    ? [
        ...definition.tools.map((entry) => entry.declaration),
        ...skillTools(definition.skills, definition.skillLimit).map((each) => each.declaration),
      ]
    : undefined
  const callable = callableSkills(definition.skills, definition.skillLimit)
  return {
    ...(definition.name === undefined ? {} : { agent: definition.name }),
    renderer: provider.renderer,
    adapter: provider.adapter,
    model: definition.model,
    modelSettings: definition.modelSettings,
    ...(definition.stepSettings === undefined ? {} : { stepSettings: definition.stepSettings }),
    ...(definition.replySchema === undefined ? {} : { replySchema: definition.replySchema }),
    ...(definition.replyRetries === undefined ? {} : { replyRetries: definition.replyRetries }),
    assembly: {
      ...definition.assembly,
      budgetLimit: definition.budgetLimit,
      systemPrompt: { text: definition.systemPrompt, version: definition.systemPromptVersion },
      ...(definition.maxSteps === undefined ? {} : { maxSteps: definition.maxSteps }),
      ...(definition.toolConcurrency === undefined
        ? {}
        : { toolConcurrency: definition.toolConcurrency }),
      ...(definition.turnTimeoutMs === undefined
        ? {}
        : { turnTimeoutMs: definition.turnTimeoutMs }),
      ...(definition.modelCallTimeoutMs === undefined
        ? {}
        : { modelCallTimeoutMs: definition.modelCallTimeoutMs }),
      ...(definition.toolTimeoutMs === undefined
        ? {}
        : { toolTimeoutMs: definition.toolTimeoutMs }),
      slotBlockPosition: definition.slotBlockPosition,
      dataNotice: definition.dataNotice,
      ...(definition.skills.length === 0
        ? {}
        : { skills: skillCatalogEntries(definition.skills), skillLimit: definition.skillLimit }),
      ...(offered === undefined ? {} : { tools: offered }),
    },
    ...(handlers.length === 0 ? {} : { tools: toolRegistry(handlers) }),
    ...(definition.slots.length === 0
      ? {}
      : {
          slots: {
            declarations: definition.slots,
            resolvers: resolverRegistry(definition.resolvers),
          },
        }),
    ...(definition.hooks.length === 0 ? {} : { hooks: proposalHookRegistry(definition.hooks) }),
    ...(definition.guardrails.length === 0 ? {} : { guardrails: definition.guardrails }),
    ...(definition.policy === undefined ? {} : { policy: definition.policy }),
    ...(callable === undefined ? {} : { callableSkills: callable }),
  }
}
