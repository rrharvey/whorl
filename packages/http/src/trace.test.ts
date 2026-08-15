import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import { parseTraceparent, traceFromRequest } from './trace.js'

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736'
const PARENT = '00f067aa0ba902b7'
const VALID = `00-${TRACE}-${PARENT}-01`

function request(headers: IncomingMessage['headers']): IncomingMessage {
  // Only `headers` is read, so a stand-in beats standing up a real socket.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { headers } as IncomingMessage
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

describe('traceFromRequest', () => {
  it('adopts the caller id exactly, with nothing added to it', () => {
    expect(traceFromRequest(request({ traceparent: VALID }))).toBe(TRACE)
  })

  it('mints a fresh id when there is no header', () => {
    expect(traceFromRequest(request({}))).toMatch(/^trace_[0-9A-HJKMNP-TV-Z]{26}$/)
  })

  it('mints a fresh id when the header is malformed, rather than throwing', () => {
    expect(traceFromRequest(request({ traceparent: 'nonsense' }))).toMatch(/^trace_/)
  })

  it('mints a fresh id when the header arrives twice', () => {
    expect(traceFromRequest(request({ traceparent: [VALID, VALID] }))).toMatch(/^trace_/)
  })

  it('gives two requests on one trace the same id', () => {
    const first = traceFromRequest(request({ traceparent: VALID }))
    const second = traceFromRequest(request({ traceparent: `00-${TRACE}-${'a'.repeat(16)}-00` }))
    expect(first).toBe(second)
  })
})
