import type { ContentPart } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { checkOperation } from './check.js'
import type { SlotDeclaration } from './declaration.js'
import { emptySlotState, foldSlotOperations } from './fold.js'
import type { SlotMember, SlotOperation } from './operation.js'

const text = (data: string): ContentPart => ({
  kind: 'inline',
  mediaType: 'text/plain',
  bytes: data.length,
  hash: 'sha256:x',
  tags: [],
  data,
})

const value = (data: string): SlotMember => ({ kind: 'value', value: text(data) })

const OPEN_FILES: SlotDeclaration = {
  name: 'open-files',
  shape: 'set',
  member: 'value',
  scope: 'conversation',
  addBy: ['model', 'user'],
  removeBy: ['user'],
  onRemoved: 'tombstone',
}

const PREFERENCE: SlotDeclaration = {
  name: 'preference',
  shape: 'register',
  member: 'value',
  scope: 'conversation',
  addBy: ['user'],
  removeBy: ['user'],
  onRemoved: 'silent',
}

describe('checkOperation', () => {
  it('allows an add from an initiator the slot names', () => {
    const op: SlotOperation = {
      op: 'state.add',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'model',
      key: 'a.ts',
      member: value('a'),
    }
    expect(checkOperation(OPEN_FILES, emptySlotState('set'), op)).toStrictEqual({ allowed: true })
  })

  it('denies a remove from an initiator removeBy excludes', () => {
    const op: SlotOperation = {
      op: 'state.remove',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'model',
      key: 'a.ts',
    }
    const state = foldSlotOperations('set', [
      {
        op: 'state.add',
        slot: 'open-files',
        scope: 'conversation',
        initiator: 'model',
        key: 'a.ts',
        member: value('a'),
      },
    ])
    const result = checkOperation(OPEN_FILES, state, op)
    expect(result.allowed).toBe(false)
    if (result.allowed) return
    expect(result.reason).toContain('may not remove')
  })

  it('denies an operation naming a different slot', () => {
    const op: SlotOperation = {
      op: 'state.set',
      slot: 'wrong-slot',
      scope: 'conversation',
      initiator: 'user',
      member: value('x'),
    }
    const result = checkOperation(PREFERENCE, emptySlotState('register'), op)
    expect(result.allowed).toBe(false)
    if (result.allowed) return
    expect(result.reason).toContain('targets slot')
  })

  it('denies an operation with the wrong scope', () => {
    const op: SlotOperation = {
      op: 'state.set',
      slot: 'preference',
      scope: 'run',
      initiator: 'user',
      member: value('x'),
    }
    const result = checkOperation(PREFERENCE, emptySlotState('register'), op)
    expect(result.allowed).toBe(false)
    if (result.allowed) return
    expect(result.reason).toContain('scope')
  })

  it('denies a set-shaped operation against a register slot', () => {
    const op: SlotOperation = {
      op: 'state.add',
      slot: 'preference',
      scope: 'conversation',
      initiator: 'user',
      key: 'a',
      member: value('a'),
    }
    const result = checkOperation(PREFERENCE, emptySlotState('register'), op)
    expect(result.allowed).toBe(false)
    if (result.allowed) return
    expect(result.reason).toContain('does not apply')
  })

  it('allows a clear on a set slot, even an empty one', () => {
    // A clear names no keys, so unlike a remove it needs no member to
    // already be there.
    const op: SlotOperation = {
      op: 'state.clear',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'user',
    }
    expect(checkOperation(OPEN_FILES, emptySlotState('set'), op)).toStrictEqual({ allowed: true })
  })

  it('denies a clear on a set slot from an initiator removeBy excludes', () => {
    const op: SlotOperation = {
      op: 'state.clear',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'model',
    }
    const result = checkOperation(OPEN_FILES, emptySlotState('set'), op)
    expect(result.allowed).toBe(false)
    if (result.allowed) return
    expect(result.reason).toContain('may not remove')
  })

  it('denies removing a member that is not there', () => {
    const op: SlotOperation = {
      op: 'state.remove',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'user',
      key: 'never-added',
    }
    const result = checkOperation(OPEN_FILES, emptySlotState('set'), op)
    expect(result.allowed).toBe(false)
    if (result.allowed) return
    expect(result.reason).toContain('no member')
  })

  it('denies a ref member on a slot declared for value members', () => {
    const op: SlotOperation = {
      op: 'state.add',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'model',
      key: 'a.ts',
      member: { kind: 'ref', ref: 'file://a.ts', versionId: 'v1' },
    }
    const result = checkOperation(OPEN_FILES, emptySlotState('set'), op)
    expect(result.allowed).toBe(false)
    if (result.allowed) return
    expect(result.reason).toContain('takes a "value" member')
  })
})
