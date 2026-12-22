/**
 * Checks a tool declaration, and a tool's eval spec, that did not come from
 * TypeScript.
 *
 * The types in `declaration.ts` and `eval.ts` make the couplings compile
 * errors, which settles the question for hosts written in TypeScript. Both
 * shapes also arrive as config a person edited, and there the compiler never
 * ran. This file is where those get the same answer.
 *
 * Unlike `parseEnvelope`, this rejects unknown fields rather than ignoring
 * them. Must-ignore is a promise about permanent events written by someone
 * else's producer. A declaration is local config, and a typo in it should be a
 * startup error rather than a matching bug found weeks later in a replay.
 */

import { MISS_POLICIES, type MissPolicy } from './matching.js'
import type { ToolDeclaration } from './declaration.js'
import type { ToolEvalSpec } from './eval.js'
import { strictSchemaIssues } from './strict.js'

/**
 * A parse that found no problems, with the checked value.
 *
 * @stable
 */
export interface ParseSuccess<T> {
  readonly ok: true
  readonly value: T
}

/**
 * A parse that found problems, with every problem listed.
 *
 * @stable
 */
export interface ParseFailure {
  /** Every problem found, not just the first. One at a time means another round trip. */
  readonly ok: false
  readonly issues: readonly string[]
}

/**
 * The result of parsing untrusted input: the value, or the list of problems.
 *
 * @stable
 */
export type ParseResult<T> = ParseSuccess<T> | ParseFailure

const KNOWN_DECLARATION_FIELDS = new Set([
  'name',
  'description',
  'inputSchema',
  'strict',
  'schemaVersion',
  'suspensionTimeoutMs',
  'clientSide',
  'showArguments',
  'effectful',
  'honorsIdempotencyKey',
  'keepNewestResults',
  'concurrent',
])

const KNOWN_EVAL_FIELDS = new Set([
  'identityFields',
  'incidentalFields',
  'allowPositionalMatch',
  'simulateHint',
  'safeToReplayLive',
  'defaultMissPolicy',
  'stubResult',
])

const KNOWN_STUB_RESULT_FIELDS = new Set(['content', 'isError'])

const EFFECTFUL_MISS_POLICIES: readonly MissPolicy[] = ['fail', 'simulate']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireBoolean(
  source: Record<string, unknown>,
  field: string,
  issues: string[],
): boolean | undefined {
  const value = source[field]
  if (typeof value !== 'boolean') {
    issues.push(`${field} must be a boolean`)
    return undefined
  }
  return value
}

function isNameList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry !== '')
}

function requireFieldList(source: Record<string, unknown>, field: string, issues: string[]): void {
  const value = source[field]
  if (!isNameList(value)) {
    issues.push(`${field} must be an array of non-empty strings`)
    return
  }
  if (new Set(value).size !== value.length) {
    issues.push(`${field} must not repeat a name`)
  }
}

/** `prefix` names the nested object a key sits in, so `content` and `stubResult.content` read apart. */
function rejectUnknown(
  value: Record<string, unknown>,
  known: ReadonlySet<string>,
  issues: string[],
  prefix = '',
): void {
  for (const key of Object.keys(value)) {
    if (!known.has(key)) {
      issues.push(`unknown field: ${prefix}${key}`)
    }
  }
}

/**
 * Checks the result a `stub` miss answers with, against the policy that would
 * read it.
 *
 * Both directions are startup errors. A spec that says `stub` and carries no
 * result looks fine at registration and turns into a call with no answer during
 * a replay weeks later; a result under any other policy is a typo that nothing
 * will ever read.
 *
 * An empty `content` is allowed. A tool that answers with nothing is a real
 * tool, and refusing it here would be this file inventing a rule.
 */
function checkStubResult(missPolicy: unknown, stubResult: unknown, issues: string[]): void {
  if (missPolicy !== 'stub') {
    if (stubResult !== undefined) {
      issues.push('stubResult must be absent unless defaultMissPolicy is stub')
    }
    return
  }

  if (!isRecord(stubResult)) {
    issues.push('stubResult must be an object when defaultMissPolicy is stub')
    return
  }
  if (typeof stubResult['content'] !== 'string') {
    issues.push('stubResult.content must be a string')
  }
  if (stubResult['isError'] !== undefined && typeof stubResult['isError'] !== 'boolean') {
    issues.push('stubResult.isError must be a boolean when present')
  }
  rejectUnknown(stubResult, KNOWN_STUB_RESULT_FIELDS, issues, 'stubResult.')
}

/**
 * Checks the shape the runtime reads on every request.
 *
 * The unreachable-looking work here is the point. A declaration read from YAML
 * never met the compiler.
 *
 * @stable
 */
export function parseToolDeclaration(value: unknown): ParseResult<ToolDeclaration> {
  if (!isRecord(value)) {
    return { ok: false, issues: ['declaration must be an object'] }
  }

  const issues: string[] = []

  if (typeof value['name'] !== 'string' || value['name'] === '') {
    issues.push('name must be a non-empty string')
  }

  if (typeof value['description'] !== 'string' || value['description'] === '') {
    issues.push('description must be a non-empty string')
  }

  if (typeof value['schemaVersion'] !== 'string' || value['schemaVersion'] === '') {
    issues.push('schemaVersion must be a non-empty string')
  }

  // The shape and nothing more. A JSON Schema is the provider's to validate and
  // then the tool's. Checking it here would mean tracking a spec we do not own.
  const inputSchema = value['inputSchema']
  if (!isRecord(inputSchema)) {
    issues.push('inputSchema must be an object')
  }

  // The one exception: a strict tool's objects must be closed. Every provider's
  // strict mode refuses an open object, so a typo here would fail every request.
  const strict = value['strict']
  if (strict !== undefined && typeof strict !== 'boolean') {
    issues.push('strict must be a boolean when present')
  }
  if (strict === true && isRecord(inputSchema)) {
    issues.push(...strictSchemaIssues(inputSchema))
  }

  const effectful = requireBoolean(value, 'effectful', issues)

  if (effectful === true && typeof value['honorsIdempotencyKey'] !== 'boolean') {
    issues.push('honorsIdempotencyKey must be a boolean on an effectful tool')
  }

  if (effectful === false && value['honorsIdempotencyKey'] !== undefined) {
    issues.push('honorsIdempotencyKey must be absent on a read-only tool')
  }

  if (value['clientSide'] !== undefined && typeof value['clientSide'] !== 'boolean') {
    issues.push('clientSide must be a boolean when present')
  }

  if (value['showArguments'] !== undefined && typeof value['showArguments'] !== 'boolean') {
    issues.push('showArguments must be a boolean when present')
  }

  // Only a tool that reads and runs on the server can share a step's time with
  // other calls. An effectful call must finish before the next one starts, and
  // a client-side call pauses the run.
  const concurrent = value['concurrent']
  if (concurrent !== undefined && typeof concurrent !== 'boolean') {
    issues.push('concurrent must be a boolean when present')
  }
  if (concurrent === true && effectful === true) {
    issues.push('concurrent must be absent on an effectful tool')
  }
  if (concurrent === true && value['clientSide'] === true) {
    issues.push('concurrent must be absent on a client-side tool')
  }

  const timeout = value['suspensionTimeoutMs']
  if (
    timeout !== undefined &&
    (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1)
  ) {
    issues.push('suspensionTimeoutMs must be an integer >= 1 when present')
  }

  const keep = value['keepNewestResults']
  if (keep !== undefined && (typeof keep !== 'number' || !Number.isInteger(keep) || keep < 1)) {
    issues.push('keepNewestResults must be an integer >= 1 when present')
  }

  rejectUnknown(value, KNOWN_DECLARATION_FIELDS, issues)

  if (issues.length > 0) {
    return { ok: false, issues }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { ok: true, value: value as unknown as ToolDeclaration }
}

/**
 * Checks a tool's eval spec against the declaration it was registered with.
 *
 * The declaration is a parameter rather than something to guess at, because two
 * of the three couplings the spec has to honor are about the tool's effect: an
 * effectful tool may only `fail` or `simulate`, and only a tool claiming
 * `safeToReplayLive` may go `live`. The third is internal to the spec — a
 * `stub` policy and the result it answers with have to agree.
 *
 * @internal
 */
export function parseToolEvalSpec(
  value: unknown,
  declaration: Pick<ToolDeclaration, 'effectful'>,
): ParseResult<ToolEvalSpec> {
  if (!isRecord(value)) {
    return { ok: false, issues: ['eval spec must be an object'] }
  }

  const issues: string[] = []

  requireFieldList(value, 'identityFields', issues)
  requireFieldList(value, 'incidentalFields', issues)
  requireBoolean(value, 'allowPositionalMatch', issues)

  const missPolicy = value['defaultMissPolicy']
  if (
    typeof missPolicy !== 'string' ||
    !(MISS_POLICIES as readonly string[]).includes(missPolicy)
  ) {
    issues.push(`defaultMissPolicy must be one of: ${MISS_POLICIES.join(', ')}`)
  }

  if (declaration.effectful) {
    if (value['safeToReplayLive'] !== undefined) {
      issues.push('safeToReplayLive must be absent on an effectful tool')
    }
    if (
      typeof missPolicy === 'string' &&
      (MISS_POLICIES as readonly string[]).includes(missPolicy) &&
      !(EFFECTFUL_MISS_POLICIES as readonly string[]).includes(missPolicy)
    ) {
      issues.push(
        `defaultMissPolicy on an effectful tool must be one of: ${EFFECTFUL_MISS_POLICIES.join(', ')}`,
      )
    }
    // One message rather than two. The policy is already refused above, so
    // saying the result is in the wrong place as well would only be noise.
    if (value['stubResult'] !== undefined) {
      issues.push('stubResult must be absent on an effectful tool')
    }
  } else {
    const replayable = requireBoolean(value, 'safeToReplayLive', issues)
    if (replayable === false && missPolicy === 'live') {
      issues.push('defaultMissPolicy may only be live on a tool declaring safeToReplayLive')
    }
    checkStubResult(missPolicy, value['stubResult'], issues)
  }

  if (value['simulateHint'] !== undefined && typeof value['simulateHint'] !== 'string') {
    issues.push('simulateHint must be a string when present')
  }

  rejectUnknown(value, KNOWN_EVAL_FIELDS, issues)

  if (issues.length > 0) {
    return { ok: false, issues }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { ok: true, value: value as unknown as ToolEvalSpec }
}
