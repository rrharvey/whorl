/**
 * What a caller supplies to run anything live: the provider seam and the
 * secret hash key every conversation write needs.
 *
 * Nothing in this package imports `@rrharvey/whorl-anthropic` — see
 * `docs/devtools.md`, "inject the renderer/adapter; never import
 * `packages/anthropic`." A caller that wants live turns or replays passes its
 * own renderer and adapter, the same shape `createHttpHost` already takes
 * them in.
 */

import type { SecretHashKey } from '@rrharvey/whorl-conversation'
import type { AgentRunConfig } from '@rrharvey/whorl-run'

/**
 * The agent's run options, plus the key every conversation write needs.
 * `createAgent` and `agentServeConfig` in `@rrharvey/whorl-agent` build this.
 */
export interface HostOptions extends AgentRunConfig {
  readonly secretHashKey: SecretHashKey
}

/** The agent's share of a turn: every field of `host` but the secret key. */
export function agentRunConfig(host: HostOptions): AgentRunConfig {
  const { secretHashKey: _, ...config } = host
  return config
}
