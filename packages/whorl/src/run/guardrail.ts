/**
 * A guardrail: host code that checks a step's final text before the client
 * sees it or the conversation stores it.
 *
 * The loop forwards a step's text to the client as it streams and stores what
 * the model returned. A host that must check a reply first needs a place
 * between the two. A guardrail is that place. On a step it covers, the loop
 * holds back the text deltas, hands the whole text to `check`, and stores and
 * sends what the verdict says: the text as written, a text the host wrote in
 * its place, or the text with parts taken out. Each check writes
 * `guardrail.evaluated`, an allow as much as a refusal.
 *
 * A run may have several guardrails. The loop asks them in the order the host
 * listed them, and each one judges the text the one before it let through. An
 * allow passes the text on unchanged, and an edit passes on the edited text. A
 * replace ends the chain, because the host wrote that text and nothing is left
 * of the model's to judge. A throw ends it too, and fails the step. A retry
 * ends it and asks the model to write the step again, with a note from the
 * host.
 *
 * A text a tool result ends the turn with is checked only by the guardrails
 * that set `checksEndTurn`. The tool's own code wrote that text, so most
 * checks have nothing to judge there. A check that guards against what a
 * tool's sources say, such as a link a web page supplied, opts in.
 *
 * The body of `check` is host code, the same as a tool's handler. Whorl does
 * not see a model call made inside it, so the log records none. A host that
 * keeps its own record of such a call joins it back to the log by `runId` and
 * `stepId`, which every event of the step carries.
 */

import type { MessageNode, ToolCall } from '../conversation/index.js'
import type { JsonValue, RunId, StepId, ToolCallId } from '../events/index.js'
import type { ConversationScope } from '../log/index.js'
import { REPLY_NOTE_ID } from './reply.js'
import type { StepContext } from './step-settings.js'

/**
 * What a check is told about the text it judges.
 *
 * @stable
 */
export interface GuardrailInput<HostContext = unknown> {
  readonly scope: ConversationScope
  readonly runId: RunId
  /**
   * The value the host passed for this turn as `hostContext`. `undefined`
   * when the host passed none. Whorl never writes it to the log.
   */
  readonly host: HostContext
  /**
   * The id every event of this step carries, `guardrail.evaluated` included.
   * A host keys its own records of the check, such as a model call it made,
   * by this and `runId`.
   */
  readonly stepId: StepId
  readonly stepIndex: number
  /**
   * The text to judge. On a reply, the model's text on this step, every inline
   * part joined in order. On an ending, the text a tool result offered to end
   * the turn with.
   */
  readonly text: string
  /**
   * What the text is. `reply` is the model's own text on a step. `ending` is
   * the text a tool's result offered to end the turn with, which only a
   * guardrail with `checksEndTurn` is asked about. The loop always sets it. It
   * is optional so that code that builds an input by hand still compiles.
   * Read a missing value as `reply`.
   */
  readonly subject?: 'reply' | 'ending'
  /** On an ending: the tool call whose result offered the text. */
  readonly fromToolCall?: ToolCallId
  /** The calls the model asked for beside the text. Empty on a step that answers, and on an ending. */
  readonly toolCalls: readonly ToolCall[]
  /**
   * How many times this guardrail has already asked the model to try again in
   * this run. A check can ask for a retry only while this is below its
   * `maxRetries`, so a check that wants to know whether its retry will be
   * honored reads it here. The loop always sets it. It is optional so that
   * code that builds an input by hand, such as a test of a check, still
   * compiles. Read a missing value as 0.
   */
  readonly retriesUsed?: number
  /**
   * Root to head, oldest first: the path the step was assembled from. Every
   * tool result of the turn so far is on it as a `tool` node, so a check that
   * needs to know what a tool returned reads it here.
   */
  readonly path: readonly MessageNode[]
  /**
   * Tells the clients on this conversation what the check is doing, such as
   * `progress({ label: 'Checking the links' })`. Works as `progress` on a tool's
   * context does, and does nothing once the check has ended.
   */
  readonly progress: (data: JsonValue) => void
}

/**
 * What the check decided. `replace` and `edit` both send `text` in place of
 * the model's. The difference is who wrote it, which the log keeps: a replace
 * is a text the host wrote, and an edit is the model's own text with parts
 * taken out or changed. An empty `text` sends no text at all, which suits text
 * beside a tool call. `retry` sends nothing and asks the model to write the
 * step again, as {@link GuardrailRetry} describes.
 *
 * @stable
 */
export type GuardrailVerdict =
  | { readonly verdict: 'allow' }
  | {
      readonly verdict: 'replace' | 'edit'
      readonly text: string
      /** Short codes for why, such as `link` or `phone`. Recorded as written. */
      readonly reasons?: readonly string[]
    }
  | GuardrailRetry

/**
 * What the check does when it cannot retry: the verdict it would have given.
 * An `allow` passes on the text the check was handed. A `replace` or an `edit`
 * sends `text`, the same way the verdicts of those names do.
 *
 * @stable
 */
export type GuardrailFallback =
  | { readonly verdict: 'allow' }
  | { readonly verdict: 'replace' | 'edit'; readonly text: string }

/**
 * Asks the model to write the step again, with a note from the host.
 *
 * The loop keeps the model's text off the conversation and away from the
 * client, and runs one more step from the same path. That step's request
 * carries `note` at its end, after a sentence that says a check in the
 * application held back the model's reply, inside a `<context>` tag.
 * The model never sees the text it is replacing, so the note has to make sense
 * on its own. The note carries the host's trust, so it should hold only text
 * the host wrote. Never copy the model's text or a person's words into it.
 *
 * The note stays in every later request of the run, and this guardrail checks
 * every later step of the run, whatever its `covers` says. A model that calls a
 * tool before it answers again still sees the note when it answers.
 *
 * The loop applies `fallback` in place of a retry in three cases: the step
 * asked for tool calls, the guardrail has used its `maxRetries` in this run, or
 * the run has no step left under `maxSteps`. A fallback is this check's verdict
 * for the step, so the checks after it still run.
 *
 * @stable
 */
export interface GuardrailRetry {
  readonly verdict: 'retry'
  /** What the model is told before it writes the step again. */
  readonly note: string
  /** Short codes for why, such as `tone`. Recorded as written. */
  readonly reasons?: readonly string[]
  /** The verdict to use when the loop cannot retry. */
  readonly fallback: GuardrailFallback
}

/**
 * A reply check: it reads a step's text before the client sees it, and lets it
 * through, replaces it, or edits it.
 *
 * @stable
 */
export interface Guardrail {
  /** Recorded on every `guardrail.evaluated`, so a log says which check ran. */
  readonly id: string
  /** Bump it when the check's rules change, the way a prompt's version is bumped. */
  readonly version: string
  /**
   * Which steps the check covers. A covered step's text reaches the client
   * whole, once checked, never word by word. So a host that needs streaming on
   * some steps covers only the others. Left out, every step is covered.
   *
   * Asked with the same context `stepSettings` gets, so a resumed run covers
   * the same steps the live run would have.
   */
  readonly covers?: (step: StepContext) => boolean
  /**
   * How many times this check may ask the model to try again in one run.
   * Defaults to 1. With 0, every retry this check asks for applies its
   * fallback. Each retry is a full model call, so keep this small.
   */
  readonly maxRetries?: number
  /**
   * Also check the text a tool's result offers to end the turn with. Off by
   * default, because the tool's own code wrote that text.
   *
   * When any guardrail sets this, the text stays off the client until the
   * checks pass: `tool.call.completed` carries it tagged `internal`, and the
   * client reads the answer on the assistant message alone. The verdicts work
   * as they do on a reply, with two differences. A replace or an edit that
   * leaves no text drops the ending, and the model writes the answer on a
   * step of its own. A retry drops the ending too, and that step's request
   * carries the note. `covers` is not asked, because an ending is not a step
   * the model takes.
   */
  readonly checksEndTurn?: boolean
  /**
   * Judges one step's text. Asked only when the step has text, since a step
   * with none has nothing to judge. A throw writes `guardrail.evaluated` with
   * the verdict `error`, then fails the step with the code `guardrail-failed`.
   * Nothing the model wrote is stored or sent.
   */
  check(input: GuardrailInput): GuardrailVerdict | Promise<GuardrailVerdict>
}

/**
 * The failure code for a check that threw.
 *
 * @internal
 */
export const GUARDRAIL_FAILED = 'guardrail-failed'

/**
 * Where a run's guardrails come from: a list, or the single check a host set before lists.
 *
 * @internal
 */
export interface GuardrailSource {
  readonly guardrails?: readonly Guardrail[]
  /** @deprecated Use `guardrails`. A single check is read as a list of one. */
  readonly guardrail?: Guardrail
}

/**
 * How many retries a guardrail may ask for in one run when it does not say.
 *
 * @internal
 */
export const DEFAULT_MAX_RETRIES = 1

/**
 * The guardrails a run asks, in the order it asks them.
 *
 * Throws a `TypeError` when both `guardrails` and `guardrail` are set, because
 * nothing would say which goes first. Throws one too when two guardrails share
 * an `id`, because every `guardrail.evaluated` names its check by `id`, and two
 * checks with one name could not be told apart in the log. Throws as well on a
 * `maxRetries` that is not a whole number of zero or more.
 *
 * @internal
 */
export function resolveGuardrails(source: GuardrailSource): readonly Guardrail[] {
  if (source.guardrails !== undefined && source.guardrail !== undefined) {
    throw new TypeError('set guardrails or guardrail, not both')
  }
  const list = source.guardrails ?? (source.guardrail === undefined ? [] : [source.guardrail])
  const seen = new Set<string>()
  for (const guardrail of list) {
    if (guardrail.id === REPLY_NOTE_ID) {
      throw new TypeError(
        `a guardrail may not use the id ${REPLY_NOTE_ID}, which the reply schema's retry note carries`,
      )
    }
    if (seen.has(guardrail.id)) {
      throw new TypeError(`two guardrails are declared with the id ${guardrail.id}`)
    }
    const max = guardrail.maxRetries
    if (max !== undefined && (!Number.isInteger(max) || max < 0)) {
      throw new TypeError(
        `guardrail ${guardrail.id} has maxRetries ${String(max)}, and it must be a whole number of 0 or more`,
      )
    }
    seen.add(guardrail.id)
  }
  return list
}
