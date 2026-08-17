/**
 * Lenses: quick ways to pick out one kind of work in the event stream.
 *
 * A lit lens does not remove rows. Everything stays where it was — the line
 * down the left still shows where each run begins and ends, and the folds on
 * the right still read the whole path. What a lens changes is which rows are
 * bright, and the arrow keys only stop on bright ones.
 *
 * Each lens has two settings. Narrow lights **one row per thing**, and it is
 * always the row where the thing starts, because that row always exists: a
 * tool call that nobody ever answered still has a `tool.call.requested`, and a
 * lens that lit only endings would hide exactly the calls worth finding. Wide
 * lights the whole family instead, so a single call's every step shows.
 *
 * Lenses add up. Turning on `tools` and `trouble` together lights every call
 * and every bad end, which is the common way to read a run that went wrong.
 */

export type LensId = 'model' | 'tools' | 'messages' | 'shape' | 'trouble'

/** Matches an event type. */
type Test = (type: string) => boolean

export interface Lens {
  readonly id: LensId
  readonly label: string
  /** One row per thing — the row where it starts. */
  readonly narrow: Test
  /** Every row that belongs to the same work. */
  readonly wide: Test
}

const oneOf =
  (...types: readonly string[]): Test =>
  (type) =>
    types.includes(type)

const under =
  (...prefixes: readonly string[]): Test =>
  (type) =>
    prefixes.some((prefix) => type.startsWith(prefix))

/**
 * Anything that ended badly, read off the last word of the type. A build that
 * has never heard of `widget.call.failed` still lights it.
 *
 * A denial and a cancellation count here, though the diagnostics severity rule
 * files both as ordinary. That rule is deciding whether to wake somebody;
 * this one is helping a reader find where things left the happy path, and a
 * refused tool call is exactly that.
 */
const troubled: Test = (type) => {
  const last = type.slice(type.lastIndexOf('.') + 1)
  return last === 'failed' || last === 'expired' || last === 'denied' || last === 'cancelled'
}

export const LENSES: readonly Lens[] = [
  {
    id: 'model',
    label: 'model',
    narrow: oneOf('model.request.started'),
    // Assembling the context is part of making the call, so it widens with it.
    wide: under('model.', 'context.'),
  },
  {
    id: 'tools',
    label: 'tools',
    narrow: oneOf('tool.call.requested'),
    wide: under('tool.'),
  },
  {
    id: 'messages',
    label: 'messages',
    narrow: oneOf('message.appended'),
    wide: under('message.'),
  },
  {
    id: 'shape',
    label: 'shape',
    narrow: oneOf('run.started', 'branch.created', 'path.moved'),
    wide: under('run.', 'step.', 'branch.', 'path.'),
  },
  {
    id: 'trouble',
    label: 'trouble',
    narrow: troubled,
    wide: troubled,
  },
]

/**
 * Which rows stay bright. With no lens lit there is nothing to pick out, so
 * every row does.
 */
export function lensTest(on: ReadonlySet<LensId>, wide: boolean): Test {
  if (on.size === 0) return () => true
  const lit = LENSES.filter((lens) => on.has(lens.id))
  return (type) => lit.some((lens) => (wide ? lens.wide(type) : lens.narrow(type)))
}

/**
 * How many rows each lens would light, whether it is lit or not — so a lens
 * with nothing to show says so before it is pressed.
 */
export function lensCounts(
  types: Iterable<string>,
  wide: boolean,
): Readonly<Record<LensId, number>> {
  const counts: Record<LensId, number> = { model: 0, tools: 0, messages: 0, shape: 0, trouble: 0 }
  for (const type of types) {
    for (const lens of LENSES) {
      if (wide ? lens.wide(type) : lens.narrow(type)) counts[lens.id] += 1
    }
  }
  return counts
}
