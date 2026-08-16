/**
 * The line drawn down the left of the event stream: where a run opens, where
 * each of its steps opens, and where it ends. Every event a run owns sits
 * together in the stream, so one unbroken line covers it.
 *
 * Rows outside any run — what a person did — get no line, which is what makes
 * them stand out.
 */

import { stepApplies, type RunNumber } from './event-detail.js'

/** What a row needs to say about itself for the line to be drawn. */
export interface SpineRow {
  readonly type: string
  /** The run that owns the row, whether it wrote it or caused it. */
  readonly runId?: string | undefined
  readonly stepIndex?: number | undefined
}

/**
 * How the line looks on one row.
 *
 * `open` starts it, `mid` carries it, `tick` carries it and marks a new step,
 * `close` ends it, `solo` is a run with a single row, and `none` means the row
 * is outside every run.
 */
export interface SpineMark {
  readonly shape: 'none' | 'open' | 'mid' | 'tick' | 'close' | 'solo'
  /** Written once, on the row where the run opens. */
  readonly runLabel?: string
  /** Written on the row where a step opens, and only when the run had several. */
  readonly stepLabel?: string
}

const NONE: SpineMark = { shape: 'none' }

/**
 * One mark per row. A row that is not an event — a fork chooser — passes as
 * `undefined` and breaks the line, since nothing after it is the same run.
 */
export function markSpine(
  rows: readonly (SpineRow | undefined)[],
  runs: ReadonlyMap<string, RunNumber>,
): SpineMark[] {
  const owners = rows.map((row) => (row === undefined ? undefined : row.runId))
  const marks: SpineMark[] = []
  // The step the run is on. Plenty of rows say nothing about steps — a message
  // the run wrote, its own status changes — and those stay on the step in
  // force rather than ending it.
  let onStep: number | undefined

  for (const [index, row] of rows.entries()) {
    const owner = owners[index]
    if (row === undefined || owner === undefined) {
      marks.push(NONE)
      onStep = undefined
      continue
    }

    const opens = owners[index - 1] !== owner
    const closes = owners[index + 1] !== owner
    if (opens) onStep = undefined

    const run = runs.get(owner)
    const runLabel = run === undefined ? owner : `run ${run.sequence}`
    // A step is only worth marking when the run made more than one model call.
    const starts =
      run !== undefined &&
      run.modelCalls > 1 &&
      row.stepIndex !== undefined &&
      stepApplies(row.type) &&
      row.stepIndex !== onStep
    if (row.stepIndex !== undefined && stepApplies(row.type)) onStep = row.stepIndex

    const step = starts ? `s${row.stepIndex}` : undefined
    marks.push({
      shape: opens && closes ? 'solo' : opens ? 'open' : closes ? 'close' : starts ? 'tick' : 'mid',
      ...(opens ? { runLabel } : {}),
      ...(step === undefined || opens ? {} : { stepLabel: step }),
    })
  }
  return marks
}
