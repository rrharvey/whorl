import { runId, traceId } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { hashTrace, SAMPLE_ALL, sampleRate, tracePosition } from './sample.js'

describe('hashTrace', () => {
  /**
   * Pinned values, not a self-consistency check.
   *
   * Every process has to reach the same decision about the same trace, and a
   * test that only compares the hash to itself passes while the hash quietly
   * changes between versions. Two processes disagreeing about one trace looks
   * like a dropped event rather than a version skew, so the numbers are written
   * down and a change to them has to be deliberate.
   */
  it('is the same on every machine and in every version', () => {
    expect(hashTrace('trace_1')).toBe(2_484_259_916)
    expect(hashTrace('trace_2')).toBe(2_149_759_661)
    expect(hashTrace('trace_a')).toBe(3_695_250_014)
    expect(hashTrace('trace_kept')).toBe(2_279_779_887)
    expect(hashTrace('')).toBe(3_770_332_432)
  })

  it('places a trace in [0, 1)', () => {
    expect(tracePosition('trace_a')).toBeCloseTo(0.860_367, 6)
    expect(tracePosition('trace_kept')).toBeCloseTo(0.530_803, 6)
  })
})

describe('sampleRate', () => {
  it('keeps everything at 1 and nothing at 0', () => {
    const all = sampleRate(1)
    const none = sampleRate(0)
    expect(all(traceId('trace_1'))).toBe(true)
    expect(none(traceId('trace_1'))).toBe(false)
  })

  it('keeps a trace below the rate and drops one above it', () => {
    // `trace_kept` sits at 0.531 and `trace_drop` at 0.849.
    const sample = sampleRate(0.7)
    expect(sample(traceId('trace_kept'))).toBe(true)
    expect(sample(traceId('trace_drop'))).toBe(false)
  })

  it('gives the same answer every time it is asked', () => {
    const sample = sampleRate(0.5)
    const first = sample(traceId('trace_a'))
    for (let attempt = 0; attempt < 100; attempt += 1) {
      expect(sample(traceId('trace_a'))).toBe(first)
    }
  })

  /**
   * The rate has to mean what it says on ids the host chose, not only on ids
   * that happen to look random. A counter and a shared timestamp with a short
   * suffix are both ordinary ways to name a trace, and both put nearly all
   * their variation at the end of the string.
   *
   * Without the mixing step in `hashTrace` the first of these keeps 0.188 for a
   * requested 0.25. That is the regression this pins.
   */
  it.each([
    ['a counter', (index: number) => `trace_${index}`],
    ['a shared prefix with a short suffix', (index: number) => `01K2Q8ZC4M-${index}`],
    ['a hex id', (index: number) => (index * 2_654_435_761).toString(16).padStart(16, '0')],
  ])('keeps the fraction asked for when a trace id is %s', (_name, name) => {
    for (const rate of [0.1, 0.25, 0.5]) {
      const sample = sampleRate(rate)
      let kept = 0
      const total = 5000
      for (let index = 0; index < total; index += 1) {
        if (sample(traceId(name(index)))) kept += 1
      }
      // Three standard errors at n=5000 is under 0.022 at every rate here, so
      // the window is wide enough never to flake and tight enough to catch a
      // hash that clumps.
      expect(Math.abs(kept / total - rate)).toBeLessThan(0.03)
    }
  })
})

describe('sampling a tree of runs', () => {
  /**
   * The argument that ruled out keying on `runId`. A compaction is a real run
   * with its own id and its own stream, and it inherits its parent's trace — so
   * one decision covers the parent and everything it spawned.
   */
  it('keeps a sub-run whenever it keeps its parent', () => {
    // What the envelope looks like for a run and the compaction it spawned:
    // different `runId`, the same `traceId`.
    const parent = { runId: runId('run_parent'), traceId: traceId('trace_drop') }
    const child = {
      runId: runId('run_child'),
      parentRunId: parent.runId,
      traceId: parent.traceId,
    }

    for (const rate of [0.1, 0.5, 0.9, 0.95]) {
      const sample = sampleRate(rate)
      expect(sample(child.traceId)).toBe(sample(parent.traceId))
    }
  })

  it('would have split them if the key were the run', () => {
    // Not a property of the code — a demonstration of what the rejected design
    // does, so the reason for the choice stays visible if someone revisits it.
    const sample = sampleRate(0.7)
    expect(sample(traceId('trace_kept'))).not.toBe(sample(traceId('trace_drop')))
  })
})

describe('SAMPLE_ALL', () => {
  it('keeps every trace', () => {
    expect(SAMPLE_ALL(traceId('trace_drop'))).toBe(true)
  })
})
