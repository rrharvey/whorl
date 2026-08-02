/**
 * Turning tool arguments into a string two runs can compare.
 *
 * Everything here is a pure function of its arguments. No clock, no network, no
 * randomness. An eval you cannot rerun tells you nothing, and the cheapest way
 * to keep replay reproducible is to keep the matcher boring.
 */

import { createHash } from 'node:crypto'
import type { ContentHash } from '@rharvey/whorl-events'
import type { ToolDeclaration } from './declaration.js'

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
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value).toSorted()) {
      const entry = value[key]
      if (entry !== undefined) {
        sorted[key] = canonicalValue(entry)
      }
    }
    return sorted
  }
  return value
}

/** The canonical JSON text for any value. */
export function canonicalize(value: unknown): string {
  const canonical = canonicalValue(value)
  return canonical === undefined ? 'null' : JSON.stringify(canonical)
}

/**
 * The arguments as the `exact` tier sees them, with `incidentalFields` removed.
 *
 * Stripping is top-level only. A declaration names its own argument list, and
 * reaching into nested objects would need a path syntax that no design document
 * has asked for.
 */
export function canonicalArguments(
  declaration: ToolDeclaration,
  args: Readonly<Record<string, unknown>>,
): string {
  const kept: Record<string, unknown> = {}
  for (const key of Object.keys(args)) {
    if (!declaration.incidentalFields.includes(key)) {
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
 */
export function canonicalArgumentsHash(
  declaration: ToolDeclaration,
  args: Readonly<Record<string, unknown>>,
): ContentHash {
  const digest = createHash('sha256').update(canonicalArguments(declaration, args)).digest('hex')
  return `sha256:${digest}`
}

/**
 * The identity-tier key: only the arguments the tool named as `identityFields`.
 *
 * A field the call never supplied is simply absent, so two calls that both omit
 * it still agree.
 */
export function identityArguments(
  declaration: ToolDeclaration,
  args: Readonly<Record<string, unknown>>,
): string {
  const identity: Record<string, unknown> = {}
  for (const field of declaration.identityFields) {
    identity[field] = args[field]
  }
  return canonicalize(identity)
}
