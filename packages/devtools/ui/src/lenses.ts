/**
 * Lenses: quick ways to pick out one kind of work in the event stream.
 *
 * A lit lens does not remove rows. Everything stays where it was — the line
 * down the left still shows where each run begins and ends, and the folds on
 * the right still read the whole path. What a lens changes is which rows are
 * bright, and the arrow keys only stop on bright ones.
 *
 * Each lens has two settings. Narrow lights **one row per thing**, and it is
 * the row where the thing ended — the completion, or the failure — because
 * that is the row a reader is looking for. Where nothing ended it, the row
 * where it began lights instead, so a tool call nobody ever answered still
 * shows. Wide lights the whole family, so a single call's every row shows.
 *
 * Lenses add up. Turning on `tools` and `trouble` together lights every call
 * and every bad end, which is the common way to read a run that went wrong.
 */

/** Only the fields a lens reads — the same trick `folds.ts` plays with `FoldEvent`. */
export interface LensEvent {
  readonly type: string
  readonly runId?: string | undefined
  readonly toolCallId?: string | undefined
}

export type LensId = 'model' | 'tools' | 'messages' | 'shape' | 'trouble'

/** Matches an event type. */
type Test = (type: string) => boolean

export interface Lens {
  readonly id: LensId
  readonly label: string
  /** The row that closes the thing. This is the one that lights. */
  readonly ends: Test
  /** The row that opens it — lit only when nothing closed it. */
  readonly opens: Test
  /** Every row that belongs to the same work. */
  readonly wide: Test
  /**
   * What ties an opening row to its closing row. Undefined means the row
   * stands alone: it is the whole of its own thing, so there is nothing to
   * pair it with.
   */
  readonly key: (event: LensEvent) => string | undefined
}

const oneOf =
  (...types: readonly string[]): Test =>
  (type) =>
    types.includes(type)

const under =
  (...prefixes: readonly string[]): Test =>
  (type) =>
    prefixes.some((prefix) => type.startsWith(prefix))

const never: Test = () => false

const alone = (): undefined => undefined

/**
 * Anything that ended badly, read off the last word of the type. A build that
 * has never heard of `widget.call.failed` still lights it.
 *
 * A denial and a cancellation count here, though the diagnostics severity rule
 * files both as ordinary. That rule is deciding whether to wake somebody;
 * this one is helping a reader find where things left the happy path, and a
 * refused tool call is exactly that. A retry counts too. The request recovered,
 * and the waiting it recorded is exactly what a reader hunting a slow response
 * needs to find.
 */
const troubled: Test = (type) => {
  const last = type.slice(type.lastIndexOf('.') + 1)
  return (
    last === 'failed' ||
    last === 'expired' ||
    last === 'denied' ||
    last === 'cancelled' ||
    last === 'retried'
  )
}

/** A bad end, but only within one family — `model.`, `tool.`, `run.`. */
const troubledUnder =
  (...prefixes: readonly string[]): Test =>
  (type) =>
    troubled(type) && under(...prefixes)(type)

export const LENSES: readonly Lens[] = [
  {
    id: 'model',
    label: 'model',
    opens: oneOf('model.request.started'),
    // A retried attempt does not end the call. The same request is about to go
    // out again, and pairing it here would mispair every call after it.
    ends: (type) =>
      type === 'model.response.completed' ||
      (troubledUnder('model.')(type) && !type.endsWith('.retried')),
    // Assembling the context is part of making the call, so it widens with it.
    wide: under('model.', 'context.'),
    // Not the step: nothing says a step holds only one model call, and keying
    // on it would light just the last of them. A run makes its calls one after
    // another, so pairing them in order within the run is always right.
    key: (event) => event.runId,
  },
  {
    id: 'tools',
    label: 'tools',
    opens: oneOf('tool.call.requested'),
    ends: (type) => type === 'tool.call.completed' || troubledUnder('tool.')(type),
    wide: under('tool.'),
    key: (event) => event.toolCallId,
  },
  {
    id: 'messages',
    label: 'messages',
    // A message is an instant. There is no second row to wait for.
    opens: oneOf('message.appended'),
    ends: never,
    wide: under('message.'),
    key: alone,
  },
  {
    id: 'shape',
    label: 'shape',
    // Cutting a branch and moving the path are instants too; only a run has
    // two ends, so only a run gets a key.
    opens: oneOf('run.started', 'branch.created', 'path.moved'),
    ends: (type) => type === 'run.completed' || troubledUnder('run.')(type),
    wide: under('run.', 'step.', 'branch.', 'path.'),
    key: (event) => (event.type.startsWith('run.') ? event.runId : undefined),
  },
  {
    id: 'trouble',
    label: 'trouble',
    opens: never,
    ends: troubled,
    wide: troubled,
    key: alone,
  },
]

/**
 * The rows one lens lights, whether or not it is switched on.
 *
 * Widened, that is every row of the family. Narrowed, it is one row per thing:
 * the walk holds the openings nobody has closed yet, keyed by whatever ties a
 * pair together, and each closing row takes the oldest opening off its own
 * queue. A closing row always lights — an ending whose beginning was never
 * recorded is still an ending. Whatever is left waiting at the end lights too,
 * because nothing closed it.
 */
function litFor<E extends LensEvent>(
  events: readonly E[],
  lens: Lens,
  wide: boolean,
): ReadonlySet<E> {
  const lit = new Set<E>()
  if (wide) {
    for (const event of events) {
      if (lens.wide(event.type)) lit.add(event)
    }
    return lit
  }

  const waiting = new Map<string, E[]>()
  for (const event of events) {
    const key = lens.key(event)
    if (lens.ends(event.type)) {
      lit.add(event)
      if (key !== undefined) waiting.get(key)?.shift()
      continue
    }
    if (!lens.opens(event.type)) continue
    // No key means nothing will ever close it, so it lights where it stands.
    if (key === undefined) {
      lit.add(event)
      continue
    }
    const queue = waiting.get(key)
    if (queue === undefined) waiting.set(key, [event])
    else queue.push(event)
  }

  for (const queue of waiting.values()) {
    for (const event of queue) lit.add(event)
  }
  return lit
}

/**
 * Which rows stay bright. With no lens lit there is nothing to pick out, so
 * every row does.
 */
export function litRows<E extends LensEvent>(
  events: readonly E[],
  on: ReadonlySet<LensId>,
  wide: boolean,
): (event: E) => boolean {
  if (on.size === 0) return () => true
  const lit = new Set<E>()
  for (const lens of LENSES) {
    if (!on.has(lens.id)) continue
    for (const event of litFor(events, lens, wide)) lit.add(event)
  }
  return (event) => lit.has(event)
}

/**
 * How many rows each lens would light, whether it is lit or not — so a lens
 * with nothing to show says so before it is pressed.
 */
export function lensCounts(
  events: readonly LensEvent[],
  wide: boolean,
): Readonly<Record<LensId, number>> {
  const counts: Record<LensId, number> = { model: 0, tools: 0, messages: 0, shape: 0, trouble: 0 }
  for (const lens of LENSES) {
    counts[lens.id] = litFor(events, lens, wide).size
  }
  return counts
}
