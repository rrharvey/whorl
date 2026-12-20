/**
 * Which events belong in the audit trail.
 *
 * The log already records everything, so this is a filter over a reader, not a
 * decision about what to emit. That is the property worth having: a filter can
 * be widened next quarter and re-run over the log, while an event that was
 * never written is gone. Every record carries the {@link AuditFilter.version}
 * that admitted it, so "why is this missing from audit" is always answerable.
 *
 * The default scope is tool calls, authorization decisions both ways, human
 * approvals, and configuration changes.
 *
 * The scope takes every tool call, not only the ones that change something. Whether a
 * call was effectful is recorded on `tool.call.started` and nowhere else, so
 * narrowing the other tool events to match would mean remembering, per call,
 * what its start said — state that has to survive a restart, and a restart that
 * lost it would leave a hole. The wider scope costs some rows about read-only
 * calls. The narrower one risks losing the record of a real effect, and nothing
 * would know the hole was there.
 *
 * Nothing writes an `approval.*` or `config.changed` event yet. They are in the
 * default scope anyway, because the day something does write one, audit should
 * already be keeping it rather than quietly missing it until somebody notices.
 * Approvals match on the `approval.` prefix instead of a guessed type name, for
 * the same reason.
 */

import { CONVERSATION_DELETION_MARKED } from '../conversation/index.js'
import type { DurableEvent } from '../events/index.js'
import {
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
} from '../run/index.js'

/**
 * The version of the filter this build ships. Bump it whenever the default
 * scope changes.
 *
 * Version 2 added `conversation.deletion.marked`. Records stamped 1 were
 * written by a build whose scope did not include it, which is exactly what the
 * number is for — "why is this missing from audit" stays answerable.
 *
 * @stable
 */
export const AUDIT_FILTER_VERSION = 2

/**
 * The type a configuration change will be written under, once something writes one.
 *
 * @internal
 */
export const CONFIG_CHANGED = 'config.changed'

/**
 * Every approval event starts with this. The rest of the name is not settled yet.
 *
 * @internal
 */
export const APPROVAL_PREFIX = 'approval.'

/**
 * Decides which events become audit records.
 *
 * @stable
 */
export interface AuditFilter {
  /**
   * Stamped on every record this filter admits.
   *
   * Required rather than defaulted, so a caller who widens the scope has to say
   * which version their records were written under. A widened filter still
   * stamping the shipped number makes the trail permanently unreadable — every
   * record would claim a scope it was not written with.
   */
  readonly version: number
  includes(event: DurableEvent): boolean
}

/**
 * The settings `createAuditFilter` builds an {@link AuditFilter} from.
 *
 * @internal
 */
export interface AuditFilterSpec {
  readonly version: number
  /** Exact event types in scope. */
  readonly types?: Iterable<string>
  /** Type prefixes in scope, for a family whose members are not all named yet. */
  readonly typePrefixes?: Iterable<string>
}

/**
 * Builds a filter from a list of types and prefixes.
 *
 * @internal
 */
export function createAuditFilter(spec: AuditFilterSpec): AuditFilter {
  const types = new Set(spec.types ?? [])
  const prefixes = [...(spec.typePrefixes ?? [])]
  return {
    version: spec.version,
    includes: (event) =>
      types.has(event.type) || prefixes.some((prefix) => event.type.startsWith(prefix)),
  }
}

/**
 * The default scope, in one place so a host can read it before deciding to widen it.
 *
 * @internal
 */
export const DEFAULT_AUDIT_TYPES: readonly string[] = [
  TOOL_CALL_REQUESTED,
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_DENIED,
  TOOL_CALL_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_FAILED,
  TOOL_CALL_EXPIRED,
  CONFIG_CHANGED,
  // Who deleted a conversation, when, and why. This record outlives the
  // conversation, and once the bytes are destroyed it is the only thing that
  // says the conversation existed at all.
  CONVERSATION_DELETION_MARKED,
]

/**
 * The audit filter a host gets when it names none.
 *
 * @internal
 */
export const DEFAULT_AUDIT_FILTER: AuditFilter = createAuditFilter({
  version: AUDIT_FILTER_VERSION,
  types: DEFAULT_AUDIT_TYPES,
  typePrefixes: [APPROVAL_PREFIX],
})
