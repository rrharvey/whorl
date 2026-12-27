/**
 * What a caller supplies to run anything live: the provider seam and the
 * secret hash key every conversation write needs.
 *
 * Nothing in this package imports `@rharvey/whorl-anthropic` or any other
 * provider package. A caller that wants live turns or replays passes its
 * own renderer and adapter, the same shape `createHttpHost` already takes
 * them in.
 */

import type { SecretHashKey } from '@rharvey/whorl/conversation'
import type { AgentRunConfig } from '@rharvey/whorl/run'

/**
 * The agent's run options, plus the key every conversation write needs.
 *
 * @stable
 */
export interface HostOptions extends AgentRunConfig {
  readonly secretHashKey: SecretHashKey
  /** The value every tool, hook and guardrail reads as `host` on each turn. Never logged. */
  readonly hostContext?: unknown
}

/**
 * One agent of several a dev tools server runs: its run options, and the value
 * its tools read as `host`.
 *
 * @stable
 */
export interface HostAgentOptions extends AgentRunConfig {
  /** The value every tool, hook and guardrail reads as `host` on each turn. Never logged. */
  readonly hostContext?: unknown
}

/**
 * Several agents over one database, with the key they share. The map is the
 * one `createHttpHost` takes as `agents`.
 *
 * @stable
 */
export interface AgentsHostOptions {
  /** The agents by name. The key names the agent. */
  readonly agents: Readonly<Record<string, HostAgentOptions>>
  /**
   * The agent for a conversation that has messages and names none. Defaults to
   * the first in `agents`.
   */
  readonly defaultAgent?: string
  readonly secretHashKey: SecretHashKey
}

/**
 * A host as a `--config` or `--host-module` file gives it. The key may be left
 * out: `whorl-dev` then reads it from `<database>.secret-key` beside the
 * database it opens, and generates that file on the first run.
 * `createAgent` and `agentServeConfig` in `@rharvey/whorl` build this
 * without a key.
 *
 * @stable
 */
export interface ConfigHostOptions extends AgentRunConfig {
  readonly secretHashKey?: SecretHashKey
  /** The value every tool, hook and guardrail reads as `host` on each turn. Never logged. */
  readonly hostContext?: unknown
}

/** The agent's share of a turn: every field of `host` but the secret key. */
export function agentRunConfig(
  host: HostOptions,
): AgentRunConfig & { readonly hostContext?: unknown } {
  const { secretHashKey: _, ...config } = host
  return config
}
