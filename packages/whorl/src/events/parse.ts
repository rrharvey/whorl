/**
 * Checks an envelope where we stop trusting the input: reading a log file,
 * taking an event off a transport.
 *
 * Two rules from the consumer contract shape this file:
 *
 * - **Must-ignore.** Unknown types and unknown fields are legal. So this checks
 *   the envelope and hands back the *same object*. Rebuilding it would quietly
 *   drop any field a newer producer added, which is the one thing must-ignore
 *   promises will not happen.
 * - **Payloads are not checked here.** Each type versions its own payload, and
 *   those types arrive with the stage that emits them.
 *
 * `ev`, the envelope version, is the one exception to must-ignore. It gates
 * everything else — see below.
 */

import { ENVELOPE_VERSION, type Durability, type Initiator, type WhorlEvent } from './envelope.js'

/**
 * A value that parsed.
 *
 * @stable
 */
export interface ParseSuccess<T> {
  readonly ok: true
  readonly value: T
}

/**
 * A value that failed to parse, with every problem found.
 *
 * @stable
 */
export interface ParseFailure {
  readonly ok: false
  /** Every problem found, not just the first. One at a time means another round trip. */
  readonly issues: readonly string[]
}

/**
 * The result of parsing a value: the value, or the problems found.
 *
 * @stable
 */
export type ParseResult<T> = ParseSuccess<T> | ParseFailure

const DURABILITIES: readonly Durability[] = ['durable', 'transient']
const INITIATORS: readonly Initiator[] = ['model', 'user', 'system']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function requireString(event: Record<string, unknown>, field: string, issues: string[]): void {
  if (!isNonEmptyString(event[field])) {
    issues.push(`${field} must be a non-empty string`)
  }
}

function optionalString(event: Record<string, unknown>, field: string, issues: string[]): void {
  if (event[field] !== undefined && !isNonEmptyString(event[field])) {
    issues.push(`${field} must be a non-empty string when present`)
  }
}

function absent(
  event: Record<string, unknown>,
  field: string,
  reason: string,
  issues: string[],
): void {
  if (event[field] !== undefined) {
    issues.push(`${field} must be absent ${reason}`)
  }
}

function requireEnum(
  event: Record<string, unknown>,
  field: string,
  allowed: readonly string[],
  issues: string[],
): void {
  const value = event[field]
  if (typeof value !== 'string' || !allowed.includes(value)) {
    issues.push(`${field} must be one of: ${allowed.join(', ')}`)
  }
}

function requireInteger(
  event: Record<string, unknown>,
  field: string,
  min: number,
  issues: string[],
): void {
  const value = event[field]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    issues.push(`${field} must be an integer >= ${min}`)
  }
}

function checkActor(value: unknown, field: string, issues: string[]): void {
  if (value === undefined) {
    return
  }
  if (!isRecord(value)) {
    issues.push(`${field} must be an object when present`)
    return
  }
  requireEnum(value, 'kind', INITIATORS, issues)
  requireString(value, 'principal', issues)
}

/**
 * Checks the envelope. `principal` is checked for shape only. The
 * no-raw-identity rule lives where events are minted, because refusing to read
 * an old event that was minted badly helps nobody.
 *
 * @internal
 */
export function parseEnvelope(value: unknown): ParseResult<WhorlEvent> {
  if (!isRecord(value)) {
    return { ok: false, issues: ['event must be an object'] }
  }

  // Checked first, on its own. If this reader does not know the version, the
  // checks below may not apply, so their complaints would be noise.
  const declaredVersion = value['ev']
  if (
    typeof declaredVersion !== 'number' ||
    !Number.isInteger(declaredVersion) ||
    declaredVersion < 1
  ) {
    return { ok: false, issues: ['ev (envelope version) must be an integer >= 1'] }
  }
  if (declaredVersion > ENVELOPE_VERSION) {
    return {
      ok: false,
      issues: [
        `ev (envelope version) ${declaredVersion} is newer than this reader's ${ENVELOPE_VERSION}`,
      ],
    }
  }

  const issues: string[] = []

  requireString(value, 'id', issues)
  requireString(value, 'type', issues)
  requireInteger(value, 'v', 1, issues)
  requireString(value, 'conversationId', issues)
  requireInteger(value, 'ts', 0, issues)
  requireString(value, 'traceId', issues)
  requireString(value, 'tenantId', issues)
  requireEnum(value, 'durability', DURABILITIES, issues)
  requireEnum(value, 'initiator', INITIATORS, issues)
  requireString(value, 'principal', issues)
  optionalString(value, 'causedBy', issues)
  checkActor(value['fulfilledBy'], 'fulfilledBy', issues)

  if (!isRecord(value['payload'])) {
    issues.push('payload must be an object')
  }

  optionalString(value, 'runId', issues)
  optionalString(value, 'parentRunId', issues)
  optionalString(value, 'stepId', issues)
  optionalString(value, 'toolCallId', issues)

  const runScoped = value['runId'] !== undefined

  if (value['durability'] === 'transient') {
    absent(value, 'seq', 'on transient events, which never enter the durable log', issues)
    if (!runScoped) {
      issues.push('runId is required on transient events')
    }
  } else if (value['durability'] === 'durable') {
    requireInteger(value, 'seq', 1, issues)
  }

  if (!runScoped) {
    absent(value, 'parentRunId', 'on conversation-scoped events, which have no run', issues)
    absent(value, 'stepId', 'on conversation-scoped events, which have no run', issues)
  }

  if (issues.length > 0) {
    return { ok: false, issues }
  }
  // Same reference, so fields this version does not know about survive.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { ok: true, value: value as unknown as WhorlEvent }
}
