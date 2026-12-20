/**
 * Turning tool arguments into a string two runs can compare.
 *
 * Everything here is a pure function of its arguments. No clock, no network, no
 * randomness. An eval you cannot rerun tells you nothing, and the cheapest way
 * to keep replay reproducible is to keep the matcher boring.
 */

import { createHash } from 'node:crypto'
import type { ContentHash } from '../events/index.js'
import type { ToolEvalSpec } from './eval.js'

/**
 * Sorts object keys and drops `undefined` values, top to bottom.
 *
 * Array order survives, because argument order carries meaning the caller
 * chose. Object key order does not, because two JSON encoders disagree about it
 * for the same call.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalValue)
  }
  if (isRecord(value)) {
    // Collected in a map and turned into an object at the end. Assigning
    // `sorted[key]` would lose an argument literally named `__proto__`, since
    // that name sets an object's prototype instead of becoming a key — and two
    // calls differing only there would then look identical.
    const sorted = new Map<string, unknown>()
    for (const key of Object.keys(value).toSorted()) {
      const entry = value[key]
      if (entry !== undefined) {
        sorted.set(key, canonicalValue(entry))
      }
    }
    return Object.fromEntries(sorted)
  }
  return value
}

/**
 * The canonical JSON text for any value.
 *
 * @internal
 */
export function canonicalize(value: unknown): string {
  const canonical = canonicalValue(value)
  return canonical === undefined ? 'null' : JSON.stringify(canonical)
}

/**
 * The arguments as the `exact` tier sees them, with `incidentalFields` removed.
 *
 * Stripping is top-level only. A spec names its own argument list, and reaching
 * into nested objects would need a path syntax, and no tool needs one.
 *
 * @internal
 */
export function canonicalArguments(
  spec: ToolEvalSpec,
  args: Readonly<Record<string, unknown>>,
): string {
  const kept: Record<string, unknown> = {}
  for (const key of Object.keys(args)) {
    if (!spec.incidentalFields.includes(key)) {
      kept[key] = args[key]
    }
  }
  return canonicalize(kept)
}

/**
 * The exact-tier key.
 *
 * A plain hash, not a keyed one. This addresses a call so two runs can compare
 * them. It never stands in as proof of deleted content, which is the job
 * `ContentHash` documents keyed hashes for.
 *
 * @internal
 */
export function canonicalArgumentsHash(
  spec: ToolEvalSpec,
  args: Readonly<Record<string, unknown>>,
): ContentHash {
  const digest = createHash('sha256').update(canonicalArguments(spec, args)).digest('hex')
  return `sha256:${digest}`
}

/**
 * The identity-tier key: only the arguments the spec named as `identityFields`,
 * or `undefined` when the call supplied none of them.
 *
 * A call that supplied some of them gets a key, and two calls agreeing on the
 * ones they did supply are the same call — that is what the tier is for.
 *
 * A call that supplied none has nothing left to compare. Its key would be the
 * empty object, which equals every other empty object, so every call to that
 * tool would match the first recording of it whatever its arguments were. That
 * covers a spec whose field list is empty, one whose field names are misspelled
 * or nested, and a genuinely optional field neither call passed.
 *
 * @internal
 */
export function identityArguments(
  spec: ToolEvalSpec,
  args: Readonly<Record<string, unknown>>,
): string | undefined {
  // The call's own arguments only. A field named `toString` would otherwise
  // read a function off every object's prototype and count as supplied.
  const identity = new Map<string, unknown>()
  for (const field of spec.identityFields) {
    if (!Object.hasOwn(args, field)) continue
    const value = args[field]
    // Present and undefined is absent: the key would not show it either way.
    if (value !== undefined) identity.set(field, value)
  }
  return identity.size === 0 ? undefined : canonicalize(Object.fromEntries(identity))
}
