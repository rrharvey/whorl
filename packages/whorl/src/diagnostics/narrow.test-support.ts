/**
 * Narrowing a record for a test, by checking rather than by asserting.
 *
 * A test that says `records[0] as TraceRecord` passes for the wrong reason when
 * the record turns out to be a fault: the fields it reads come back
 * `undefined`, and the assertion that was meant to catch that is the thing that
 * hid it. These throw instead, naming what actually arrived.
 *
 * Named `.test-support.ts` so it is neither collected as a test nor built into
 * `dist`.
 */

import type { DeltaRecord, DiagnosticRecord, FaultRecord, TraceRecord } from './record.js'

function at(records: readonly DiagnosticRecord[], index: number): DiagnosticRecord {
  const record = records[index]
  if (record === undefined) {
    throw new Error(`wanted a record at ${index}, and there are only ${records.length}`)
  }
  return record
}

export function traceAt(records: readonly DiagnosticRecord[], index: number): TraceRecord {
  const record = at(records, index)
  if (record.kind !== 'trace') throw new Error(`record ${index} is a ${record.kind}, not a trace`)
  return record
}

export function faultAt(records: readonly DiagnosticRecord[], index: number): FaultRecord {
  const record = at(records, index)
  if (record.kind !== 'fault') throw new Error(`record ${index} is a ${record.kind}, not a fault`)
  return record
}

export function deltaAt(records: readonly DiagnosticRecord[], index: number): DeltaRecord {
  const record = at(records, index)
  if (record.kind !== 'delta') throw new Error(`record ${index} is a ${record.kind}, not a delta`)
  return record
}
