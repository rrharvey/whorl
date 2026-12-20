/**
 * Where diagnostics goes, and the guarantee it does not make.
 *
 * The framework decides what is worth reporting; the host decides where it
 * lands. That is the same split metrics takes, one level up, and for the same
 * reason: which events form a trace and how a fault is described is framework
 * logic, and the wire format is not the framework's business.
 *
 * **Best effort is in the type, not in a comment.** `emit` returns nothing, so
 * there is nothing to await, so no destination can ever hold up a run. A sink
 * that could be awaited is a sink that will one day be slow while something
 * important waits on it, and the only reliable way to prevent that is to give
 * the caller nothing to wait on.
 *
 * Diagnostics keeps no store, so retention belongs entirely to the destination.
 * One consequence has to be said out loud: a deletion cascade destroys events,
 * content, and blobs, and it has no reach into a host's tracing service. What
 * keeps that promise is that nothing here carries content, plus whatever
 * retention the host sets.
 */

import type { DiagnosticRecord } from './record.js'

/**
 * Where diagnostic records go. The host supplies it.
 *
 * @stable
 */
export interface DiagnosticSink {
  /** Never awaited, allowed to drop everything, and must not throw — see {@link safeSink}. */
  emit(record: DiagnosticRecord): void
}

/**
 * Discards everything. The default wherever a sink is optional.
 *
 * @stable
 */
export const NO_DIAGNOSTICS: DiagnosticSink = { emit: () => {} }

/**
 * Wraps a sink so a throw cannot escape into whatever was reporting.
 *
 * Every caller in this package is somewhere a throw would do real damage: a
 * hub delivery callback, a transient sink, a fault report that is itself
 * running inside a catch. The wrapper is applied once at the edge rather than
 * asking each of them to remember.
 *
 * A sink that throws while reporting a fault has nowhere left to report to, so
 * the error is dropped rather than chased.
 *
 * @stable
 */
export function safeSink(sink: DiagnosticSink): DiagnosticSink {
  return {
    emit(record) {
      try {
        sink.emit(record)
      } catch {
        // A broken destination must not take down what it was watching.
      }
    },
  }
}

/**
 * Sends everything to a callback, which is usually a host's logger.
 *
 * This is the line between diagnostics and logging: faults are diagnostics'
 * input, and a logger is one possible destination. The framework still does not
 * own a logger, because it never writes to one.
 *
 * @stable
 */
export function callbackSink(write: (record: DiagnosticRecord) => void): DiagnosticSink {
  return safeSink({ emit: write })
}

/**
 * Collects records in memory. For tests, and for a short-lived process.
 *
 * @stable
 */
export class MemoryDiagnosticSink implements DiagnosticSink {
  readonly records: DiagnosticRecord[] = []

  emit(record: DiagnosticRecord): void {
    this.records.push(record)
  }

  /** Just the faults, which is what a test usually wants to assert on. */
  faults(): readonly DiagnosticRecord[] {
    return this.records.filter((record) => record.kind === 'fault')
  }
}
