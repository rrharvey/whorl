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
 * of the model's to judge. A throw ends it too, and fails the step.
 *
 * A text a tool result ends the turn with is not checked. The host wrote that
 * text itself, so there is no model output to judge.
 *
 * The body of `check` is host code, the same as a tool's handler. Whorl does
 * not see a model call made inside it, so the log records none. A host that
 * keeps its own record of such a call joins it back to the log by `runId` and
 * `stepId`, which every event of the step carries.
 */

import type { MessageNode, ToolCall } from '@rrharvey/whorl-conversation'
import type { RunId, StepId } from '@rrharvey/whorl-events'
import type { ConversationScope } from '@rrharvey/whorl-log'
import type { StepContext } from './step-settings.js'

/** What a check is told about the text it judges. */
export interface GuardrailInput {
  readonly scope: ConversationScope
  readonly runId: RunId
  /**
   * The id every event of this step carries, `guardrail.evaluated` included.
   * A host keys its own records of the check, such as a model call it made,
   * by this and `runId`.
   */
  readonly stepId: StepId
  readonly stepIndex: number
  /** The model's text on this step, every inline part joined in order. */
  readonly text: string
  /** The calls the model asked for beside the text. Empty on a step that answers. */
  readonly toolCalls: readonly ToolCall[]
  /**
   * Root to head, oldest first: the path the step was assembled from. Every
   * tool result of the turn so far is on it as a `tool` node, so a check that
   * needs to know what a tool returned reads it here.
   */
  readonly path: readonly MessageNode[]
}

/**
 * What the check decided. `replace` and `edit` both send `text` in place of
 * the model's. The difference is who wrote it, which the log keeps: a replace
 * is a text the host wrote, and an edit is the model's own text with parts
 * taken out or changed. An empty `text` sends no text at all, which suits text
 * beside a tool call.
 */
export type GuardrailVerdict =
  | { readonly verdict: 'allow' }
  | {
      readonly verdict: 'replace' | 'edit'
      readonly text: string
      /** Short codes for why, such as `link` or `phone`. Recorded as written. */
      readonly reasons?: readonly string[]
    }

/**
 * A reply check: it reads a step's text before the client sees it, and lets it
 * through, replaces it, or edits it.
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
   * Judges one step's text. Asked only when the step has text, since a step
   * with none has nothing to judge. A throw writes `guardrail.evaluated` with
   * the verdict `error`, then fails the step with the code `guardrail-failed`.
   * Nothing the model wrote is stored or sent.
   */
  check(input: GuardrailInput): GuardrailVerdict | Promise<GuardrailVerdict>
}

/** The failure code for a check that threw. */
export const GUARDRAIL_FAILED = 'guardrail-failed'

/** Where a run's guardrails come from: a list, or the single check a host set before lists. */
export interface GuardrailSource {
  readonly guardrails?: readonly Guardrail[]
  /** @deprecated Use `guardrails`. A single check is read as a list of one. */
  readonly guardrail?: Guardrail
}

/**
 * The guardrails a run asks, in the order it asks them.
 *
 * Throws a `TypeError` when both `guardrails` and `guardrail` are set, because
 * nothing would say which goes first. Throws one too when two guardrails share
 * an `id`, because every `guardrail.evaluated` names its check by `id`, and two
 * checks with one name could not be told apart in the log.
 */
export function resolveGuardrails(source: GuardrailSource): readonly Guardrail[] {
  if (source.guardrails !== undefined && source.guardrail !== undefined) {
    throw new TypeError('set guardrails or guardrail, not both')
  }
  const list = source.guardrails ?? (source.guardrail === undefined ? [] : [source.guardrail])
  const seen = new Set<string>()
  for (const guardrail of list) {
    if (seen.has(guardrail.id)) {
      throw new TypeError(`two guardrails are declared with the id ${guardrail.id}`)
    }
    seen.add(guardrail.id)
  }
  return list
}
