/**
 * Checks a slot declaration that was not written as TypeScript.
 *
 * In `declaration.ts`, the type system already stops a `ref` slot from
 * missing a resolver, or a `value` slot from having one — but only for code
 * a host writes in TypeScript. A declaration can also arrive as plain
 * config: a YAML file, a database row. Nothing checked that at compile
 * time, so this function checks it at runtime instead.
 *
 * This function rejects any field it doesn't recognize. That's different
 * from how the framework reads events off the log, where an unrecognized
 * field is quietly kept so newer and older code can both read the same
 * stream. A declaration isn't a permanent record like that — it's config a
 * person can fix and reload — so a typo in it should fail loudly at
 * startup instead of silently making a slot that never accepts a member.
 */

import type { SlotDeclaration, SlotOrder, SlotScope } from './declaration.js'

/** A parse that found no problems, with the checked value. */
export interface ParseSuccess<T> {
  readonly ok: true
  readonly value: T
}

/** A parse that found problems, with every problem listed. */
export interface ParseFailure {
  /** Every problem found, not just the first. One at a time means another round trip. */
  readonly ok: false
  readonly issues: readonly string[]
}

/** The result of parsing untrusted input: the value, or the list of problems. */
export type ParseResult<T> = ParseSuccess<T> | ParseFailure

const KNOWN_FIELDS = new Set([
  'name',
  'shape',
  'member',
  'resolver',
  'order',
  'scope',
  'addBy',
  'removeBy',
  'budget',
  'onRemoved',
  'memberRenderer',
  'trust',
  'position',
])

const SHAPES = new Set(['register', 'set'])
const MEMBER_KINDS = new Set(['ref', 'value'])
const SCOPES: readonly SlotScope[] = ['conversation', 'run', 'local']
const ON_REMOVED = new Set(['tombstone', 'silent'])
const EVICTIONS = new Set(['oldest'])
const INITIATORS = new Set(['model', 'user', 'system'])
const TRUSTS = new Set(['external', 'host'])
const POSITIONS = new Set(['before', 'after'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isInitiatorList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === 'string' && INITIATORS.has(entry))
  )
}

function parseOrder(value: unknown, issues: string[]): SlotOrder | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || typeof value['kind'] !== 'string') {
    issues.push('order must be an object with a kind field')
    return undefined
  }
  if (value['kind'] === 'insertion' || value['kind'] === 'recency') {
    return { kind: value['kind'] }
  }
  if (value['kind'] === 'rank') {
    if (!isNonEmptyString(value['field'])) {
      issues.push('order.field must be a non-empty string when order.kind is rank')
      return undefined
    }
    return { kind: 'rank', field: value['field'] }
  }
  issues.push('order.kind must be one of: insertion, recency, rank')
  return undefined
}

/**
 * Checks a member renderer without rebuilding it.
 *
 * Every other field here is data, and `parseOrder` rebuilds its one from the
 * pieces it checked. This one carries a `render` function, and pulling that
 * function off onto a fresh object would cut it loose from the object it was
 * written on — a renderer that calls `this.something` would then break. So this
 * only reports what is wrong, and the caller passes the object through as given.
 *
 * A renderer can only come from code, never from YAML: no config file can hold
 * a function. It is checked all the same, because the field can still arrive
 * misspelled or half-written from a host that builds its declarations at
 * startup.
 */
function checkMemberRenderer(value: unknown, issues: string[]): void {
  if (value === undefined) return
  if (
    !isRecord(value) ||
    !isNonEmptyString(value['id']) ||
    !isNonEmptyString(value['version']) ||
    typeof value['render'] !== 'function'
  ) {
    issues.push(
      'memberRenderer must be an object with a non-empty id, a non-empty version, and a render function',
    )
    return
  }
  if (value['reconstructible'] !== undefined && typeof value['reconstructible'] !== 'boolean') {
    issues.push('memberRenderer.reconstructible must be a boolean when present')
  }
}

/**
 * Checks a slot's declared config field by field. This looks like a lot of
 * work TypeScript would normally do for free — and it would, if the input
 * came from TypeScript code. It doesn't here: the input is raw data read
 * from somewhere like YAML, so every check has to run by hand.
 */
export function parseSlotDeclaration(value: unknown): ParseResult<SlotDeclaration> {
  if (!isRecord(value)) {
    return { ok: false, issues: ['declaration must be an object'] }
  }

  const issues: string[] = []

  if (!isNonEmptyString(value['name'])) {
    issues.push('name must be a non-empty string')
  }

  const shape = value['shape']
  if (typeof shape !== 'string' || !SHAPES.has(shape)) {
    issues.push(`shape must be one of: ${[...SHAPES].join(', ')}`)
  }

  const member = value['member']
  if (typeof member !== 'string' || !MEMBER_KINDS.has(member)) {
    issues.push(`member must be one of: ${[...MEMBER_KINDS].join(', ')}`)
  }

  if (member === 'ref' && !isNonEmptyString(value['resolver'])) {
    issues.push('resolver must be a non-empty string when member is ref')
  }
  if (member === 'value' && value['resolver'] !== undefined) {
    issues.push('resolver must be absent when member is value')
  }

  const order = parseOrder(value['order'], issues)

  const scope = value['scope']
  if (typeof scope !== 'string' || !(SCOPES as readonly string[]).includes(scope)) {
    issues.push(`scope must be one of: ${SCOPES.join(', ')}`)
  }

  if (!isInitiatorList(value['addBy'])) {
    issues.push('addBy must be an array of: model, user, system')
  }
  if (!isInitiatorList(value['removeBy'])) {
    issues.push('removeBy must be an array of: model, user, system')
  }

  const budget = value['budget']
  if (budget !== undefined) {
    if (
      !isRecord(budget) ||
      typeof budget['maxMembers'] !== 'number' ||
      !Number.isInteger(budget['maxMembers']) ||
      budget['maxMembers'] < 1 ||
      typeof budget['evict'] !== 'string' ||
      !EVICTIONS.has(budget['evict'])
    ) {
      issues.push(
        `budget must be an object with a positive integer maxMembers and evict one of: ${[...EVICTIONS].join(', ')}`,
      )
    }
    // A register slot holds one value. "At most twenty of it" is not a thing
    // anyone can have meant, so say so rather than carry a field nothing reads.
    if (shape === 'register') {
      issues.push('budget must be absent when shape is register')
    }
  }

  const onRemoved = value['onRemoved']
  if (typeof onRemoved !== 'string' || !ON_REMOVED.has(onRemoved)) {
    issues.push(`onRemoved must be one of: ${[...ON_REMOVED].join(', ')}`)
  }

  checkMemberRenderer(value['memberRenderer'], issues)

  const position = value['position']
  if (position !== undefined && (typeof position !== 'string' || !POSITIONS.has(position))) {
    issues.push(`position must be one of: ${[...POSITIONS].join(', ')}`)
  }

  const trust = value['trust']
  if (trust !== undefined && (typeof trust !== 'string' || !TRUSTS.has(trust))) {
    issues.push(`trust must be one of: ${[...TRUSTS].join(', ')}`)
  }
  // The host vouches for a `host` slot's content, and it can only vouch for
  // what it wrote. A member a user or the model added is neither, so a slot
  // they can add to has to stay `external`.
  if (trust === 'host' && Array.isArray(value['addBy'])) {
    const writers: readonly unknown[] = value['addBy']
    if (writers.some((writer) => writer !== 'system')) {
      issues.push('trust must be external when addBy lets the user or the model add members')
    }
  }

  for (const key of Object.keys(value)) {
    if (!KNOWN_FIELDS.has(key)) {
      issues.push(`unknown field: ${key}`)
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues }
  }
  const parsed = { ...value, ...(order === undefined ? {} : { order }) }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { ok: true, value: parsed as unknown as SlotDeclaration }
}
