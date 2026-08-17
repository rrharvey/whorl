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

/** What begins on a row, on the rows where something does. */
export interface SpineOpen {
  readonly kind: 'run' | 'step'
  /**
   * The number to draw beside the mark — which run, or which step of it.
   * Empty for a run the listing has no number for, since its id is too long
   * to fit and the words carry it instead.
   */
  readonly mark: string
  /** The same thing said in full, for a tooltip and for a reader that hears it. */
  readonly words: string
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
  /**
   * Set once where a run opens, and again wherever one of its steps opens —
   * and only when the run had several steps to tell apart.
   */
  readonly opens?: SpineOpen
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
    // A step is only worth marking when the run made more than one model call.
    const starts =
      run !== undefined &&
      run.modelCalls > 1 &&
      row.stepIndex !== undefined &&
      stepApplies(row.type) &&
      row.stepIndex !== onStep
    if (row.stepIndex !== undefined && stepApplies(row.type)) onStep = row.stepIndex

    // The run wins on the row it opens on: the step it begins with is not a
    // step the reader has to be told apart from anything yet.
    const step = starts ? row.stepIndex : undefined
    const began: SpineOpen | undefined = opens
      ? {
          kind: 'run',
          mark: run === undefined ? '' : String(run.sequence),
          words: run === undefined ? owner : `run ${run.sequence}`,
        }
      : step === undefined
        ? undefined
        : { kind: 'step', mark: String(step), words: `step ${step}` }

    marks.push({
      shape: opens && closes ? 'solo' : opens ? 'open' : closes ? 'close' : starts ? 'tick' : 'mid',
      ...(began === undefined ? {} : { opens: began }),
    })
  }
  return marks
}
