import { describe, expect, it } from 'vitest'
import type { ChatItem } from './chat.js'
import { modelNode, report, toolNode } from './fixtures.test-support.js'
import {
  answerLine,
  chatWords,
  deviationReason,
  deviationWords,
  isNotable,
  listed,
  quoted,
  statusOf,
  wholeAnswerLine,
} from './row-words.js'
import { buildTrace } from './trace.js'

describe('quoted', () => {
  it('takes the first line with words, and says when there is more', () => {
    expect(quoted('\n  Lisbon  \n')).toBe('“Lisbon”')
    expect(quoted('Plan a trip.\nThree days.')).toBe('“Plan a trip.…”')
    expect(quoted('x'.repeat(200))).toBe(`“${'x'.repeat(140)}…”`)
    expect(quoted('  \n')).toBe('')
  })
})

describe('listed', () => {
  it('counts a name that repeats once', () => {
    expect(listed(['weather', 'save_note', 'weather'])).toBe('weather ×2, save_note')
  })
})

describe('what a model call answered', () => {
  it('names the tools it asked for, or quotes the reply', () => {
    expect(answerLine({ asked: ['weather'], text: '“Checking.”' })).toBe('asked for weather')
    expect(answerLine({ asked: [], text: '“Sunny.”' })).toBe('replied “Sunny.”')
    expect(answerLine(undefined)).toBe('')
  })

  it('says both on the Response row', () => {
    expect(wholeAnswerLine({ asked: ['weather'], text: '“Checking.”' })).toBe(
      '“Checking.” then asked for weather',
    )
    expect(wholeAnswerLine({ asked: [], text: '“Sunny.”' })).toBe('“Sunny.”')
  })

  it('has nothing to say about an empty chat', () => {
    const none: readonly ChatItem[] = []
    expect(chatWords(none).answers.size).toBe(0)
    expect(chatWords(none).openers.size).toBe(0)
  })
})

describe('statusOf', () => {
  const rows = buildTrace(
    report('r1', 0, 100, [
      [
        modelNode(0, 10, { stopReason: 'tool-use' }),
        modelNode(10, 20, { stopReason: 'max-tokens' }),
        modelNode(20, 30, { outcome: 'failed' }),
        toolNode('t1', 'weather', 30, 40),
        toolNode('t2', 'weather', 40, 50, { isError: true }),
        toolNode('t3', 'weather', 50, 60, { fulfilledBy: 'system' }),
      ],
    ]),
  ).rows

  it('is blank for a row that went the usual way, and says what else happened', () => {
    expect(rows.map((row) => statusOf(row)?.word)).toStrictEqual([
      undefined,
      'cut off',
      'failed',
      undefined,
      'error result',
      'not run',
    ])
  })

  it('colors only trouble', () => {
    expect(rows.map((row) => statusOf(row)?.tone)).toStrictEqual([
      undefined,
      'warn',
      'bad',
      undefined,
      'bad',
      'dim',
    ])
  })
})

describe('what a request left out or changed', () => {
  it('says each kind in plain words', () => {
    expect(deviationWords({ kind: 'evicted', nodeIds: ['a', 'b'] })).toBe('left out 2 old messages')
    expect(deviationWords({ kind: 'slot-budget-evicted', slot: 'notes', evictedCount: 1 })).toBe(
      'left out 1 item from notes',
    )
    expect(deviationWords({ kind: 'slot-member-drifted', slot: 'notes' })).toBe(
      'notes changed since it was added',
    )
    expect(deviationWords({ kind: 'unpaired-tool-call:synthesized' })).toBe(
      'filled in a missing tool result',
    )
  })

  it('shows a kind it does not know as recorded', () => {
    expect(deviationWords({ kind: 'something-new' })).toBe('something-new')
    expect(deviationReason({ kind: 'something-new' })).toBeUndefined()
  })

  it('does not warn about messages kept word for word', () => {
    expect(isNotable({ kind: 'kept-through-compaction', nodeIds: ['a'] })).toBe(false)
    expect(isNotable({ kind: 'evicted', nodeIds: ['a'] })).toBe(true)
  })
})
