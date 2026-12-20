import { describe, expect, it } from 'vitest'
import { severityOf } from './severity.js'

describe('severityOf', () => {
  it('reads a failure as an error', () => {
    expect(severityOf('run.failed')).toBe('error')
    expect(severityOf('step.failed')).toBe('error')
    expect(severityOf('model.response.failed')).toBe('error')
  })

  it('reads an expiry as a warning, because nothing failed', () => {
    expect(severityOf('tool.call.expired')).toBe('warn')
  })

  it('reads a retry as a warning, because the framework recovered on its own', () => {
    expect(severityOf('model.request.retried')).toBe('warn')
  })

  /**
   * Both are somebody's decision being carried out. Filing them as problems
   * would light up a dashboard during ordinary operation, which teaches people
   * to ignore it.
   */
  it('reads a denial and a cancellation as ordinary', () => {
    expect(severityOf('tool.call.denied')).toBe('info')
    expect(severityOf('context.state.denied')).toBe('info')
    expect(severityOf('run.cancelled')).toBe('info')
  })

  it('reads the ordinary run of events as ordinary', () => {
    expect(severityOf('run.started')).toBe('info')
    expect(severityOf('step.completed')).toBe('info')
    expect(severityOf('context.assembled')).toBe('info')
    expect(severityOf('run.status.changed')).toBe('info')
  })

  /**
   * Must-ignore working in the reader's favour: an event type this build has
   * never heard of still lands with a sensible severity, rather than being
   * filed as ordinary because it was not on a list.
   */
  it('reads a type it has never heard of by its last segment', () => {
    expect(severityOf('widget.polish.failed')).toBe('error')
    expect(severityOf('some.future.thing')).toBe('info')
  })

  it('copes with a type that has no dot in it', () => {
    expect(severityOf('failed')).toBe('error')
    expect(severityOf('something')).toBe('info')
    expect(severityOf('')).toBe('info')
  })
})
