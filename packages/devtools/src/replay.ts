/**
 * Trying things: mode 1 replay, and the divergence comparison afterwards.
 *
 * Both are thin — `replayRun` and `taintOf` from `@rharvey/whorl/eval` already
 * are the whole mechanism, including the safety property that makes handing
 * this to a coding agent sane: an effectful tool never runs live under a
 * replay, control flow rather than a setting to get wrong. What this module
 * adds is `editPrompt`, a shortcut for "edit a prompt and rerun" — a variant is
 * a delta over a baseline, and the
 * prompt is the delta most worth a shortcut.
 */

import type { ConversationScope, LogNotifier, StorageDriver } from '@rharvey/whorl/log'
import {
  replayRun,
  taintOf,
  type ReplayRequest,
  type ReplayResult,
  type RunAddress,
  type RunTaint,
} from '@rharvey/whorl/eval'
import type { CommandContext } from '@rharvey/whorl/conversation'
import { bindingName } from './agents.js'
import type { HostOptions } from './host.js'

export type { ReplayResult, RunAddress, RunTaint }

/**
 * Everything `replayRun` needs, minus what a caller already fixed in `HostOptions`.
 *
 * @internal
 */
export type ReplayInput = Omit<
  ReplayRequest,
  | 'driver'
  | 'renderer'
  | 'adapter'
  | 'model'
  | 'modelSettings'
  | 'stepSettings'
  | 'assembly'
  | 'tools'
  | 'secretHashKey'
  | 'agent'
>

/**
 * Replays a recorded run with the host's agent and records the result as a new eval run.
 *
 * @internal
 */
export async function runReplay(
  driver: StorageDriver,
  host: HostOptions,
  input: ReplayInput,
): Promise<ReplayResult> {
  const agent = bindingName(host)
  return replayRun({
    driver,
    renderer: host.renderer,
    adapter: host.adapter,
    model: host.model,
    modelSettings: host.modelSettings,
    ...(host.stepSettings === undefined ? {} : { stepSettings: host.stepSettings }),
    assembly: host.assembly,
    secretHashKey: host.secretHashKey,
    // Binds the replay's conversation, so it lists under the agent that ran and
    // a message sent there later gets the same one.
    ...(agent === undefined ? {} : { agent }),
    ...(host.tools === undefined ? {} : { tools: host.tools }),
    ...(host.guardrails === undefined ? {} : { guardrails: host.guardrails }),
    ...(host.guardrail === undefined ? {} : { guardrail: host.guardrail }),
    ...(host.policy === undefined ? {} : { policy: host.policy }),
    ...input,
  })
}

/**
 * The one-delta shortcut: replay a recorded run with the system prompt's text
 * swapped for `prompt`, everything else held as the host's own configuration.
 *
 * The recorded version never carries over, because the edited text is a
 * different prompt. With no version given, the label comes from the new text.
 *
 * @internal
 */
export async function editPrompt(
  driver: StorageDriver,
  host: HostOptions,
  source: RunAddress,
  into: ConversationScope,
  context: Omit<CommandContext, 'causedBy'>,
  prompt: { readonly text: string; readonly version?: string },
  notifier?: LogNotifier,
): Promise<ReplayResult> {
  return runReplay(
    driver,
    { ...host, assembly: { ...host.assembly, systemPrompt: prompt } },
    {
      source,
      into,
      context,
      ...(notifier === undefined ? {} : { notifier }),
    },
  )
}

/**
 * Where a replay stopped being comparable to the recording it came from.
 *
 * @internal
 */
export async function compareRuns(
  driver: StorageDriver,
  replay: RunAddress,
  source: RunAddress,
): Promise<RunTaint> {
  return taintOf(driver, replay, source)
}
