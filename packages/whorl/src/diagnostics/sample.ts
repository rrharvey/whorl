/**
 * Which traces are kept.
 *
 * The decision is a pure function of `traceId`, so two processes reach the same
 * answer about the same trace without talking to each other and without
 * anything being recorded. That is the whole reason diagnostics needs no new
 * permanent field: recording the decision — a `sampled` flag on `run.started`,
 * say — would have put a permanent field on a permanent event for the benefit
 * of a short-retention best-effort sink.
 *
 * **Not `runId`.** Conversation-scoped events do not have one, so an expiry or
 * a deletion mark would have no key to hash. And a sub-run has its own, so
 * hashing it flips a separate coin for every compaction and every judge —
 * keeping a run and dropping the summarization it asked for, which is the
 * half-kept trace sampling exists to avoid. A sub-run inherits its parent's
 * `traceId`, so one flip covers a whole tree of runs.
 */

import type { TraceId } from '../events/index.js'

/**
 * Whether this trace is kept.
 *
 * @stable
 */
export type Sampler = (traceId: TraceId) => boolean

/**
 * Keeps everything.
 *
 * @internal
 */
export const SAMPLE_ALL: Sampler = () => true

/**
 * FNV-1a, 32-bit, with a mixing step on the end. Written out rather than
 * imported.
 *
 * Every process has to agree, so the hash must give the same answer on every
 * machine and in every version. A dependency that could change its output in a
 * point release would break that agreement quietly — two processes disagreeing
 * about one trace looks like a dropped event, not like a version skew.
 *
 * It is not a security boundary and does not need to be. Nothing is protected
 * by a trace being unpredictable, and a cheap hash matters because this runs
 * per event rather than per trace: caching decisions would mean holding a map
 * of every trace seen and deciding when to forget one, which is more machinery
 * than the multiply it saves.
 *
 * **The mixing step is not decoration.** FNV-1a on its own spreads random input
 * evenly and structured input badly: ids that share a prefix and differ near
 * the end — which is what a counter, a timestamp with a suffix, or an id built
 * from a template all look like — come out clumped, and a host asking to keep
 * a quarter of its traces gets a fifth. Trace ids come from the host, so their
 * shape is not ours to assume. Five more operations buy a rate that means what
 * it says whatever the host names its traces.
 *
 * @internal
 */
export function hashTrace(traceId: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < traceId.length; index += 1) {
    hash ^= traceId.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  // The murmur3 finalizer: shift-xor and multiply until every input bit can
  // reach every output bit.
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x21f0aaad)
  hash ^= hash >>> 15
  hash = Math.imul(hash, 0x735a2d97)
  hash ^= hash >>> 15
  return hash >>> 0
}

/**
 * Where a trace falls in `[0, 1)`. Keeping rate `r` means keeping this below `r`.
 *
 * @internal
 */
export function tracePosition(traceId: string): number {
  return hashTrace(traceId) / 0x1_0000_0000
}

/**
 * Keeps `rate` of all traces, as a fraction from 0 to 1.
 *
 * The default elsewhere is to keep everything, because the two ways of being
 * wrong are not symmetric: too high costs money quietly, and too low costs an
 * incident loudly.
 *
 * @advanced
 */
export function sampleRate(rate: number): Sampler {
  if (rate >= 1) return SAMPLE_ALL
  if (rate <= 0) return () => false
  return (traceId) => tracePosition(traceId) < rate
}
