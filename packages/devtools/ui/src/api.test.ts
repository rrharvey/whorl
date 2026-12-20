import { describe, expect, it } from 'vitest'
import { DevtoolsApiError, isNotConfigured, toApiError } from './api.js'

describe('toApiError', () => {
  it('carries the status and the server-reported message', () => {
    const error = toApiError(501, { error: 'no host configured' })
    expect(error).toBeInstanceOf(DevtoolsApiError)
    expect(error.status).toBe(501)
    expect(error.message).toBe('no host configured')
  })

  it('falls back to a generic message when the body has no "error" string', () => {
    expect(toApiError(500, {}).message).toBe('unknown error')
    expect(toApiError(500, undefined).message).toBe('unknown error')
    expect(toApiError(500, { error: 42 }).message).toBe('unknown error')
  })
})

describe('isNotConfigured', () => {
  it('is true only for a 501 DevtoolsApiError', () => {
    expect(isNotConfigured(toApiError(501, { error: 'x' }))).toBe(true)
    expect(isNotConfigured(toApiError(400, { error: 'x' }))).toBe(false)
    expect(isNotConfigured(new Error('plain'))).toBe(false)
  })
})
