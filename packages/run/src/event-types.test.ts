import * as conversation from '@rrharvey/whorl-conversation'
import { EVENT_TYPES, isEventType } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import * as run from './index.js'

/**
 * The event type strings a package exports as constants. A constant counts when
 * its name is upper case and its value looks like `entity.lifecycle`.
 */
function typeConstants(module: Record<string, unknown>): string[] {
  return Object.entries(module)
    .filter(([name, value]) => /^[A-Z_]+$/.test(name) && typeof value === 'string')
    .map(([, value]) => value as string)
    .filter((value) => /^[a-z]+(\.[a-z]+)+$/.test(value))
}

describe('EVENT_TYPES', () => {
  it('names every type the run and conversation packages write, and no other', () => {
    const written = new Set([...typeConstants(run), ...typeConstants(conversation)])
    const listed = new Set(EVENT_TYPES.map((entry) => entry.type))
    expect([...listed].toSorted()).toEqual([...written].toSorted())
  })

  it('lists each type once', () => {
    const types = EVENT_TYPES.map((entry) => entry.type)
    expect(new Set(types).size).toBe(types.length)
  })

  it('tells a known type from one a newer build wrote', () => {
    expect(isEventType('run.started')).toBe(true)
    expect(isEventType('run.resumed')).toBe(false)
  })
})
