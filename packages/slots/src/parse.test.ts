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

  it('rejects an order the framework does not have', () => {
    const result = parseSlotDeclaration({ ...VALID, order: { kind: 'rank', field: 'score' } })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain('order.kind must be one of: insertion, recency')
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

  it('rejects an eviction ordering the framework does not have', () => {
    const result = parseSlotDeclaration({
      ...VALID,
      budget: { maxMembers: 20, evict: 'least-recently-used' },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain(
      'budget must be an object with a positive integer maxMembers and evict one of: oldest',
    )
  })

  it('rejects a budget on a register slot, which holds one value', () => {
    const result = parseSlotDeclaration({ ...VALID, shape: 'register' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain('budget must be absent when shape is register')
  })

  it('accepts a member renderer and passes the object through untouched', () => {
    const memberRenderer = { id: 'table-row', version: '1', render: () => 'row' }
    const result = parseSlotDeclaration({ ...VALID, memberRenderer })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // The same object, not a copy: rebuilding it would pull `render` off the
    // object it was written on.
    expect(result.value.memberRenderer).toBe(memberRenderer)
  })

  it('accepts a member renderer that says it is not reconstructible', () => {
    const result = parseSlotDeclaration({
      ...VALID,
      memberRenderer: {
        id: 'table-row',
        version: '1',
        render: () => 'row',
        reconstructible: false,
      },
    })
    expect(result.ok).toBe(true)
  })

  it('rejects a member renderer with no render function', () => {
    const result = parseSlotDeclaration({
      ...VALID,
      memberRenderer: { id: 'table-row', version: '1' },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain(
      'memberRenderer must be an object with a non-empty id, a non-empty version, and a render function',
    )
  })

  it('rejects a member renderer with no version', () => {
    const result = parseSlotDeclaration({
      ...VALID,
      memberRenderer: { id: 'table-row', render: () => 'row' },
    })
    expect(result.ok).toBe(false)
  })

  it('rejects a reconstructible flag that is not a boolean', () => {
    const result = parseSlotDeclaration({
      ...VALID,
      memberRenderer: { id: 'table-row', version: '1', render: () => 'row', reconstructible: 'no' },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain('memberRenderer.reconstructible must be a boolean when present')
  })

  it('accepts host trust on a slot only the host writes', () => {
    const result = parseSlotDeclaration({ ...VALID, addBy: ['system'], trust: 'host' })
    expect(result.ok).toBe(true)
  })

  it('accepts external trust on a slot anyone writes', () => {
    const result = parseSlotDeclaration({ ...VALID, trust: 'external' })
    expect(result.ok).toBe(true)
  })

  it('refuses host trust on a slot the user or the model can add to', () => {
    const result = parseSlotDeclaration({ ...VALID, trust: 'host' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain(
      'trust must be external when addBy lets the user or the model add members',
    )
  })

  it('accepts a position on either side of the conversation', () => {
    for (const position of ['before', 'after']) {
      expect(parseSlotDeclaration({ ...VALID, position }).ok).toBe(true)
    }
  })

  it('rejects a position it does not know', () => {
    const result = parseSlotDeclaration({ ...VALID, position: 'first' })
    expect(result.ok).toBe(false)
    expect(result.ok ? [] : result.issues).toContain('position must be one of: before, after')
  })

  it('rejects a trust level it does not know', () => {
    const result = parseSlotDeclaration({ ...VALID, trust: 'full' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues).toContain('trust must be one of: external, host')
  })

  it('reports every problem at once', () => {
    const result = parseSlotDeclaration({ name: '' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.issues.length).toBeGreaterThan(1)
  })
})
