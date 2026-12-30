/**
 * Which agents the dev tools serve, and which one a conversation or a run
 * belongs to.
 *
 * The first message of a conversation ties it to one agent, with the same
 * binding event `createHttpHost` writes, and no other agent ever answers in it.
 * A conversation written before the dev tools did that has no binding. It
 * belongs to the agent its latest run names, when that agent is served, and to
 * the default agent otherwise.
 */

import { conversationAgent, isAgentName } from '@rharvey/whorl/conversation/advanced'
import type { RunId } from '@rharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import { readStream, RUN_STARTED, type AgentRunConfig, type Renderer } from '@rharvey/whorl/run'
import { LOAD_SKILL_TOOL } from '@rharvey/whorl/run/advanced'
import type { VerifyOptions } from './context.js'
import type { AgentsHostOptions, HostOptions } from './host.js'

/**
 * The agents a dev tools server runs. One agent with no name is kept under
 * `undefined`, and that key never matches a conversation bound to an agent.
 */
export interface ServedAgents {
  readonly byName: ReadonlyMap<string | undefined, HostOptions>
  readonly defaultAgent: string | undefined
}

/** What the log says about whose conversation this is. */
export interface RecordedAgent {
  /** The agent the conversation is bound to. */
  readonly bound?: string
  /** The agent the latest run names. Looked up only when nothing is bound. */
  readonly lastRun?: string
}

/** Why a message or a resume was refused: the conversation belongs to another agent. */
export interface OtherAgent {
  readonly ok: false
  readonly reason: 'other-agent'
  readonly agent: string | undefined
  readonly error: string
}

/** What is wrong with an `agents` map, one line for each problem. Empty when it can be served. */
export function agentsIssues(
  agents: Readonly<Record<string, { readonly agent?: unknown }>>,
  defaultAgent: string | undefined,
): string[] {
  const names = Object.keys(agents)
  const issues: string[] = []
  if (names.length === 0) issues.push('agents must hold at least one agent')
  for (const name of names) {
    if (!isAgentName(name)) {
      issues.push(
        `agents holds the name "${name}", and a name must be letters, digits, ".", "_" or "-", at most 64 characters`,
      )
    }
    const own = agents[name]?.agent
    if (own !== undefined && own !== name) {
      issues.push(`agents.${name} is named ${JSON.stringify(own)}`)
    }
  }
  if (defaultAgent !== undefined && !names.includes(defaultAgent)) {
    issues.push(`defaultAgent "${defaultAgent}" is not one of agents`)
  }
  return issues
}

/** Reads a server's `host` option. Throws a `TypeError` for a map it cannot serve. */
export function servedAgents(host: HostOptions | AgentsHostOptions): ServedAgents {
  if (!('agents' in host)) {
    return { byName: new Map([[host.agent, host]]), defaultAgent: host.agent }
  }
  const issues = agentsIssues(host.agents, host.defaultAgent)
  if (issues.length > 0) throw new TypeError(issues.join('\n'))
  return {
    byName: new Map(
      Object.entries(host.agents).map(([name, agent]) => [
        name,
        { ...agent, agent: name, secretHashKey: host.secretHashKey },
      ]),
    ),
    defaultAgent: host.defaultAgent ?? Object.keys(host.agents)[0],
  }
}

/**
 * The name to bind a new conversation to. A single agent may carry a name the
 * log does not take, since nothing checked it before. Its conversations stay
 * unbound.
 */
export function bindingName(agent: AgentRunConfig): string | undefined {
  return agent.agent !== undefined && isAgentName(agent.agent) ? agent.agent : undefined
}

/** The agent a conversation with messages belongs to. Without served agents, what the log says. */
export function agentOf(
  served: ServedAgents | undefined,
  recorded: RecordedAgent,
): string | undefined {
  if (recorded.bound !== undefined) return recorded.bound
  if (served === undefined) return recorded.lastRun
  return recorded.lastRun !== undefined && served.byName.has(recorded.lastRun)
    ? recorded.lastRun
    : served.defaultAgent
}

/** Reads whose conversation this is. The runs are read only when nothing is bound. */
export async function recordedAgent(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<RecordedAgent> {
  const bound = await conversationAgent(driver, scope)
  if (bound !== undefined) return { bound }
  const lastRun = await latestRunAgent(driver, scope)
  return lastRun === undefined ? {} : { lastRun }
}

/** The agent named by the run that started last, among the runs that name one. */
export async function latestRunAgent(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<string | undefined> {
  const streams = await driver.listStreams(scope)
  const starts = await Promise.all(
    streams.flatMap((stream) =>
      stream.scope === 'run' ? [runStart(driver, scope, stream.runId)] : [],
    ),
  )
  let latest: { readonly ts: number; readonly agent?: string } | undefined
  for (const start of starts) {
    if (start?.agent === undefined) continue
    if (latest === undefined || start.ts >= latest.ts) latest = start
  }
  return latest?.agent
}

/** When a run started and the agent it names, off its `run.started`. */
async function runStart(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
): Promise<{ readonly ts: number; readonly agent?: string } | undefined> {
  // `run.started` is the first event of every run, so one record is enough.
  const [first] = await readStream(driver, { scope: 'run', ...scope, runId }, 1, 2)
  if (first?.type !== RUN_STARTED) return undefined
  const payload: unknown = first.payload
  const agent =
    typeof payload === 'object' && payload !== null && 'agent' in payload
      ? payload.agent
      : undefined
  return { ts: first.ts, ...(typeof agent === 'string' ? { agent } : {}) }
}

/**
 * The agent whose slots, tools and settings go with a recorded run. A run that
 * names no agent, such as a compaction, goes with its conversation's agent.
 * Undefined when several agents are served and none is this run's, because
 * another agent's slots and tools would rebuild a request that was never sent.
 *
 * A server with one agent always answers with it, so an agent renamed since the
 * run was recorded still rebuilds its old runs.
 */
export async function agentOfRun(
  driver: StorageDriver,
  served: ServedAgents,
  scope: ConversationScope,
  runId: RunId,
): Promise<HostOptions | undefined> {
  if (served.byName.size === 1) return [...served.byName.values()][0]
  return served.byName.get(await runAgentName(driver, served, scope, runId))
}

async function runAgentName(
  driver: StorageDriver,
  served: ServedAgents,
  scope: ConversationScope,
  runId: RunId,
): Promise<string | undefined> {
  const start = await runStart(driver, scope, runId)
  return start?.agent ?? agentOf(served, await recordedAgent(driver, scope))
}

/** The agent to replay a run or carry it on with, or the reason there is none. */
export async function agentToRun(
  driver: StorageDriver,
  served: ServedAgents,
  scope: ConversationScope,
  runId: RunId,
): Promise<{ readonly agent: HostOptions } | { readonly error: string }> {
  const agent = await agentOfRun(driver, served, scope, runId)
  if (agent !== undefined) return { agent }
  const name = await runAgentName(driver, served, scope, runId)
  return { error: `run ${runId} was made by the agent ${name}, which is not in the config` }
}

/** The refusal for a conversation this server has no agent for, or one the request misnamed. */
export function otherAgent(served: ServedAgents, agent: string | undefined): OtherAgent {
  return {
    ok: false,
    reason: 'other-agent',
    agent,
    error: served.byName.has(agent)
      ? `this conversation belongs to the agent ${agent}, and no other agent can answer in it`
      : `this conversation belongs to the agent ${agent}, which is not in the config, so it can only be read`,
  }
}

/** The renderers a server or a command was given, beside the agents it runs. */
export interface RebuildSources {
  readonly served: ServedAgents | undefined
  readonly renderer?: Renderer
  readonly renderers?: readonly Renderer[]
}

/**
 * The tools of an agent, for how many results of each are kept. An agent whose
 * every skill only a person can call offers no `load_skill`, and its limit on
 * loaded skills then stands in for that tool's.
 */
function keepingTools(agent: HostOptions): NonNullable<VerifyOptions['tools']> {
  const tools = agent.tools?.declarations ?? []
  const { skillLimit } = agent.assembly
  return skillLimit === undefined || tools.some((tool) => tool.name === LOAD_SKILL_TOOL)
    ? tools
    : [...tools, { name: LOAD_SKILL_TOOL, keepNewestResults: skillLimit }]
}

/**
 * What rebuilding a run's requests needs, or undefined with no renderer at all.
 *
 * A step with slots rebuilds only through its own agent's resolvers, so the
 * slots and tools are those of the agent that ran it. Each step is rendered by
 * whichever renderer wrote it, so every agent's renderer is on the list.
 */
export async function rebuildOptions(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  sources: RebuildSources,
): Promise<VerifyOptions | undefined> {
  const { served } = sources
  const agent = served === undefined ? undefined : await agentOfRun(driver, served, scope, runId)
  const renderers = [
    ...[...(served?.byName.values() ?? [])].map((each) => each.renderer),
    ...(sources.renderers ?? []),
  ]
  const renderer = sources.renderer ?? agent?.renderer ?? renderers[0]
  if (renderer === undefined) return undefined
  return {
    renderer,
    renderers,
    ...(agent?.slots === undefined ? {} : { slots: agent.slots }),
    ...(agent === undefined ? {} : { tools: keepingTools(agent) }),
  }
}
