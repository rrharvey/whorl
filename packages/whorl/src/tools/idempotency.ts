/**
 * The idempotency key an effectful tool is handed, and the suspension timeout
 * it waits under.
 *
 * **The key is derived, never random.** That is the whole point of it. When a
 * tool call is retried — say, after the process resumes from a crash or a
 * suspension — the retry has to produce the exact same key as the original
 * attempt, so a tool that checks the key can tell it's a repeat rather than a
 * new call. A resumed process has no memory of a random key — it has the log,
 * and the log has `runId`, `stepIndex`, and `toolCallId`. Deriving from those
 * three means the retry mints the identical key without having to trust that
 * it read the intent record correctly.
 *
 * It is written into `tool.call.started` anyway. Derived and recorded are not
 * redundant here: the record is what lets a person, or a tool's own dedupe
 * table, answer "was this the same attempt" without re-running the derivation.
 */

import { createHash } from 'node:crypto'

/**
 * Everything the key is derived from, and nothing else.
 *
 * @stable
 */
export interface IdempotencyInput {
  readonly runId: string
  /** 0-based within the run. Two steps asking the same thing are two calls. */
  readonly stepIndex: number
  readonly toolCallId: string
}

/**
 * `whorl_<32 hex>` — short enough for providers that cap the header, and
 * prefixed so it is recognizable in someone else's logs.
 *
 * `toolCallId` alone would nearly do, but it is minted by the provider and no
 * provider promises it is unique across runs. The other two make the key ours.
 *
 * The three fields are hashed as a JSON array rather than joined with a
 * separator, so no pair of values can be arranged to produce the same bytes as
 * a different pair. A joiner would need a character none of them can contain,
 * and none of them promise that.
 *
 * @stable
 */
export function idempotencyKey(input: IdempotencyInput): string {
  const material = JSON.stringify([input.runId, input.stepIndex, input.toolCallId])
  const digest = createHash('sha256').update(material).digest('hex')
  return `whorl_${digest.slice(0, 32)}`
}

/**
 * The answer when neither the tool nor the host says how long a suspended call
 * may wait.
 *
 * One hour. Long enough that a person who stepped away from an approval prompt
 * comes back to a live run, short enough that a forgotten one does not hold a
 * run open for a week.
 *
 * @internal
 */
export const FRAMEWORK_SUSPENSION_TIMEOUT_MS = 60 * 60 * 1000

/**
 * Three layers, most specific first: the tool's own declaration, then the
 * host's run-wide default, then the framework's.
 *
 * There is always an answer. A timeout that could be absent is a suspension
 * that could hang forever, and "never expires" is not something a host should
 * be able to configure by leaving a field out.
 *
 * @stable
 */
export function suspensionTimeoutMs(
  declared: number | undefined,
  hostDefault: number | undefined,
): number {
  return declared ?? hostDefault ?? FRAMEWORK_SUSPENSION_TIMEOUT_MS
}
