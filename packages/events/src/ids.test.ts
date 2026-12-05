import { describe, expect, it } from 'vitest'
import { conversationId, nodeId, principalId, runId, tenantId } from './ids.js'

describe('identifier constructors', () => {
  it('pass the value through', () => {
    expect(conversationId('conv_1')).toBe('conv_1')
    expect(runId('run_1')).toBe('run_1')
    expect(tenantId('acme')).toBe('acme')
    expect(nodeId('node_1')).toBe('node_1')
  })

  it('reject empty strings', () => {
    expect(() => conversationId('')).toThrow(TypeError)
    expect(() => runId('')).toThrow(TypeError)
    expect(() => nodeId('')).toThrow(TypeError)
  })

  it('name the field they rejected', () => {
    expect(() => tenantId('')).toThrow(/tenantId/)
    expect(() => nodeId('')).toThrow(/nodeId/)
  })
})

describe('principalId', () => {
  it('accepts a stand-in id', () => {
    expect(principalId('usr_8f3k2')).toBe('usr_8f3k2')
  })

  it('rejects a raw identity', () => {
    // An email address written into a permanent event can never be taken back.
    expect(() => principalId('ryan@example.com')).toThrow(/stand-in id/)
  })
})
