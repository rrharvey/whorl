/**
 * The one check Whorl makes on a strict tool's schema.
 *
 * A provider's strict mode guarantees that a call's arguments match the
 * schema. To give that guarantee, the provider needs every object in the
 * schema to be closed, which means `additionalProperties: false`. An open
 * object is the one mistake every provider's strict mode refuses, so Whorl
 * catches it when the tool is defined. The host then learns about it at
 * startup, not from a refused request mid-conversation.
 *
 * Other limits, such as not supporting `minimum` or `maxLength`, differ between
 * providers, so Whorl leaves them to the provider.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A schema that describes an object: its `type` names `object`, or it lists `properties`. */
function describesObject(schema: Record<string, unknown>): boolean {
  const type = schema['type']
  if (type === 'object') return true
  if (Array.isArray(type) && type.includes('object')) return true
  return isRecord(schema['properties'])
}

/** Keywords whose value is one schema. */
const ONE_SCHEMA = ['items', 'not', 'additionalItems', 'contains'] as const

/** Keywords whose value is a list of schemas. */
const SCHEMA_LIST = ['anyOf', 'allOf', 'oneOf', 'prefixItems'] as const

/** Keywords whose value maps names to schemas. */
const SCHEMA_MAP = ['properties', '$defs', 'definitions', 'patternProperties'] as const

function walk(schema: unknown, path: string, issues: string[]): void {
  if (!isRecord(schema)) return

  if (describesObject(schema) && schema['additionalProperties'] !== false) {
    issues.push(`${path} is an object without additionalProperties: false`)
  }

  for (const keyword of ONE_SCHEMA) {
    const value = schema[keyword]
    // `items` may also be a list of schemas in older drafts.
    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${path}.${keyword}[${index}]`, issues))
    } else {
      walk(value, `${path}.${keyword}`, issues)
    }
  }
  for (const keyword of SCHEMA_LIST) {
    const value = schema[keyword]
    if (!Array.isArray(value)) continue
    value.forEach((entry, index) => walk(entry, `${path}.${keyword}[${index}]`, issues))
  }
  for (const keyword of SCHEMA_MAP) {
    const value = schema[keyword]
    if (!isRecord(value)) continue
    for (const [name, entry] of Object.entries(value)) {
      walk(entry, `${path}.${keyword}.${name}`, issues)
    }
  }
}

/**
 * Lists every object in a strict schema that is not closed with
 * `additionalProperties: false`. An empty list means the schema passes.
 *
 * Each issue names where the object sits, starting from `root`, such as
 * `inputSchema.properties.location is an object without additionalProperties: false`.
 * A tool's schema starts from `inputSchema` and a reply schema from `replySchema`.
 *
 * @internal
 */
export function strictSchemaIssues(
  schema: Readonly<Record<string, unknown>>,
  root = 'inputSchema',
): string[] {
  const issues: string[] = []
  walk(schema, root, issues)
  return issues
}
