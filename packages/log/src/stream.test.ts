import { conversationId, runId, tenantId } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { sameStream, streamKey, type StreamId } from './stream.js'

const conversation = (t: string, c: string): StreamId => ({
  scope: 'conversation',
  tenantId: tenantId(t),
  conversationId: conversationId(c),
})

const run = (t: string, c: string, r: string): StreamId => ({
  scope: 'run',
  tenantId: tenantId(t),
  conversationId: conversationId(c),
  runId: runId(r),
})

describe('streamKey', () => {
  it('separates the two scopes', () => {
    expect(streamKey(conversation('acme', 'conv_1'))).not.toBe(
      streamKey(run('acme', 'conv_1', 'run_1')),
    )
  })

  it('separates tenants holding the same conversation id', () => {
    // Without tenantId in the key, a driver could not route a tenant to its own
    // storage without decoding records first.
    expect(streamKey(conversation('acme', 'conv_1'))).not.toBe(
      streamKey(conversation('globex', 'conv_1')),
    )
  })

  it('separates runs within one conversation', () => {
    expect(streamKey(run('acme', 'conv_1', 'run_1'))).not.toBe(
      streamKey(run('acme', 'conv_1', 'run_2')),
    )
  })

  it('is stable for the same stream', () => {
    expect(streamKey(run('acme', 'conv_1', 'run_1'))).toBe(
      streamKey(run('acme', 'conv_1', 'run_1')),
    )
  })

  it('does not collide when an id contains the separator', () => {
    // The identifier constructors permit `/`, so a crafted id could otherwise
    // name someone else's stream.
    expect(streamKey(conversation('a/b', 'c'))).not.toBe(streamKey(conversation('a', 'b/c')))
  })
})

describe('sameStream', () => {
  it('is true only for the same stream', () => {
    expect(sameStream(run('acme', 'conv_1', 'run_1'), run('acme', 'conv_1', 'run_1'))).toBe(true)
    expect(sameStream(run('acme', 'conv_1', 'run_1'), run('acme', 'conv_1', 'run_2'))).toBe(false)
    expect(sameStream(conversation('acme', 'conv_1'), run('acme', 'conv_1', 'run_1'))).toBe(false)
  })
})
