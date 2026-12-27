/**
 * Filters over the event stream: show one kind of event and hide the rest.
 *
 * A filter shows every event of its kind, so a tool call keeps each of its
 * rows. Filters add up. Turning on `tools` and `problems` together shows every
 * tool event and everything that went wrong. With none on, every event shows.
 */

/** Only the fields a filter reads. */
export interface LensEvent {
  readonly type: string
  readonly payload?: unknown
}

/** The names a saved link carries, so they stay as they are whatever a filter is called on screen. */
export type LensId = 'model' | 'tools' | 'messages' | 'shape' | 'trouble'

export interface Lens {
  readonly id: LensId
  readonly label: string
  /** What the filter shows, for the hover. */
  readonly hint: string
  readonly shows: (event: LensEvent) => boolean
}

const under =
  (...prefixes: readonly string[]) =>
  (event: LensEvent): boolean =>
    prefixes.some((prefix) => event.type.startsWith(prefix))

/** The last words of a type that say something went wrong or left the usual path. */
const TROUBLED = new Set(['failed', 'expired', 'denied', 'cancelled', 'retried', 'abandoned'])

/**
 * Anything that went wrong. The last word of the type says so for most events,
 * which also catches a type this build has never heard of. A tool can answer
 * with an error, and a guardrail can turn a reply down. Those two say it in
 * their payload.
 */
function troubled(event: LensEvent): boolean {
  if (TROUBLED.has(event.type.slice(event.type.lastIndexOf('.') + 1))) return true
  const payload = event.payload
  if (typeof payload !== 'object' || payload === null) return false
  if (event.type === 'tool.call.completed') return 'isError' in payload && payload.isError === true
  if (event.type === 'guardrail.evaluated')
    return 'verdict' in payload && payload.verdict !== 'allow'
  return false
}

export const LENSES: readonly Lens[] = [
  {
    id: 'model',
    label: 'model',
    hint: 'Each request to the model: how it was built, when it went out and what came back.',
    shows: under('model.', 'context.'),
  },
  { id: 'tools', label: 'tools', hint: 'Every event of every tool call.', shows: under('tool.') },
  {
    id: 'messages',
    label: 'messages',
    hint: 'Each message that joined the conversation.',
    shows: under('message.'),
  },
  {
    id: 'shape',
    label: 'branches',
    hint: 'Where the conversation split, or went on from another message.',
    shows: under('branch.', 'path.'),
  },
  {
    id: 'trouble',
    label: 'problems',
    hint: 'What failed, was refused, was cancelled, timed out or was sent again.',
    shows: troubled,
  },
]

/** Whether an event shows under the filters that are on. With none on, every event does. */
export function lensShows(on: ReadonlySet<LensId>): (event: LensEvent) => boolean {
  const asked = LENSES.filter((lens) => on.has(lens.id))
  return (event) => asked.length === 0 || asked.some((lens) => lens.shows(event))
}

/** How many events each filter would show, so one with nothing to show says so before it is pressed. */
export function lensCounts(events: readonly LensEvent[]): Readonly<Record<LensId, number>> {
  const counts: Record<LensId, number> = { model: 0, tools: 0, messages: 0, shape: 0, trouble: 0 }
  for (const lens of LENSES) counts[lens.id] = events.filter(lens.shows).length
  return counts
}
