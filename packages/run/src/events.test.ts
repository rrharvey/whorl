import { describe, expect, it } from 'vitest'
import {
  CONTEXT_ASSEMBLED,
  MODEL_OUTPUT_DELTA,
  MODEL_REASONING_DELTA,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_EVENT_VERSIONS,
  RUN_FAILED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
} from './events.js'

/**
 * These strings are written into records that are never edited. A rename is a
 * change to history, so it has to fail here first rather than in production six
 * months from now.
 */
describe('the type strings', () => {
  it('are `<entity>.<lifecycle>`, spelled exactly as written here', () => {
    expect([
      RUN_STARTED,
      RUN_COMPLETED,
      RUN_FAILED,
      RUN_CANCELLED,
      STEP_STARTED,
      STEP_COMPLETED,
      STEP_FAILED,
      CONTEXT_ASSEMBLED,
      MODEL_REQUEST_STARTED,
      MODEL_RESPONSE_COMPLETED,
      MODEL_RESPONSE_FAILED,
      MODEL_OUTPUT_DELTA,
      MODEL_REASONING_DELTA,
    ]).toStrictEqual([
      'run.started',
      'run.completed',
      'run.failed',
      'run.cancelled',
      'step.started',
      'step.completed',
      'step.failed',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'model.response.failed',
      'model.output.delta',
      'model.reasoning.delta',
    ])
  })
})

describe('RUN_EVENT_VERSIONS', () => {
  it('names every type, transient ones included', () => {
    // The `Record<RunEventType, number>` type already forces this at build
    // time. The test is here for the transient half, which is easy to forget
    // because it never reaches the log — but still carries `v`.
    expect(Object.keys(RUN_EVENT_VERSIONS)).toHaveLength(22)
    expect(RUN_EVENT_VERSIONS[MODEL_OUTPUT_DELTA]).toBe(1)
  })

  it('holds a positive integer for every type', () => {
    // Not "every version is 1" any more. `context.assembled` is at 3: v2 added
    // the system prompt text, v3 made restated fields one shape and recorded
    // the offered tools.
    const versions = Object.values(RUN_EVENT_VERSIONS)
    expect(versions.every((version) => Number.isInteger(version) && version >= 1)).toBe(true)
    expect(RUN_EVENT_VERSIONS[CONTEXT_ASSEMBLED]).toBe(4)
  })
})
