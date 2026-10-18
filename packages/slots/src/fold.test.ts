import type { ContentPart } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { emptySlotState, foldSlotOperation, foldSlotOperations } from './fold.js'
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

describe('register shape', () => {
  it('starts empty', () => {
    expect(emptySlotState('register')).toStrictEqual({ shape: 'register', value: undefined })
  })

  it('state.set replaces the value', () => {
    const op: SlotOperation = {
      op: 'state.set',
      slot: 'preference',
      scope: 'conversation',
      initiator: 'user',
      member: value('dark mode'),
    }
    const state = foldSlotOperation(emptySlotState('register'), op)
    expect(state).toStrictEqual({ shape: 'register', value: op.member })
  })

  it('last write on the path wins', () => {
    const base = { slot: 'preference', scope: 'conversation', initiator: 'user' } as const
    const ops: SlotOperation[] = [
      { ...base, op: 'state.set', member: value('first') },
      { ...base, op: 'state.set', member: value('second') },
    ]
    const state = foldSlotOperations('register', ops)
    expect(state).toStrictEqual({
      shape: 'register',
      value: ops[1]?.op === 'state.set' ? ops[1].member : undefined,
    })
  })

  it('state.clear empties the value', () => {
    const base = { slot: 'preference', scope: 'conversation', initiator: 'user' } as const
    const ops: SlotOperation[] = [
      { ...base, op: 'state.set', member: value('first') },
      { ...base, op: 'state.clear' },
    ]
    expect(foldSlotOperations('register', ops)).toStrictEqual({
      shape: 'register',
      value: undefined,
    })
  })

  it('ignores a set-shaped operation, since it does not apply here', () => {
    const op: SlotOperation = {
      op: 'state.add',
      slot: 'preference',
      scope: 'conversation',
      initiator: 'user',
      key: 'a',
      member: value('a'),
    }
    expect(foldSlotOperation(emptySlotState('register'), op)).toStrictEqual(
      emptySlotState('register'),
    )
  })
})

describe('set shape', () => {
  it('starts empty', () => {
    const state = emptySlotState('set')
    expect(state.shape).toBe('set')
    expect(state.shape === 'set' ? state.members.size : -1).toBe(0)
  })

  it('state.add is idempotent membership', () => {
    const base = { slot: 'open-files', scope: 'conversation', initiator: 'model' } as const
    const ops: SlotOperation[] = [
      { ...base, op: 'state.add', key: 'a.ts', member: value('contents of a') },
      { ...base, op: 'state.add', key: 'a.ts', member: value('contents of a, again') },
    ]
    const state = foldSlotOperations('set', ops)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect(state.members.size).toBe(1)
    expect(state.members.get('a.ts')).toStrictEqual(
      ops[1]?.op === 'state.add' ? ops[1].member : undefined,
    )
  })

  it('state.remove drops one member and leaves the rest', () => {
    const base = { slot: 'open-files', scope: 'conversation', initiator: 'model' } as const
    const ops: SlotOperation[] = [
      { ...base, op: 'state.add', key: 'a.ts', member: value('a') },
      { ...base, op: 'state.add', key: 'b.ts', member: value('b') },
      { ...base, op: 'state.remove', key: 'a.ts' },
    ]
    const state = foldSlotOperations('set', ops)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect([...state.members.keys()]).toStrictEqual(['b.ts'])
  })

  it('state.clear drops every member at once', () => {
    const base = { slot: 'open-files', scope: 'conversation', initiator: 'user' } as const
    const ops: SlotOperation[] = [
      { ...base, op: 'state.add', key: 'a.ts', member: value('a') },
      { ...base, op: 'state.add', key: 'b.ts', member: value('b') },
      { ...base, op: 'state.clear' },
    ]
    expect(foldSlotOperations('set', ops)).toStrictEqual(emptySlotState('set'))
  })

  it('an add after a clear starts membership over', () => {
    const base = { slot: 'open-files', scope: 'conversation', initiator: 'user' } as const
    const ops: SlotOperation[] = [
      { ...base, op: 'state.add', key: 'a.ts', member: value('a') },
      { ...base, op: 'state.clear' },
      { ...base, op: 'state.add', key: 'b.ts', member: value('b') },
    ]
    const state = foldSlotOperations('set', ops)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect([...state.members.keys()]).toStrictEqual(['b.ts'])
  })

  it('removing a key never added is a no-op', () => {
    const op: SlotOperation = {
      op: 'state.remove',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'model',
      key: 'never-there',
    }
    expect(foldSlotOperation(emptySlotState('set'), op)).toStrictEqual(emptySlotState('set'))
  })

  it('ignores a register-shaped operation', () => {
    const op: SlotOperation = {
      op: 'state.set',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'model',
      member: value('x'),
    }
    expect(foldSlotOperation(emptySlotState('set'), op)).toStrictEqual(emptySlotState('set'))
  })
})
