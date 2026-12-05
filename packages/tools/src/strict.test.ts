import { describe, expect, it } from 'vitest'
import { strictSchemaIssues } from './strict.js'

const closed = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})

describe('strictSchemaIssues', () => {
  it('passes a schema whose every object is closed', () => {
    const schema = closed({
      city: { type: 'string' },
      when: closed({ day: { type: 'string' } }),
      stops: { type: 'array', items: closed({ name: { type: 'string' } }) },
    })
    expect(strictSchemaIssues(schema)).toStrictEqual([])
  })

  it('names the top-level object when it is open', () => {
    expect(strictSchemaIssues({ type: 'object', properties: {} })).toStrictEqual([
      'inputSchema is an object without additionalProperties: false',
    ])
  })

  it('treats additionalProperties: true as open', () => {
    expect(strictSchemaIssues({ type: 'object', additionalProperties: true })).toHaveLength(1)
  })

  it('finds an open object nested in properties, items, unions and definitions', () => {
    const open = { type: 'object', properties: { note: { type: 'string' } } }
    const schema = {
      ...closed({ where: open, list: { type: 'array', items: open } }),
      $defs: { place: open },
      anyOf: [open],
    }
    expect(strictSchemaIssues(schema)).toStrictEqual([
      'inputSchema.anyOf[0] is an object without additionalProperties: false',
      'inputSchema.properties.where is an object without additionalProperties: false',
      'inputSchema.properties.list.items is an object without additionalProperties: false',
      'inputSchema.$defs.place is an object without additionalProperties: false',
    ])
  })

  it('counts a schema that lists properties as an object even with no type', () => {
    expect(strictSchemaIssues({ properties: { a: { type: 'string' } } })).toHaveLength(1)
  })

  it('counts a type list that includes object', () => {
    expect(strictSchemaIssues({ type: ['object', 'null'] })).toHaveLength(1)
  })

  it('leaves keyword limits to the provider', () => {
    // Some providers do not support `minimum` in strict mode. The limits differ
    // between providers, so Whorl does not track them.
    expect(strictSchemaIssues(closed({ days: { type: 'integer', minimum: 1 } }))).toStrictEqual([])
  })
})
