/**
 * Where a place in a conversation is named: which event or which thing is
 * open, which way was taken at each split, and which lenses are lit. It rides in the URL so a
 * reload lands back where it was and a link points at one row rather than at
 * the top of a stream.
 *
 * An event is named by its place in its own stream — `seq`, plus the run that
 * wrote it — never by how far down the list it sits, because choosing a
 * different way at a split rebuilds the list and every position in it.
 */
/**
 * A thing named the way the chat names it. The
 * same shape as `Thing` in `chat.ts`, restated here so this file stays free of
 * everything but the URL.
 */
export type PlaceThing =
  | { readonly kind: 'message'; readonly nodeId: string }
  | { readonly kind: 'tool'; readonly toolCallId: string }
  | { readonly kind: 'call'; readonly runId: string; readonly stepIndex: number }
  | { readonly kind: 'run'; readonly runId: string }
  | { readonly kind: 'conversation' }

export interface Place {
  /** The event the reader has open. */
  readonly at?: { readonly seq: number; readonly runId?: string }
  /** The way forward the cursor stands on, when it is inside a split. */
  readonly option?: { readonly atNodeId: string; readonly nodeId: string }
  /** Which way was taken at each split, as node id to node id. */
  readonly picks: ReadonlyMap<string, string>
  /** The lit lenses, by name. Checked against the real ones by whoever reads them. */
  readonly lenses: readonly string[]
  readonly wide: boolean
  /**
   * The screen is on the event stream. Absent means the chat, which is where a
   * conversation opens.
   */
  readonly events?: boolean
  /**
   * The inspector row in focus, by its outline id. Opening the page opens the
   * path to it. Checked against the outline by whoever reads it.
   */
  readonly row?: string
  /**
   * A thing named the way the chat names it. A message opens in place in the
   * chat. A link written before the inspector was one outline names a model
   * call, tool call, run or the conversation here, and lands on its row.
   */
  readonly thing?: PlaceThing
  /** The inspector has the full width. */
  readonly max?: boolean
}

export type Route =
  | { readonly view: 'home' }
  | { readonly view: 'conversation'; readonly conversationId: string; readonly place?: Place }
  | { readonly view: 'health'; readonly conversationId: string }

/**
 * Parses a `location.hash` (leading `#` included or not) into a Route.
 * Hash routing isn't a stylistic choice here — `serveStatic` has no
 * history-API fallback, so a path-based route would 404 on refresh at
 * anything but `/`.
 */
export function parseRoute(hash: string): Route {
  const trimmed = hash.replace(/^#/, '')
  const split = trimmed.indexOf('?')
  const path = split < 0 ? trimmed : trimmed.slice(0, split)
  const query = split < 0 ? '' : trimmed.slice(split + 1)
  const segments = path.split('/').filter((segment) => segment.length > 0)

  if (segments.length === 0) return { view: 'home' }

  const [kind, rawConversationId, third] = segments
  if (kind === 'c' && rawConversationId !== undefined) {
    const conversationId = decodeURIComponent(rawConversationId)
    if (third === 'health') return { view: 'health', conversationId }
    const place = parsePlace(query)
    return { view: 'conversation', conversationId, ...(place === undefined ? {} : { place }) }
  }

  return { view: 'home' }
}

export function routeHref(route: Route): string {
  if (route.view === 'home') return '#/'
  if (route.view === 'conversation') {
    const query = placeQuery(route.place)
    return `#/c/${encodeURIComponent(route.conversationId)}${query === '' ? '' : `?${query}`}`
  }
  return `#/c/${encodeURIComponent(route.conversationId)}/health`
}

/**
 * `:` separates the halves of a pair and `,` separates pairs. Neither survives
 * `encodeURIComponent`, so an id holding one of them cannot be mistaken for a
 * separator.
 */
const pair = (left: string, right: string): string =>
  `${encodeURIComponent(left)}:${encodeURIComponent(right)}`

function splitPair(text: string): readonly [string, string] | undefined {
  const mark = text.indexOf(':')
  if (mark < 0) return undefined
  return [decodeURIComponent(text.slice(0, mark)), decodeURIComponent(text.slice(mark + 1))]
}

/**
 * The query, field by field, with every value left exactly as it was written.
 * `URLSearchParams` would decode them for us, and that is the one thing we
 * cannot have: an id holding a `:` would come back looking like a separator.
 */
function fields(query: string): ReadonlyMap<string, string> {
  const found = new Map<string, string>()
  for (const part of query.split('&')) {
    const mark = part.indexOf('=')
    if (mark > 0) found.set(part.slice(0, mark), part.slice(mark + 1))
  }
  return found
}

function parsePlace(query: string): Place | undefined {
  if (query === '') return undefined
  const params = fields(query)

  const picks = new Map<string, string>()
  for (const entry of (params.get('pick') ?? '').split(',')) {
    const found = entry === '' ? undefined : splitPair(entry)
    if (found !== undefined) picks.set(found[0], found[1])
  }

  const lenses = (params.get('lens') ?? '').split(',').filter((name) => name.length > 0)
  const place: Place = {
    ...readAt(params.get('at')),
    ...readOption(params.get('opt')),
    picks,
    lenses,
    wide: params.get('wide') === '1',
    ...(params.get('view') === 'events' ? { events: true } : {}),
    ...readThing(params.get('sel')),
    ...readRow(params.get('row')),
    ...(params.get('max') === '1' ? { max: true } : {}),
  }
  // A query that said nothing about any of this is no place at all.
  return place.at === undefined &&
    place.option === undefined &&
    picks.size === 0 &&
    lenses.length === 0 &&
    !place.wide &&
    place.events !== true &&
    place.thing === undefined &&
    place.row === undefined &&
    place.max !== true
    ? undefined
    : place
}

/**
 * The open thing, written as its kind and then its ids, with `:` between
 * them. Each id is encoded, so an id holding a `:` cannot pass for a
 * separator. A value that names no kind this build knows reads as nothing.
 */
function readThing(raw: string | undefined): Pick<Place, 'thing'> {
  if (raw === undefined || raw === '') return {}
  // The conversation is the one thing named by its kind alone.
  if (raw === 'conversation') return { thing: { kind: 'conversation' } }
  const [kind, first, second] = raw.split(':')
  if (first === undefined || first === '') return {}
  const id = decodeURIComponent(first)
  if (kind === 'message') return { thing: { kind, nodeId: id } }
  if (kind === 'tool') return { thing: { kind, toolCallId: id } }
  if (kind === 'run') return { thing: { kind, runId: id } }
  if (kind === 'call') {
    const stepIndex = Number(second)
    if (second === undefined || second === '' || !Number.isInteger(stepIndex) || stepIndex < 0) {
      return {}
    }
    return { thing: { kind, runId: id, stepIndex } }
  }
  return {}
}

function readRow(raw: string | undefined): Pick<Place, 'row'> {
  return raw === undefined || raw === '' ? {} : { row: decodeURIComponent(raw) }
}

function thingQuery(thing: PlaceThing): string {
  if (thing.kind === 'message') return `message:${encodeURIComponent(thing.nodeId)}`
  if (thing.kind === 'tool') return `tool:${encodeURIComponent(thing.toolCallId)}`
  if (thing.kind === 'run') return `run:${encodeURIComponent(thing.runId)}`
  if (thing.kind === 'conversation') return 'conversation'
  return `call:${encodeURIComponent(thing.runId)}:${thing.stepIndex}`
}

function readAt(raw: string | undefined): Pick<Place, 'at'> {
  if (raw === undefined || raw === '') return {}
  const mark = raw.indexOf(':')
  const seq = Number(mark < 0 ? raw : raw.slice(0, mark))
  if (!Number.isInteger(seq)) return {}
  const runId = mark < 0 ? undefined : decodeURIComponent(raw.slice(mark + 1))
  return { at: { seq, ...(runId === undefined ? {} : { runId }) } }
}

function readOption(raw: string | undefined): Pick<Place, 'option'> {
  const found = raw === undefined || raw === '' ? undefined : splitPair(raw)
  if (found === undefined) return {}
  return { option: { atNodeId: found[0], nodeId: found[1] } }
}

function placeQuery(place: Place | undefined): string {
  if (place === undefined) return ''
  const parts: string[] = []
  if (place.at !== undefined) {
    const { seq, runId } = place.at
    parts.push(`at=${runId === undefined ? seq : pair(String(seq), runId)}`)
  }
  if (place.option !== undefined) {
    parts.push(`opt=${pair(place.option.atNodeId, place.option.nodeId)}`)
  }
  if (place.picks.size > 0) {
    const picks = [...place.picks].map(([atNodeId, nodeId]) => pair(atNodeId, nodeId))
    parts.push(`pick=${picks.join(',')}`)
  }
  if (place.lenses.length > 0) parts.push(`lens=${place.lenses.join(',')}`)
  if (place.wide) parts.push('wide=1')
  if (place.events === true) parts.push('view=events')
  if (place.thing !== undefined) parts.push(`sel=${thingQuery(place.thing)}`)
  if (place.row !== undefined) parts.push(`row=${encodeURIComponent(place.row)}`)
  if (place.max === true) parts.push('max=1')
  return parts.join('&')
}
