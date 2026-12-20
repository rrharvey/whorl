/**
 * What a caller supplies to run anything live: the provider seam and the
 * secret hash key every conversation write needs.
 *
 * Nothing in this package imports `@rrharvey/whorl-anthropic` or any other
 * provider package. A caller that wants live turns or replays passes its
 * own renderer and adapter, the same shape `createHttpHost` already takes
 * them in.
 */

import type { SecretHashKey } from '@rrharvey/whorl/conversation'
import type { AgentRunConfig } from '@rrharvey/whorl/run'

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
 * A host as a `--config` or `--host-module` file gives it. The key may be left
 * out: `whorl-dev` then reads it from `<database>.secret-key` beside the
 * database it opens, and generates that file on the first run.
 * `createAgent` and `agentServeConfig` in `@rrharvey/whorl` build this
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
