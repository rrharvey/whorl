/**
 * Sending transient events to more than one place.
 *
 * `RunWriterOptions.sink` is one sink, and a host that wants both a client and
 * diagnostics needs two. Growing the field to a list looks like the smaller
 * change and is not: the run writer swallows what a sink throws, so a list
 * would make the writer answer "one of them threw, do the rest still run",
 * which is composition logic living in the wrong place. This answers it once.
 *
 * **The tee is also where a swallowed sink throw stops being invisible.** The
 * run writer catches a sink's error and drops it, because a sink taking a model
 * call down with it would be worse. A tee in that slot catches it first and
 * reports it as a fault, so the case the run writer handles correctly is no
 * longer the case nobody hears about.
 *
 * Diagnostics subscribes here rather than at the delta bus in `packages/http`.
 * That bus is fan-out to connected clients, keyed by conversation; diagnostics
 * is not a client, and it has to work in a process with no HTTP host at all.
 */

import type { TransientRunEvent, TransientSink } from '../run/index.js'
import { TOOL_PROGRESS } from '../run/index.js'
import { messageOf } from './fault.js'
import type { DeltaRecord } from './record.js'
import type { Sampler } from './sample.js'
import { SAMPLE_ALL } from './sample.js'
import type { DiagnosticSink } from './sink.js'
import { NO_DIAGNOSTICS } from './sink.js'

/**
 * Where to report a sink that throws.
 *
 * @stable
 */
export interface TeeOptions {
  /** Told when one of the sinks throws. Defaults to dropping it, as the run writer does. */
  readonly diagnostics?: DiagnosticSink
}

/**
 * One sink that feeds several.
 *
 * Every sink is called even when an earlier one threw, which is the answer a
 * list on the writer would have had to pick. A sink that throws does not stop
 * its siblings, and does not stop the run.
 *
 * @stable
 */
export function tee(sinks: readonly TransientSink[], options: TeeOptions = {}): TransientSink {
  const diagnostics = options.diagnostics ?? NO_DIAGNOSTICS
  return (event) => {
    for (const sink of sinks) {
      try {
        sink(event)
      } catch (error) {
        diagnostics.emit({
          kind: 'fault',
          at: event.ts,
          severity: 'error',
          traceId: event.traceId,
          detail: { kind: 'sink-threw', message: messageOf(error) },
          error,
        })
      }
    }
  }
}

/**
 * The diagnostics sink streamed deltas go to, and the sampler that picks which traces are kept.
 *
 * @stable
 */
export interface DeltaSinkOptions {
  readonly sink: DiagnosticSink
  /** Defaults to keeping every trace. */
  readonly sample?: Sampler
  /** Injectable so a test gets fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * A transient sink that reports deltas and tool progress to diagnostics.
 *
 * The text never comes through — a delta's value here is that it arrived and
 * when, and the durable event that follows restates what it said. Keeping every
 * token would make deltas the largest thing diagnostics produces by a wide
 * margin, for the part of them that is already written down elsewhere.
 *
 * @stable
 */
export function deltaSink(options: DeltaSinkOptions): TransientSink {
  const sample = options.sample ?? SAMPLE_ALL
  const now = options.now ?? Date.now
  return (event: TransientRunEvent) => {
    if (!sample(event.traceId)) return
    const { index, length } = measure(event)
    const record: DeltaRecord = {
      kind: 'delta',
      type: event.type,
      eventId: event.id,
      traceId: event.traceId,
      ts: event.ts,
      tenantId: event.tenantId,
      conversationId: event.conversationId,
      ...(event.runId === undefined ? {} : { runId: event.runId }),
      ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
      ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
      deltaIndex: index,
      length,
      at: now(),
      severity: 'info',
    }
    options.sink.emit(record)
  }
}

/** Where the event falls in its own count, and how many characters it carried. */
function measure(event: TransientRunEvent): { readonly index: number; readonly length: number } {
  return event.type === TOOL_PROGRESS
    ? { index: event.payload.index, length: JSON.stringify(event.payload.data).length }
    : { index: event.payload.deltaIndex, length: event.payload.text.length }
}
