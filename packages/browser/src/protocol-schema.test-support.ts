/**
 * Loads the protocol's JSON Schemas from `packages/browser/protocol/`, in one
 * of two modes.
 *
 * `published` is the schema exactly as a client reads it. It allows fields and
 * event types it does not list, because clients ignore what they do not
 * recognize.
 *
 * `strict` is the same schema with that allowance taken away, for checking the
 * schema against real output. Every object that lists its properties gets
 * `unevaluatedProperties: false`, and an event's type must be one the schema
 * lists. So a field the host sends that the schema forgot fails the check, and
 * so does a type the schema forgot. That is what keeps the schema from drifting
 * away from the TypeScript types as they change.
 */

import { readFileSync } from 'node:fs'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'

export const PROTOCOL_DIR = new URL('../protocol/', import.meta.url)
export const FIXTURES_DIR = new URL('fixtures/', PROTOCOL_DIR)

const PROTOCOL_ID =
  'https://github.com/rrharvey/whorl/packages/browser/protocol/client-protocol.schema.json'
const FIXTURE_ID = 'https://github.com/rrharvey/whorl/packages/browser/protocol/fixture.schema.json'

export function readJson(url: URL): unknown {
  return JSON.parse(readFileSync(url, 'utf8'))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A deep copy of `schema` with every object that lists `properties` closed to others. */
function closeObjects(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closeObjects)
  if (!isRecord(schema)) return schema
  const copy: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema)) {
    // A `const` or `enum` value is data, not a schema. Leave it as written.
    copy[key] = key === 'const' || key === 'enum' ? value : closeObjects(value)
  }
  if (schema['type'] === 'object' && isRecord(schema['properties'])) {
    copy['unevaluatedProperties'] = false
  }
  return copy
}

function strictProtocol(schema: unknown): unknown {
  const closed = closeObjects(schema)
  if (!isRecord(closed) || !isRecord(closed['$defs'])) throw new Error('unexpected schema shape')
  const event = closed['$defs']['ClientEvent']
  if (!isRecord(event) || !Array.isArray(event['allOf'])) throw new Error('unexpected ClientEvent')
  event['allOf'] = [...event['allOf'], { properties: { type: { $ref: '#/$defs/KnownEventType' } } }]
  return closed
}

export type SchemaMode = 'published' | 'strict'

export interface ProtocolValidator {
  /** Validation errors for `value` against one `$defs` entry. Empty means valid. */
  check(definition: string, value: unknown): readonly string[]
  /** The same, against the fixture schema's root. */
  checkFixture(value: unknown): readonly string[]
  /** The types `KnownEventType` lists. */
  readonly knownTypes: readonly string[]
}

export function protocolValidator(mode: SchemaMode): ProtocolValidator {
  const protocol = readJson(new URL('client-protocol.schema.json', PROTOCOL_DIR))
  const fixture = readJson(new URL('fixture.schema.json', PROTOCOL_DIR))
  // `strictTypes` is off because the schema leaves `type: object` off its
  // constraint-only pieces on purpose. They narrow an object some other part
  // of the schema already shapes, and `closeObjects` relies on that.
  const ajv = new Ajv2020({ allErrors: true, strictTypes: false })
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parsed from a schema file this repo owns
  ajv.addSchema((mode === 'strict' ? strictProtocol(protocol) : protocol) as object)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the same
  ajv.addSchema((mode === 'strict' ? closeObjects(fixture) : fixture) as object)

  const compiled = new Map<string, ValidateFunction>()
  function validator(ref: string): ValidateFunction {
    let fn = compiled.get(ref)
    if (fn === undefined) {
      fn = ajv.getSchema(ref)
      if (fn === undefined) throw new Error(`no schema at ${ref}`)
      compiled.set(ref, fn)
    }
    return fn
  }
  function run(ref: string, value: unknown): readonly string[] {
    const fn = validator(ref)
    if (fn(value)) return []
    return (fn.errors ?? []).map(
      (error) =>
        `${error.instancePath || '/'} ${error.message ?? 'is invalid'} ${JSON.stringify(error.params)}`,
    )
  }

  const defs = isRecord(protocol) && isRecord(protocol['$defs']) ? protocol['$defs'] : {}
  const known = defs['KnownEventType']
  const knownTypes =
    isRecord(known) && Array.isArray(known['enum'])
      ? known['enum'].filter((type): type is string => typeof type === 'string')
      : []

  return {
    check: (definition, value) => run(`${PROTOCOL_ID}#/$defs/${definition}`, value),
    checkFixture: (value) => run(FIXTURE_ID, value),
    knownTypes,
  }
}
