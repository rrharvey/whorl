/**
 * Per-step settings: which model a step calls, with which model settings, and
 * what the model may do with the tools.
 *
 * A turn names one `model` and one `modelSettings` for the whole run. A host that
 * wants a fixed-shape turn passes a function as well, and the loop asks it once
 * per step. Step 0 can then force one named tool on a cheap model, and step 1
 * can answer with no tools on a different one. Anything the function leaves out
 * falls back to the turn's own values, so a host that passes no function sends
 * exactly what it sent before this existed.
 *
 * The loop records what the function chose on that step's `context.assembled`.
 * The model and its settings were already on the record, and the tool choice
 * and the system prompt joined them. So a rebuild reads every per-step value off the record and never
 * calls the function again.
 */

import type { MessageNode } from '../conversation/index.js'
import { AssemblyError, labeledPrompt, type SystemPrompt } from './policy.js'
import type { OfferedTool, ModelSettings, ToolChoice } from './render.js'
import { resolveReplySchema, type ReplySchema, type ResolvedReplySchema } from './reply.js'

/**
 * What the function is told about the step it is choosing for.
 *
 * Everything here comes from the log, so `resumeTurn` hands the function the
 * same values after a suspension that the live loop would have. A function
 * that reads anything else, a clock or a counter of its own, gives a resumed
 * run different choices with nothing on the record to say why.
 *
 * @stable
 */
export interface StepContext {
  /** Which step of the run this is, counting from 0. */
  readonly stepIndex: number
  /**
   * The name of every tool call this run has asked for so far, in order,
   * whatever became of it. One entry per `tool.call.requested` on the run's
   * stream, which is where `resumeTurn` rebuilds the list from. Empty on
   * step 0.
   */
  readonly toolCalls: readonly string[]
  /** Root to head, oldest first. The same path the step's assembly reads. */
  readonly path: readonly MessageNode[]
  /**
   * The names of the tools this step offers unless the function narrows
   * them, in the run's order. Every declared tool, less the ones a skill
   * holds back because it is not loaded. The same list `tools` may narrow.
   */
  readonly offeredTools: readonly string[]
}

/**
 * What a step may set. A field left out keeps the turn's own value.
 *
 * @stable
 */
export interface StepSettings {
  readonly model?: string
  /** Replaces the turn's `modelSettings` whole. Half a settings block is not one. */
  readonly modelSettings?: ModelSettings
  readonly toolChoice?: ToolChoice
  /**
   * The system prompt this step is assembled with, in place of the
   * assembly's. A turn whose steps do different jobs, such as one that picks a
   * tool and one that writes the answer, gives each its own instructions.
   *
   * The loop hands it to the assembly policy as the config's `systemPrompt`,
   * so the default policy and a custom one both use it with no change. The
   * step's `context.assembled` records the prompt it was assembled with and
   * its version, so a rebuild reads each step's prompt off its own record.
   *
   * Each prompt starts its own cached prefix at a provider that caches by
   * prefix, because the system prompt comes first in the request. Two steps
   * with two prompts share no cache with each other.
   */
  readonly systemPrompt?: SystemPrompt
  /**
   * The step must ask for a tool. Some models refuse a forced tool choice, so
   * a host that needs a call on one of them sends `auto` and sets this.
   *
   * When the model answers with no call, that answer does not end the run.
   * The loop keeps it off the conversation, records its text on the step's
   * `model.response.completed` as `missedToolCall`, and runs the next step.
   * The function then sees the same `toolCalls` it saw before, one step later,
   * and picks what that step does: a forced call on another model, say.
   * `maxSteps` still caps the run, so a model that never calls fails it with
   * `max-steps`.
   */
  readonly requireToolCall?: boolean
  /**
   * The names of the tools this step offers, from the run's own. Left out,
   * the step offers every tool the run declares, less the ones a skill holds
   * back because it is not loaded.
   *
   * A turn whose steps do different jobs offers each step the tools for its
   * job. A step that answers about one note, say, offers the tool that edits
   * a note and not the one that searches. The model sees only the offered
   * tools, the step's record states only those, and a call to a declared tool
   * the step didn't offer is denied with `tool-not-offered`.
   *
   * Every name must be one the run declares, or the step fails with
   * `tool-not-declared`. An empty list offers no tools, as `none` does, but
   * leaves them out of the request entirely.
   *
   * The list narrows the step's offer and never widens it. A tool a skill
   * holds back stays off even when the list names it, so one list can serve
   * steps before and after the skill loads.
   */
  readonly tools?: readonly string[]
  /**
   * The shape this step's reply must take, in place of the turn's. A turn
   * whose last step classifies or extracts sets it on that step alone, and
   * its other steps answer in free text.
   *
   * It shapes only the model's text. Tool calls on the same step are
   * unaffected, so a step may still call a tool and answer in JSON once the
   * results are back.
   */
  readonly replySchema?: ReplySchema
}

/**
 * Called once per step, after the step's pre-assembly hooks and before its
 * assembly.
 *
 * Synchronous and pure in the sense {@link StepContext} describes. Throwing an
 * `AssemblyError` fails the step with that error's code. Any other throw is a
 * bug in the host and propagates.
 *
 * @stable
 */
export type StepSettingsFunction = (step: StepContext) => StepSettings

/** The values one step runs with, after the fallbacks. */
export interface ResolvedStepSettings<T extends { readonly name: string } = OfferedTool> {
  readonly model: string
  readonly modelSettings: ModelSettings
  readonly toolChoice: ToolChoice | undefined
  readonly requireToolCall: boolean
  /** Undefined when the step keeps the assembly's own prompt. */
  readonly systemPrompt: Required<SystemPrompt> | undefined
  /** The tools this step offers, in the run's order: all of them unless the step named some. */
  readonly tools: readonly T[]
  /** Whether the step offers fewer tools than the run declares, so a call to any other is denied. */
  readonly named: boolean
  /** The shape the step's reply must take. Undefined when the reply is free text. */
  readonly replySchema: ResolvedReplySchema | undefined
}

/**
 * Fills in the turn's own values, narrows the run's tools to the ones the step
 * names, and checks the tool choice against what is left.
 *
 * `held` names the declared tools a skill holds back on this step. They are
 * left out whatever the step names, and the step counts as having named its
 * tools, so a call to one of them is denied.
 *
 * The check is here and not left to the provider. A request that names a tool
 * the run does not offer fails at the provider with an error that says nothing
 * about which step chose it. Failing here puts `step.failed` on the record,
 * with the step's index and the name it asked for.
 */
export function resolveStepSettings<T extends { readonly name: string } = OfferedTool>(
  turn: {
    readonly model: string
    readonly modelSettings: ModelSettings
    readonly replySchema?: ReplySchema
  },
  chosen: StepSettings,
  declared: readonly T[],
  held: ReadonlySet<string> = new Set(),
): ResolvedStepSettings<T> {
  const { toolChoice } = chosen
  const unknown = chosen.tools?.find((name) => !declared.some((tool) => tool.name === name))
  if (unknown !== undefined) {
    throw new AssemblyError(
      'tool-not-declared',
      `the step offers ${unknown}, and the run declares no tool by that name`,
    )
  }
  const named = chosen.tools === undefined ? undefined : new Set(chosen.tools)
  const tools = declared.filter(
    (tool) => !held.has(tool.name) && (named === undefined || named.has(tool.name)),
  )
  if (toolChoice?.kind === 'tool' && !tools.some((tool) => tool.name === toolChoice.name)) {
    throw new AssemblyError(
      'tool-choice-not-offered',
      held.has(toolChoice.name)
        ? `the step asked the model to call ${toolChoice.name}, which stays off until its skill is loaded`
        : `the step asked the model to call ${toolChoice.name}, and the run offers no tool by that name`,
    )
  }
  if (toolChoice?.kind === 'any' && tools.length === 0) {
    throw new AssemblyError(
      'tool-choice-not-offered',
      'the step asked the model to call a tool, and the run offers none',
    )
  }
  const requireToolCall = chosen.requireToolCall === true
  if (requireToolCall && (tools.length === 0 || toolChoice?.kind === 'none')) {
    throw new AssemblyError(
      'tool-choice-not-offered',
      tools.length === 0
        ? 'the step requires a tool call, and the run offers no tools'
        : 'the step requires a tool call, and its tool choice is none',
    )
  }
  const replySchema = chosen.replySchema ?? turn.replySchema
  let resolvedReply: ResolvedReplySchema | undefined
  try {
    resolvedReply = replySchema === undefined ? undefined : resolveReplySchema(replySchema)
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    throw new AssemblyError('reply-schema-invalid', error.message)
  }
  return {
    model: chosen.model ?? turn.model,
    modelSettings: chosen.modelSettings ?? turn.modelSettings,
    toolChoice,
    requireToolCall,
    systemPrompt: labeledPrompt(chosen.systemPrompt),
    tools,
    named: named !== undefined || tools.length < declared.length,
    replySchema: resolvedReply,
  }
}
