import { describe, expect, it } from 'vitest'
import { parseSlotDeclaration } from './parse.js'

const VALID = {
  name: 'open-files',
  shape: 'set',
  member: 'ref',
  resolver: 'whorl/file-read',
  order: { kind: 'recency' },
  scope: 'conversation',
  addBy: ['model', 'user'],
  removeBy: ['user'],
  budget: { maxMembers: 20, evict: 'oldest' },
  onRemoved: 'tombstone',
}

describe('parseSlotDeclaration', () => {
  it('accepts a fully specified declaration', () => {
    const result = parseSlotDeclaration(VALID)
    expect(result.ok).toBe(true)
  })

  it('rejects an unknown field', () => {
    const result = parseSlotDeclaration({ ...VALID, extra: 'nope' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain('unknown field: extra')
  })

  it('requires a resolver when member is ref', () => {
    const { resolver: _resolver, ...withoutResolver } = VALID
    const result = parseSlotDeclaration(withoutResolver)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain('resolver must be a non-empty string when member is ref')
  })

  it('rejects a resolver when member is value', () => {
    const result = parseSlotDeclaration({ ...VALID, member: 'value' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain('resolver must be absent when member is value')
  })

  it('rejects an unknown shape', () => {
    const result = parseSlotDeclaration({ ...VALID, shape: 'sequence' })
    expect(result.ok).toBe(false)
  })

  it('reports every problem at once', () => {
    const result = parseSlotDeclaration({ name: '' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.length).toBeGreaterThan(1)
  })
})
