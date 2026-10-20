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
   * Which lane `shape` is drawn in. A run another run set going (a judge, a
   * tool's own model call) is drawn one lane in from the run that started it,
   * and so on down. Left out for the outermost lane.
   */
  readonly lane?: number
  /**
   * The outer lanes whose run is still going behind this row, so the line of a
   * run carries on past the rows of a run inside it. Left out when there are none.
   */
  readonly through?: readonly number[]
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
 *
 * Rows of different runs are interleaved in the stream, because a run inside
 * another happens in the middle of it. So a run opens once, on its first row,
 * and closes once, on its last, whatever is written between them.
 */
export function markSpine(
  rows: readonly (SpineRow | undefined)[],
  runs: ReadonlyMap<string, RunNumber>,
): SpineMark[] {
  const marks: SpineMark[] = rows.map(() => NONE)
  let from = 0
  for (const [index, row] of [...rows, undefined].entries()) {
    if (row !== undefined) continue
    markStretch(rows, from, index, runs, marks)
    from = index + 1
  }
  return marks
}

/** The rows from `from` up to `to`, with no break among them. */
function markStretch(
  rows: readonly (SpineRow | undefined)[],
  from: number,
  to: number,
  runs: ReadonlyMap<string, RunNumber>,
  marks: SpineMark[],
): void {
  const first = new Map<string, number>()
  const last = new Map<string, number>()
  for (let index = from; index < to; index += 1) {
    const owner = rows[index]?.runId
    if (owner === undefined) continue
    if (!first.has(owner)) first.set(owner, index)
    last.set(owner, index)
  }

  // The runs above this one that have rows here, outermost first. A parent
  // the stretch never shows leaves its child as the outermost.
  const above = (owner: string): string[] => {
    const chain: string[] = []
    let parent = runs.get(owner)?.parentRunId
    while (parent !== undefined && first.has(parent) && !chain.includes(parent)) {
      chain.unshift(parent)
      parent = runs.get(parent)?.parentRunId
    }
    return chain
  }

  // The step each run is on. Many rows say nothing about steps, such as a message
  // the run wrote or its own status changes. Those rows stay on the step in force
  // and do not end it.
  const onStep = new Map<string, number>()

  for (let index = from; index < to; index += 1) {
    const row = rows[index]
    const owner = row?.runId
    if (row === undefined || owner === undefined) continue

    const opens = first.get(owner) === index
    const closes = last.get(owner) === index
    const run = runs.get(owner)
    // A step is only worth marking when the run made more than one model call.
    const stepped = row.stepIndex !== undefined && stepApplies(row.type)
    const starts =
      run !== undefined && run.modelCalls > 1 && stepped && row.stepIndex !== onStep.get(owner)
    if (stepped && row.stepIndex !== undefined) onStep.set(owner, row.stepIndex)

    const outer = above(owner)
    const through = outer.flatMap((id, lane) =>
      (first.get(id) ?? index) < index && index < (last.get(id) ?? index) ? [lane] : [],
    )
    const parent = outer.at(-1)
    const parentRun = parent === undefined ? undefined : runs.get(parent)

    // The run wins on the row it opens on: the step it begins with is not a
    // step the reader has to be told apart from anything yet.
    const step = starts ? row.stepIndex : undefined
    const began: SpineOpen | undefined = opens
      ? {
          kind: 'run',
          mark: run === undefined ? '' : String(run.sequence),
          words:
            run === undefined
              ? owner
              : `run ${run.sequence}${parentRun === undefined ? '' : `, inside run ${parentRun.sequence}`}`,
        }
      : step === undefined
        ? undefined
        : { kind: 'step', mark: String(step), words: `step ${step}` }

    marks[index] = {
      shape: opens && closes ? 'solo' : opens ? 'open' : closes ? 'close' : starts ? 'tick' : 'mid',
      ...(outer.length === 0 ? {} : { lane: outer.length }),
      ...(through.length === 0 ? {} : { through }),
      ...(began === undefined ? {} : { opens: began }),
    }
  }
}
