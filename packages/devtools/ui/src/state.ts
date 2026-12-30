import type { TenantListing } from '../../dist/index.js'
import { createSignal } from 'solid-js'
import type { SkillChoice, Capabilities } from './api.js'

/**
 * What the screen needs to know about a tenant. The server's listing fits,
 * and so does a plain object, since the id is only ever shown and sent back.
 */
export type TenantSummary = Pick<TenantListing, 'label' | 'lastActivity'> & {
  readonly tenantId: string
}

/**
 * The tenant the user picked in the sidebar. `undefined` until they choose.
 * A module-level signal, not component state, so a deep link that skipped
 * the picker still sees the choice after navigation.
 */
export const [selectedTenant, setSelectedTenant] = createSignal<string | undefined>(undefined)

/**
 * Counts the times the conversation on screen gained events. The conversation
 * screen bumps it and the sidebar reads it, so the sidebar's list picks up a
 * conversation that was just started, and a new message count or last-changed
 * time, without a page reload. A module-level signal because the two are
 * siblings with no parent state to pass it through.
 */
const [conversationChanges, setConversationChanges] = createSignal(0)
export { conversationChanges }

/** Says the conversation on screen gained events. */
export function noteConversationChanged(): void {
  setConversationChanges((count) => count + 1)
}

/**
 * Resolves the effective tenant from the picker choice and the tenant list.
 * A single-tenant database resolves itself. Among several, the one that was
 * active most recently opens first, since that is the one whoever just used
 * the application wants to look at, and the picker is there to switch. Only
 * a database where no tenant has any activity needs a pick. Nothing in the
 * URL says which tenant a conversation id belongs to, so a deep link into
 * another tenant still needs the picker. `undefined` while the list is still
 * loading or unresolved.
 */
export function resolveTenant(tenants: readonly TenantSummary[] | undefined): string | undefined {
  const chosen = selectedTenant()
  if (chosen !== undefined) return chosen
  if (tenants === undefined) return undefined
  if (tenants.length === 1) return tenants[0]?.tenantId
  return mostRecentlyActive(tenants)?.tenantId
}

/** The tenant with the newest activity, or `undefined` when none has any. */
export function mostRecentlyActive(tenants: readonly TenantSummary[]): TenantSummary | undefined {
  let newest: TenantSummary | undefined
  for (const tenant of tenants) {
    if (tenant.lastActivity === undefined) continue
    if (newest?.lastActivity === undefined || tenant.lastActivity > newest.lastActivity) {
      newest = tenant
    }
  }
  return newest
}

/** What the picker shows for a tenant: the host's label, or the id alone. */
export function tenantTitle(tenant: TenantSummary): string {
  return tenant.label === undefined ? tenant.tenantId : `${tenant.label} · ${tenant.tenantId}`
}

/** What the server says it runs. `undefined` until the app has asked. */
const [server, setServer] = createSignal<Capabilities | undefined>(undefined)
export { setServer }

/** The names of the agents the server runs, in the config's order. */
function agentNames(): readonly string[] {
  return (server()?.agents ?? []).flatMap((agent) => agent.name ?? [])
}

/**
 * The agents to choose between. Empty with one agent, where there is no choice
 * to make, so the screen shows nothing about agents.
 */
export function agentChoices(): readonly string[] {
  const names = agentNames()
  return names.length > 1 ? names : []
}

/** The key the last picked agent is kept under, so it holds across reloads. */
const PICKED_AGENT_KEY = 'whorl.devtools.agent'

function storedAgent(): string | undefined {
  try {
    return globalThis.localStorage.getItem(PICKED_AGENT_KEY) ?? undefined
  } catch {
    return undefined
  }
}

const [picked, setPicked] = createSignal<string | undefined>(storedAgent())

/** Remembers the agent new conversations go to. */
export function pickAgent(name: string): void {
  setPicked(name)
  try {
    globalThis.localStorage.setItem(PICKED_AGENT_KEY, name)
  } catch {
    // A browser that refuses storage remembers the pick for this visit only.
  }
}

/**
 * The agent a new conversation goes to: the last one picked, or the server's
 * default when that agent has left the config. `undefined` with one agent.
 */
export function pickedAgent(): string | undefined {
  const choices = agentChoices()
  if (choices.length === 0) return undefined
  const name = picked()
  return name !== undefined && choices.includes(name)
    ? name
    : (server()?.defaultAgent ?? choices[0])
}

/** The skills a person may call on this agent. No name means the server's default agent. */
function skillsOf(name: string | undefined): { readonly skills?: readonly SkillChoice[] } {
  const agents = server()?.agents ?? []
  const wanted = name ?? server()?.defaultAgent
  const agent =
    agents.find((each) => each.name === wanted) ?? (agents.length === 1 ? agents[0] : undefined)
  return agent?.skills === undefined ? {} : { skills: agent.skills }
}

/** Which agent a conversation has, as its screen shows it. */
export interface ConversationAgent {
  /** The name to show. Absent when there is only one agent and it is this one. */
  readonly shown?: string
  /** The name to send with the first message, which ties the conversation to it. */
  readonly first?: string
  /** The conversation's agent is not in the config, so nobody can answer here. */
  readonly missing: boolean
  /** The skills a person may call here. Absent when there are none. */
  readonly skills?: readonly SkillChoice[]
}

export function conversationAgent(tree: {
  readonly agent?: string
  readonly nodes: readonly unknown[]
}): ConversationAgent {
  if (tree.agent === undefined && tree.nodes.length === 0) {
    const name = pickedAgent()
    return {
      missing: false,
      ...(name === undefined ? {} : { shown: name, first: name }),
      ...skillsOf(name),
    }
  }
  const name = tree.agent
  if (name === undefined) return { missing: false, ...skillsOf(undefined) }
  const missing = server()?.write === true && !agentNames().includes(name)
  return {
    missing,
    ...(missing || agentChoices().length > 0 ? { shown: name } : {}),
    ...(missing ? {} : skillsOf(name)),
  }
}
