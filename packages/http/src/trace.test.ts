import { describe, expect, it } from 'vitest'
import { parseTraceparent, traceFromHeaders } from './trace.js'

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736'
const PARENT = '00f067aa0ba902b7'
const VALID = `00-${TRACE}-${PARENT}-01`

/** Builds request headers, with an array value sent as that header repeated. */
function request(values: Record<string, string | readonly string[]>): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(values)) {
    for (const one of typeof value === 'string' ? [value] : value) headers.append(name, one)
  }
  return headers
}

describe('parseTraceparent', () => {
  it('takes the trace id out of a well-formed header', () => {
    expect(parseTraceparent(VALID)).toBe(TRACE)
  })

  it('reads a future version and ignores fields appended after the flags', () => {
    expect(parseTraceparent(`01-${TRACE}-${PARENT}-01-something`)).toBe(TRACE)
  })

  it('refuses a fifth field on version 00, which is exactly four', () => {
    expect(parseTraceparent(`00-${TRACE}-${PARENT}-01-extra`)).toBeUndefined()
  })

  it('refuses the reserved ff version', () => {
    expect(parseTraceparent(`ff-${TRACE}-${PARENT}-01`)).toBeUndefined()
  })

  it('refuses uppercase hex, which the spec does not allow', () => {
    expect(parseTraceparent(VALID.toUpperCase())).toBeUndefined()
  })

  it('refuses an all-zero trace id or parent id', () => {
    expect(parseTraceparent(`00-${'0'.repeat(32)}-${PARENT}-01`)).toBeUndefined()
    expect(parseTraceparent(`00-${TRACE}-${'0'.repeat(16)}-01`)).toBeUndefined()
  })

  it('refuses ids of the wrong length', () => {
    expect(parseTraceparent(`00-${TRACE.slice(1)}-${PARENT}-01`)).toBeUndefined()
    expect(parseTraceparent(`00-${TRACE}-${PARENT.slice(1)}-01`)).toBeUndefined()
  })

  it('refuses a header with too few fields, and a missing one', () => {
    expect(parseTraceparent(`00-${TRACE}-${PARENT}`)).toBeUndefined()
    expect(parseTraceparent('')).toBeUndefined()
    expect(parseTraceparent(undefined)).toBeUndefined()
  })

  it('refuses anything that is not hex, so no arbitrary bytes reach the log', () => {
    expect(parseTraceparent(`00-${'z'.repeat(32)}-${PARENT}-01`)).toBeUndefined()
    expect(parseTraceparent('00-../../etc/passwd-00f067aa0ba902b7-01')).toBeUndefined()
  })
})

describe('traceFromHeaders', () => {
  it('adopts the caller id exactly, with nothing added to it', () => {
    expect(traceFromHeaders(request({ traceparent: VALID }))).toBe(TRACE)
  })

  it('mints a fresh id when there is no header', () => {
    expect(traceFromHeaders(request({}))).toMatch(/^trace_[0-9A-HJKMNP-TV-Z]{26}$/)
  })

  it('mints a fresh id when the header is malformed, rather than throwing', () => {
    expect(traceFromHeaders(request({ traceparent: 'nonsense' }))).toMatch(/^trace_/)
  })

  it('mints a fresh id when the header arrives twice', () => {
    expect(traceFromHeaders(request({ traceparent: [VALID, VALID] }))).toMatch(/^trace_/)
  })

  it('gives two requests on one trace the same id', () => {
    const first = traceFromHeaders(request({ traceparent: VALID }))
    const second = traceFromHeaders(request({ traceparent: `00-${TRACE}-${'a'.repeat(16)}-00` }))
    expect(first).toBe(second)
  })
})
