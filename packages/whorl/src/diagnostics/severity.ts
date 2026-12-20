/**
 * How bad is this, derived from the event type.
 *
 * The envelope carries no severity on purpose — the taxonomy calls it a
 * projection concern, on the grounds that putting one in a permanent event
 * re-couples the sinks the log exists to keep apart. Diagnostics is the reader
 * that most wants to read a severity field, so this is what it does instead.
 *
 * **The last segment of the type decides it**, rather than a list of known
 * types. A build that has never heard of `widget.call.failed` still reads it as
 * a failure, which is the must-ignore contract working in the reader's favour:
 * an event from a newer producer arrives with a sensible severity instead of
 * being filed as ordinary.
 */

/**
 * `error` is something broke, `warn` is something nobody answered, `info` is everything else.
 *
 * @stable
 */
export type Severity = 'error' | 'warn' | 'info'

/**
 * A denial and a cancellation are deliberately `info`.
 *
 * Both are somebody's decision being carried out — an approval policy refusing
 * a call, a user stopping a run. Filing them as problems would light up a
 * dashboard during ordinary operation, which trains people to ignore it.
 *
 * An expiry is `warn` rather than `error` because nothing failed: a suspension
 * ran out because nobody answered in time. Worth noticing, not worth paging.
 *
 * A retry is `warn` for the same reason. The framework recovered from a
 * service error on its own, and the event exists to explain the wait, not to
 * wake somebody.
 */
const BY_SUFFIX: Readonly<Record<string, Severity>> = {
  failed: 'error',
  expired: 'warn',
  retried: 'warn',
  denied: 'info',
  cancelled: 'info',
}

/**
 * The severity of one event type, such as `model.response.failed`.
 *
 * @stable
 */
export function severityOf(type: string): Severity {
  const suffix = type.slice(type.lastIndexOf('.') + 1)
  return BY_SUFFIX[suffix] ?? 'info'
}
