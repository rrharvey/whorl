/**
 * What a caller supplies to run anything live: the provider seam and the
 * secret hash key every conversation write needs.
 *
 * Nothing in this package imports `@rharvey/whorl-anthropic` — see
 * `docs/devtools.md`, "inject the renderer/adapter; never import
 * `packages/anthropic`." A caller that wants live turns or replays passes its
 * own renderer and adapter, the same shape `createHttpHost` already takes
 * them in.
 */

import type { SecretHashKey } from '@rharvey/whorl-conversation'
import type {
  AssemblyConfig,
  ModelAdapter,
  Renderer,
  SamplingParams,
  StepSettingsFunction,
} from '@rharvey/whorl-run'
import type { ToolRegistry } from '@rharvey/whorl-tools'

export interface HostOptions {
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  readonly model: string
  readonly sampling: SamplingParams
  /** Per-step model, sampling and tool choice, handed to every turn, resume and replay. */
  readonly stepSettings?: StepSettingsFunction
  readonly assembly: AssemblyConfig
  readonly tools?: ToolRegistry
  readonly secretHashKey: SecretHashKey
}
