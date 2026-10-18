import { nodeId, type NodeId } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { evict, evictionTarget, groupBlocks, type Group } from './evict.js'
import type { Block, BlockRole } from './render.js'

const block = (role: BlockRole, id: string): Block => ({
  role,
  parts: [{ kind: 'text', text: id }],
  nodeId: nodeId(id),
})

/** Every block costs 1, so the arithmetic in a test is the test. */
const flat = (): number => 1

const ids = (groups: readonly Group[]): (readonly NodeId[])[] =>
  groups.map((group) => group.nodeIds)

describe('groupBlocks', () => {
  it('keeps a tool node with the assistant node above it', () => {
    const groups = groupBlocks(
      [
        block('user', 'u1'),
        block('assistant', 'a1'),
        block('tool', 't1'),
        block('tool', 't2'),
        block('user', 'u2'),
      ],
      flat,
    )
    expect(ids(groups)).toStrictEqual([['u1'], ['a1', 't1', 't2'], ['u2']])
    expect(groups[1]?.cost).toBe(3)
  })

  it('pins the newest user message and nothing else', () => {
    const groups = groupBlocks(
      [block('user', 'u1'), block('assistant', 'a1'), block('user', 'u2')],
      flat,
    )
    expect(groups.map((group) => group.pinned)).toStrictEqual([false, false, true])
  })

  it('does not lose a leading tool node with nothing above it', () => {
    // The tree should not produce this. Dropping it on the floor would be worse
    // than carrying it, because nothing downstream would ever say so.
    expect(ids(groupBlocks([block('tool', 't1'), block('user', 'u1')], flat))).toStrictEqual([
      ['t1'],
      ['u1'],
    ])
  })
})

describe('evictionTarget', () => {
  it('holds back the headroom fraction and rounds down', () => {
    expect(evictionTarget(1000, 0.05)).toBe(950)
    expect(evictionTarget(101, 0.05)).toBe(95)
    expect(evictionTarget(1000, 0)).toBe(1000)
  })
})

describe('evict', () => {
  const groups = (roles: readonly BlockRole[]): readonly Group[] =>
    groupBlocks(
      roles.map((role, index) => block(role, `${role}${index}`)),
      flat,
    )

  it('drops nothing when the total already fits', () => {
    const result = evict(groups(['user', 'assistant', 'user']), 0, 10)
    expect(result.dropped).toStrictEqual([])
    expect(result.overBudget).toBe(false)
  })

  it('drops oldest first, and stops as soon as it fits', () => {
    const result = evict(groups(['user', 'assistant', 'user', 'assistant', 'user']), 0, 3)
    expect(ids(result.dropped)).toStrictEqual([['user0'], ['assistant1']])
    expect(ids(result.kept)).toStrictEqual([['user2'], ['assistant3'], ['user4']])
    expect(result.droppedEstimate).toBe(2)
  })

  it('charges the system region before the search starts', () => {
    // Same transcript and same target as above, but four units of system prompt
    // ahead of it. Everything evictable has to go.
    const result = evict(groups(['user', 'assistant', 'user']), 4, 3)
    expect(ids(result.dropped)).toStrictEqual([['user0'], ['assistant1']])
    expect(result.overBudget).toBe(true)
  })

  it('never evicts the newest user message, and says it is still over', () => {
    const result = evict(groups(['user', 'assistant', 'user']), 0, 0)
    expect(ids(result.kept)).toStrictEqual([['user2']])
    expect(result.overBudget).toBe(true)
  })

  it('keeps a tool node with its assistant node when the group goes', () => {
    const result = evict(
      groupBlocks([block('assistant', 'a1'), block('tool', 't1'), block('user', 'u1')], flat),
      0,
      1,
    )
    // The whole group left together. A tool result with no call is a transcript
    // that lies about what happened.
    expect(ids(result.dropped)).toStrictEqual([['a1', 't1']])
  })
})
