/**
 * The conversation screen: the chat or the event stream on the left, and the
 * inspector on the right, always open.
 *
 * The chat shows messages, one line per tool call and one line per run. A
 * message opens in place. A tool line or a run line reveals its row in the
 * inspector, which shows the whole conversation as one outline of runs, model
 * calls and tool calls, with every total. The event stream shows every recorded event, and it is the
 * only level where a single event is selected. While one is, the inspector's
 * place shows that event.
 *
 * The stream is built here, outside both views, because everything reads it.
 * The chat is folded from it, the event list draws it, and the inspector
 * counts over the part of it that ends at the selection.
 */

import type { HostRecord } from '../../../dist/index.js'
import type {
  ConversationTimeline,
  ConversationTreeView,
  HealthReport,
  TimelineEvent,
} from '../../../dist/advanced.js'
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  Match,
  onCleanup,
  Show,
  Switch,
} from 'solid-js'
import type { Scope } from '../api.js'
import { fetchHealth, resumeRun } from '../api.js'
import { findReport, recordCost, recordsOf } from '../run-report.js'
import { Badge } from '../components/Badge.jsx'
import { BlobScope } from '../components/blob-scope.js'
import { Composer, DEVTOOLS_PRINCIPAL } from '../components/Composer.jsx'
import { partPreview } from '../components/ContentParts.jsx'
import { ConversationActions } from '../components/ConversationActions.jsx'
import { CopyButton } from '../components/CopyButton.jsx'
import { HealthStrip } from '../components/HealthStrip.jsx'
import { LensBar } from '../components/LensBar.jsx'
import {
  cursorStops,
  eventCursor,
  indexOfCursor,
  sameCursor,
  stepCursor,
  type Cursor,
} from '../cursor.js'
import { layoutStream, rowShows } from '../stream-layout.js'
import { LENSES, lensCounts, lensShows, type LensId } from '../lenses.js'
import { placeRecords } from '../host-rows.js'
import type { Place } from '../router.js'
import { routeHref } from '../router.js'
import { conversationAgent } from '../state.js'
import { buildChat, firstEventOf, type Thing } from '../chat.js'
import {
  buildOutline,
  currentRowId,
  openAllUnder,
  pathTo,
  recordRowId,
  rowOfThing,
  thingOfRow,
  visibleRows,
} from '../outline.js'
import { buildStream, type StreamNode } from '../stream.js'
import { BranchDetail } from './BranchDetail.jsx'
import { ChatView } from './ChatView.jsx'
import { EventDetail } from './EventDetail.jsx'
import { EventStream } from './EventStream.jsx'
import { HostRecordDetail } from './HostRecordDetail.jsx'
import { Outline } from './Outline.jsx'
import { createAnswerSource } from './run-answers.js'
import { TryThings } from './TryThings.jsx'

/**
 * The lens names in a URL, kept only where they name a lens this build has.
 * A link written by an older or newer build loses the ones it does not share
 * rather than lighting nothing at all.
 */
function knownLenses(names: readonly string[] | undefined): ReadonlySet<LensId> {
  const asked = new Set(names ?? [])
  return new Set(LENSES.filter((lens) => asked.has(lens.id)).map((lens) => lens.id))
}

/** The key the inspector's width is kept under, so a width chosen once holds for every conversation. */
const RAIL_WIDTH_KEY = 'whorl.devtools.inspector-width'

/** The inspector's share of the screen until it is dragged: most of it, because its rows are long. */
const RAIL_DEFAULT = 62

/** The same two for the event stream, whose rows need the room more than its panel does. */
const EVENTS_RAIL_WIDTH_KEY = 'whorl.devtools.event-width'
const EVENTS_RAIL_DEFAULT = 36

/** The narrowest and widest the side panel may be dragged, as shares of the screen. */
const RAIL_MIN = 25
const RAIL_MAX = 80

/** A side panel's width as last dragged, or its default. */
function storedRailWidth(key: string, otherwise: number): number {
  try {
    const stored = Number(globalThis.localStorage.getItem(key))
    return stored >= RAIL_MIN && stored <= RAIL_MAX ? stored : otherwise
  } catch {
    // A browser that refuses storage still gets the panel, at its default width.
    return otherwise
  }
}

/** The first line of the first user message on the live path, as the sidebar names it. */
function conversationTitle(tree: ConversationTreeView): string | undefined {
  for (const node of tree.nodes) {
    if (!node.onPath || node.role !== 'user') continue
    for (const part of node.parts) {
      if (part.kind !== 'inline') continue
      const line = part.text.split('\n', 1)[0]?.trim() ?? ''
      if (line.length > 0) return line
    }
  }
  return undefined
}

export function StreamWorkspace(props: {
  readonly scope: Scope
  readonly conversationId: string
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  /** Where the URL says to open. Read once, on the way in. */
  readonly place: Place | undefined
}) {
  // Read here and not later: after this, the URL is something this screen
  // writes, not something it watches.
  const opening = props.place
  const [choices, setChoices] = createSignal<ReadonlyMap<string, string>>(
    opening?.picks ?? new Map(),
  )
  const [cursor, setCursor] = createSignal<Cursor | undefined>()
  // The inspector's rows: which are open, which has focus, and which was just
  // revealed and flashes. The outline is rebuilt as events arrive, and rows
  // are named by id, so an open row stays open.
  const [openRows, setOpenRows] = createSignal<ReadonlySet<string>>(new Set())
  const [focusRow, setFocusRow] = createSignal<string | undefined>()
  const [flashRow, setFlashRow] = createSignal<string | undefined>()
  // The messages open in place in the chat, by node id.
  const [openMessages, setOpenMessages] = createSignal<ReadonlySet<string>>(
    opening?.thing?.kind === 'message' ? new Set([opening.thing.nodeId]) : new Set(),
  )
  // Under 760 px the inspector has the whole window, and this brings the chat back.
  const [narrowChat, setNarrowChat] = createSignal(false)
  // The side panel's share of the screen, and whether it has all of it.
  const [railWidth, setRailWidth] = createSignal(storedRailWidth(RAIL_WIDTH_KEY, RAIL_DEFAULT))
  const [maximized, setMaximized] = createSignal(opening?.max === true)
  // The event stream is one line per row beside a short panel, so it has its own
  // split: most of the screen for the rows.
  const [eventsRailWidth, setEventsRailWidth] = createSignal(
    storedRailWidth(EVENTS_RAIL_WIDTH_KEY, EVENTS_RAIL_DEFAULT),
  )
  // Which filters are on. With none on, every event shows.
  const [lenses, setLenses] = createSignal<ReadonlySet<LensId>>(knownLenses(opening?.lenses))
  // The runs whose rows are folded away under their heading.
  const [shutRuns, setShutRuns] = createSignal<ReadonlySet<string>>(new Set())
  // Which level fills the left column. A link that names an event or a way
  // at a fork opens on the stream, because only the stream can show either.
  const [mode, setMode] = createSignal<'chat' | 'events'>(
    opening?.events === true || opening?.at !== undefined || opening?.option !== undefined
      ? 'events'
      : 'chat',
  )
  // The node a reply branches from, when it is not the head. Held here rather
  // than in the composer: it is set from the rail, on a different event than
  // the one the composer is about to append under.
  const [replyTarget, setReplyTarget] = createSignal<string | undefined>()

  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  /** Which agent answers here. Before the first message, the one picked in the sidebar. */
  const agent = createMemo(() => conversationAgent(props.tree))
  const replyTo = createMemo(
    (): { readonly nodeId: string; readonly preview: string } | undefined => {
      const nodeId = replyTarget()
      if (nodeId === undefined) return undefined
      const found = nodeById().get(nodeId)
      const preview = found === undefined ? nodeId : partPreview(found.parts)
      return { nodeId, preview: preview.length > 64 ? `${preview.slice(0, 63)}…` : preview }
    },
  )
  const reasons = createMemo(() => {
    const byNode = new Map<string, string[]>()
    for (const branch of props.tree.branches) {
      const listed = byNode.get(branch.fromNodeId)
      if (listed === undefined) byNode.set(branch.fromNodeId, [branch.reason])
      else listed.push(branch.reason)
    }
    return byNode
  })
  const previewOf = (node: StreamNode): string => {
    const found = nodeById().get(node.nodeId)
    return found === undefined ? '' : partPreview(found.parts)
  }

  const view = createMemo(() =>
    buildStream({
      nodes: props.tree.nodes,
      runs: props.timeline.runs,
      events: props.timeline.events,
      ...(props.tree.head === undefined ? {} : { head: props.tree.head }),
      choices: choices(),
      reasons: reasons(),
      previewOf,
    }),
  )

  /** The events of the path on screen, in order — what every fold runs over. */
  const pathEvents = createMemo(() =>
    view().items.flatMap((item) => (item.kind === 'event' ? [item.event] : [])),
  )

  /** The same path as the chat shows it: messages, tool calls and run lines. */
  const chatItems = createMemo(() => buildChat(view().items, nodeById()))

  // The host's own records of its runs' work, read out of the run reports the
  // timeline carries. The server reads them again each time it answers, so a
  // record still running at one look is brought up to date by the next whorl
  // event, which at the latest is the end of the tool call it was made in.
  const records = createMemo((): readonly HostRecord[] => recordsOf(props.timeline.reports))
  const placed = createMemo(() => placeRecords(view().items, records()))

  // A record is selected by its own id, apart from the cursor. A record is not
  // an event, so it has no place in the cursor's walk, and selecting one moves
  // the cursor off whatever it stood on.
  const [recordId, setRecordId] = createSignal<string | undefined>()
  const selectedRecord = createMemo(() => {
    const id = recordId()
    return id === undefined ? undefined : records().find((record) => record.id === id)
  })

  const runById = createMemo(
    () => new Map(props.timeline.runs.map((run) => [String(run.runId), run] as const)),
  )
  const passes = createMemo(() => lensShows(lenses()))
  const counts = createMemo(() => lensCounts(pathEvents()))
  const layout = createMemo(() => layoutStream(view().items, runById(), passes(), shutRuns()))

  const toggleLens = (id: LensId): void => {
    setLenses((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  /** Every place the cursor can stand: each event, and each way forward. */
  const stops = createMemo(() =>
    cursorStops(view().items, rowShows(passes(), shutRuns(), runById())),
  )

  // Where the cursor's event sits right now, worked out from the path each time:
  // the row moves when a new event lands above it, and the event does not.
  const eventIndex = createMemo(() => indexOfCursor(pathEvents(), cursor()))

  const selectedEvent = createMemo(() => {
    const found = eventIndex()
    return found < 0 ? undefined : pathEvents()[found]
  })

  const optionAt = createMemo(() => {
    const at = cursor()
    return at?.kind === 'option' ? { atNodeId: at.atNodeId, nodeId: at.nodeId } : undefined
  })

  // The run being tried again, if the reader opened the panel. Held here so it
  // outlives the rail, and so the cursor can move underneath it.
  const [trying, setTrying] = createSignal<string | undefined>()
  /** "run 3" where the run is one of this conversation's, the raw id otherwise. */
  const runLabelOf = (id: string): string =>
    String(props.timeline.runs.find((run) => String(run.runId) === id)?.sequence ?? id)

  // What the inspector's sections fetch, asked for the first time a section
  // that shows it opens.
  const answerSource = createAnswerSource(
    () => props.scope,
    () => props.timeline,
  )

  /** The inspector's outline: the conversation's totals, then every run on the path. */
  const outline = createMemo(() =>
    buildOutline({
      conversation: props.timeline.report !== undefined,
      runs: chatItems().flatMap((item) => {
        if (item.kind !== 'run') return []
        const report = findReport(props.timeline.reports, item.run.runId)
        return [
          {
            runId: item.run.runId,
            ...(report === undefined ? {} : { report }),
            steps: item.run.steps,
            toolCallIds: chatItems().flatMap((each) =>
              each.kind === 'tool' && each.call.runId === item.run.runId
                ? [each.call.toolCallId]
                : [],
            ),
          },
        ]
      }),
    }),
  )

  /** What the chat marks: the tool call, step or run that holds the focused row. */
  const marked = createMemo(() => {
    const id = focusRow()
    return id === undefined ? undefined : thingOfRow(outline(), id)
  })

  // Asked once for the conversation, and keyed on its id rather than on
  // anything that moves: this screen is not rebuilt when events arrive, so a
  // key that changed with the timeline would ask again on every one. What it
  // reports — a passed deadline, a run that went quiet, a projection still
  // folding — changes on a scale where one look on the way in is enough.
  // A failed look is swallowed on purpose, here rather than left to a boundary
  // above: these are warnings about the conversation, and a screen that is
  // working is worth more than being told the warnings could not be fetched.
  const [health] = createResource(
    () => props.conversationId,
    async (): Promise<HealthReport | undefined> => {
      try {
        return await fetchHealth(props.scope)
      } catch {
        return undefined
      }
    },
  )

  /**
   * The report without the runs that have moved on since it was made. It is
   * asked for once, so a slow model call that has answered by now would keep
   * its warning until the conversation was opened again.
   */
  const currentHealth = createMemo((): HealthReport | undefined => {
    const report = health()
    if (report === undefined || report.stalledRuns.length === 0) return report
    const lastTypes = new Map<string, string>()
    for (const event of props.timeline.events) {
      if (event.runId !== undefined) lastTypes.set(String(event.runId), event.type)
    }
    return {
      ...report,
      stalledRuns: report.stalledRuns.filter((run) => {
        if (run.stream.scope !== 'run') return true
        const lastType = lastTypes.get(String(run.stream.runId))
        return lastType === undefined || lastType === run.lastType
      }),
    }
  })

  /** The way forward the cursor stands on, with the split it belongs to. */
  const selectedOption = createMemo(() => {
    const at = cursor()
    if (at?.kind !== 'option') return undefined
    for (const item of view().items) {
      if (item.kind !== 'fork' || item.atNodeId !== at.atNodeId) continue
      const option = item.options.find((each) => each.nodeId === at.nodeId)
      if (option !== undefined) return { atNodeId: at.atNodeId, option, options: item.options }
    }
    return undefined
  })

  // The event the URL named, found once the chosen path is built. A `seq` that
  // is not on this path — it was down a way not taken — is dropped rather than
  // guessed at.
  let opened = false
  createEffect(() => {
    if (opened) return
    opened = true
    if (opening?.option !== undefined) {
      setCursor({ kind: 'option', ...opening.option })
      return
    }
    const at = opening?.at
    if (at === undefined) return
    const wanted: Cursor = { kind: 'event', seq: at.seq, runId: at.runId }
    if (indexOfCursor(pathEvents(), wanted) >= 0) setCursor(wanted)
  })

  // The inspector row the URL named, or the row of the thing a link from
  // before the outline named, opened along with the rows above it and
  // focused. A row that is not on this path is dropped rather than guessed at.
  let revealed = false
  createEffect(() => {
    if (revealed) return
    revealed = true
    const named =
      opening?.row ?? (opening?.thing === undefined ? undefined : rowOfThing(opening.thing))
    if (named !== undefined) reveal(currentRowId(named), true)
  })

  /** The inspector's focused row and its size, in the shape the URL takes. */
  const inspectorPlace = (): Pick<Place, 'row' | 'max'> => {
    const row = focusRow()
    return {
      ...(row === undefined ? {} : { row }),
      ...(maximized() ? { max: true } : {}),
    }
  }

  /** Everything about where the reader is standing, in the shape the URL takes. */
  const place = createMemo((): Place => {
    const at = cursor()
    const event = selectedEvent()
    return {
      ...(event === undefined
        ? {}
        : { at: { seq: event.seq, ...(event.runId === undefined ? {} : { runId: event.runId }) } }),
      ...(at?.kind === 'option' ? { option: { atNodeId: at.atNodeId, nodeId: at.nodeId } } : {}),
      picks: choices(),
      lenses: [...lenses()],
      ...(mode() === 'events' ? { events: true } : {}),
      ...inspectorPlace(),
    }
  })

  // Written into the URL, never read back out of it — `route-signal.ts` listens
  // for `hashchange`, and `replaceState` does not fire one, so this cannot loop.
  // It also keeps the back button meaning the conversation before this one
  // rather than the row before this one.
  createEffect(() => {
    const href = routeHref({
      view: 'conversation',
      conversationId: props.conversationId,
      place: place(),
    })
    history.replaceState(null, '', href)
  })

  // Reading the end of the stream should stay reading the end of it as new
  // rows arrive. Reading anything else should not move at all.
  //
  // Three things can take you off the ride, and all three have to, because a
  // screen that scrolled away from what you were reading would be worse than
  // one that never followed at all: scrolling up by hand, opening on a row the
  // URL named, and standing on any row but the last.
  let canvas: HTMLDivElement | undefined
  let following = opening?.at === undefined && opening?.option === undefined
  const AT_BOTTOM_PX = 24
  const onScroll = (): void => {
    if (canvas === undefined) return
    const left = canvas.scrollHeight - canvas.scrollTop - canvas.clientHeight
    following = left <= AT_BOTTOM_PX
  }
  createEffect(() => {
    const list = canvas
    if (list === undefined) return
    list.addEventListener('scroll', onScroll, { passive: true })
    onCleanup(() => list.removeEventListener('scroll', onScroll))
  })
  createEffect(() => {
    // Read so this runs again whenever the stream grows or the view changes.
    void pathEvents().length
    void mode()
    if (following && canvas !== undefined) canvas.scrollTop = canvas.scrollHeight
  })

  const moveTo = (next: Cursor | undefined): void => {
    setCursor(next)
    setRecordId(undefined)
    if (next === undefined) return
    // Standing on the last row is still reading the end, so the ride carries
    // on. Standing anywhere else stops it, whether you got there by clicking
    // or by walking up with the arrow keys.
    const last = pathEvents().at(-1)
    following = last !== undefined && sameCursor(next, eventCursor(last))
  }

  /**
   * Opens the path down to a row and focuses it, and the row itself when
   * `andItself` is set. The row flashes so the eye finds it.
   */
  function reveal(id: string, andItself: boolean): boolean {
    const path = pathTo(outline(), id)
    if (path.length === 0) return false
    setOpenRows((was) => {
      const next = new Set(was)
      for (const at of andItself ? path : path.slice(0, -1)) next.add(at)
      return next
    })
    setFocusRow(id)
    setFlashRow(id)
    setTimeout(() => setFlashRow((was) => (was === id ? undefined : was)), 900)
    return true
  }

  const toggleRow = (id: string, all: boolean): void => {
    setOpenRows((was) => {
      const next = new Set(was)
      if (all) {
        for (const each of openAllUnder(outline(), id)) next.add(each)
      } else if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const setRowOpen = (id: string, open: boolean): void => {
    setOpenRows((was) => {
      const next = new Set(was)
      if (open) next.add(id)
      else next.delete(id)
      return next
    })
  }

  // Moves the inspector's focus through the rows on screen, for `j` and `k`
  // pressed anywhere but in a field.
  const walkRows = (by: 1 | -1): boolean => {
    const shown = visibleRows(outline(), openRows())
    if (shown.length === 0) return false
    const at = shown.findIndex((node) => node.id === focusRow())
    const next = shown[at < 0 ? (by === 1 ? 0 : shown.length - 1) : at + by]
    if (next === undefined) return false
    setFocusRow(next.id)
    return true
  }

  // Arrow keys walk the stream, so a reader can hold one fold open and scrub.
  const onKey = (keyboard: KeyboardEvent): void => {
    const target = keyboard.target
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      return
    }
    // A key held with a modifier is the browser's or the system's shortcut.
    if (keyboard.metaKey || keyboard.ctrlKey || keyboard.altKey) return
    // While the replay panel is open it owns the keyboard: Escape closes it,
    // and the arrow keys must not scrub the stream behind it.
    if (trying() !== undefined) {
      if (keyboard.key !== 'Escape') return
      setTrying(undefined)
      keyboard.preventDefault()
      return
    }
    // The inspector's own tree takes its keys while it has focus.
    if (target instanceof HTMLElement && target.closest('.ol-tree') !== null) return
    // Only the stream has rows to walk. In the chat the arrow keys scroll.
    const walking = mode() === 'events'
    if (walking && keyboard.key === 'ArrowDown') moveTo(stepCursor(stops(), cursor(), 1))
    else if (walking && keyboard.key === 'ArrowUp') moveTo(stepCursor(stops(), cursor(), -1))
    else if (keyboard.key === 'Escape') moveTo(undefined)
    else if (keyboard.key === 'j' && walkRows(1)) following = false
    else if (keyboard.key === 'k' && walkRows(-1)) following = false
    else return
    keyboard.preventDefault()
  }
  createEffect(() => {
    globalThis.addEventListener('keydown', onKey)
    onCleanup(() => globalThis.removeEventListener('keydown', onKey))
  })

  const toggleRun = (runId: string): void => {
    setShutRuns((current) => {
      const next = new Set(current)
      if (!next.delete(runId)) next.add(runId)
      return next
    })
    // An event whose row just went away gives its panel up with it.
    const event = selectedEvent()
    if (event !== undefined && !rowShows(() => true, shutRuns(), runById())(event)) {
      moveTo(undefined)
    }
  }

  const select = (event: TimelineEvent, how: 'toggle' | 'select'): void => {
    const clicked = eventCursor(event)
    const closing = how === 'toggle' && sameCursor(cursor(), clicked)
    moveTo(closing ? undefined : clicked)
  }

  // Revealing a thing: a message opens in place in the chat, and anything else
  // opens the path to its row in the inspector. In the event stream a
  // selected event holds the inspector's place, so it is let go first.
  const inspect = (next: Thing): void => {
    following = false
    if (next.kind === 'message') {
      setOpenMessages((was) => {
        const open = new Set(was)
        if (!open.delete(next.nodeId)) open.add(next.nodeId)
        return open
      })
      return
    }
    const id = rowOfThing(next)
    if (id === undefined) return
    setCursor(undefined)
    setRecordId(undefined)
    setNarrowChat(false)
    reveal(id, true)
  }

  // From a thing to its own rows in the stream: the view changes and the
  // cursor lands on the thing's first event, which the list scrolls to.
  const showEvents = (of: Thing): void => {
    setMode('events')
    // A filter or a shut run could hide the very row being asked for.
    setLenses(new Set<LensId>())
    setShutRuns(new Set<string>())
    const first = firstEventOf(pathEvents(), of)
    moveTo(first === undefined ? undefined : eventCursor(first))
  }

  // A host record opens in its row of the inspector. A record no row holds
  // opens over whatever the inspector held, and closing it goes back there.
  const openRecord = (id: string): void => {
    following = false
    if (reveal(recordRowId(id), true)) {
      setRecordId(undefined)
      setCursor(undefined)
      return
    }
    setRecordId((was) => (was === id ? undefined : id))
  }

  const replyHere = (nodeId: string): void => {
    // Replying at the live head is an ordinary send. Cutting a branch there
    // would record a deliberate second line that never happened.
    setReplyTarget(nodeId === props.tree.head ? undefined : nodeId)
  }

  // Back to the chat. A single event is only ever selected in the stream, so
  // the cursor stays behind.
  const showChat = (): void => {
    setMode('chat')
    setCursor(undefined)
  }

  // Dragging the edge between the chat and the panel sets the panel's share of
  // the screen. The share is kept, so the next conversation opens the same way.
  let workspace: HTMLDivElement | undefined
  const startResize = (down: PointerEvent): void => {
    const box = workspace?.getBoundingClientRect()
    if (box === undefined || box.width === 0) return
    down.preventDefault()
    const events = mode() === 'events'
    const setWidth = events ? setEventsRailWidth : setRailWidth
    const move = (at: PointerEvent): void => {
      const share = ((box.right - at.clientX) / box.width) * 100
      setWidth(Math.min(RAIL_MAX, Math.max(RAIL_MIN, Math.round(share))))
    }
    const stop = (): void => {
      globalThis.removeEventListener('pointermove', move)
      globalThis.removeEventListener('pointerup', stop)
      try {
        globalThis.localStorage.setItem(
          events ? EVENTS_RAIL_WIDTH_KEY : RAIL_WIDTH_KEY,
          String(events ? eventsRailWidth() : railWidth()),
        )
      } catch {
        // The width still holds for this visit.
      }
    }
    globalThis.addEventListener('pointermove', move)
    globalThis.addEventListener('pointerup', stop)
  }

  // An event's detail starts at the top of the panel. Left alone, the panel
  // would keep the scroll of whatever it showed last.
  let rail: HTMLElement | undefined
  createEffect(() => {
    void recordId()
    void cursor()
    if (rail !== undefined && (recordId() !== undefined || cursor() !== undefined)) {
      rail.scrollTop = 0
    }
  })

  /** Something in the stream holds the inspector's place: an event, a way forward, or a record. */
  const streamDetail = (): boolean =>
    selectedRecord() !== undefined ||
    selectedEvent() !== undefined ||
    selectedOption() !== undefined

  // Choosing a different way forward rebuilds the path, so any place further
  // down means nothing any more. The cursor stays on the choice itself, which
  // is now the way being followed, so the next arrow key carries on into it.
  const choose = (atNodeId: string, nodeId: string): void => {
    setChoices((current) => new Map(current).set(atNodeId, nodeId))
    // The chat has no cursor to leave on the choice. Whatever the panel held
    // may no longer be on the path, so it closes.
    moveTo(mode() === 'events' ? { kind: 'option', atNodeId, nodeId } : undefined)
  }

  return (
    <BlobScope.Provider value={props.scope}>
      <div
        class="convo-workspace"
        classList={{
          'rail-max': maximized() && !streamDetail(),
          'show-chat': narrowChat(),
        }}
        style={{ '--rail-width': `${mode() === 'events' ? eventsRailWidth() : railWidth()}%` }}
        ref={(el) => (workspace = el)}
      >
        <div class="convo-left">
          <header class="page-header">
            <div class="page-title">
              <h1 class="mono">{props.conversationId}</h1>
              <CopyButton text={props.conversationId} label="Copy conversation id" />
              <Show when={agent().shown} keyed>
                {(name) => (
                  <span
                    class="page-agent mono"
                    title={
                      agent().first === undefined
                        ? 'The agent this conversation belongs to. It never changes.'
                        : 'The agent that will answer. Your first message ties the conversation to it.'
                    }
                  >
                    agent {name}
                  </span>
                )}
              </Show>
              <Show when={props.tree.deleted}>
                <Badge kind="error">deleted</Badge>
              </Show>
              <ConversationActions
                scope={props.scope}
                title={conversationTitle(props.tree) ?? props.conversationId}
                archived={props.tree.archived}
                deleted={props.tree.deleted}
                empty={props.tree.nodes.length === 0}
              />
              <Show
                when={
                  props.timeline.hostRecords?.state === 'failed'
                    ? props.timeline.hostRecords.message
                    : undefined
                }
                keyed
              >
                {(message) => (
                  <span
                    title={`The server could not read the records of outside calls, so every cost leaves them out: ${message}`}
                  >
                    <Badge kind="error">outside calls unread</Badge>
                  </span>
                )}
              </Show>
              <button
                type="button"
                class="ghost-button narrow-only"
                onClick={() => setNarrowChat(false)}
              >
                inspector
              </button>
              <div class="mode-switch" role="tablist" aria-label="Level of detail">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode() === 'chat'}
                  classList={{ on: mode() === 'chat' }}
                  onClick={showChat}
                >
                  chat
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode() === 'events'}
                  classList={{ on: mode() === 'events' }}
                  onClick={() => setMode('events')}
                >
                  events
                </button>
              </div>
            </div>
            {/* The filters act on the stream, so they show only with it. */}
            <Show when={mode() === 'events'}>
              <LensBar
                on={lenses()}
                counts={counts()}
                total={pathEvents().length}
                onToggle={toggleLens}
                onClear={() => setLenses(new Set<LensId>())}
              />
            </Show>
            {/* Inside the header rather than under it: the header is what the
                stream is already laid out below, so a warning arriving late does
                not shove the rows the reader is looking at. */}
            <HealthStrip report={currentHealth()} runLabel={runLabelOf} />
          </header>
          <div class="canvas" ref={(el) => (canvas = el)}>
            <Show
              when={mode() === 'events'}
              fallback={
                <ChatView
                  chat={chatItems()}
                  events={pathEvents()}
                  items={view().items}
                  tree={props.tree}
                  timeline={props.timeline}
                  nodeById={nodeById()}
                  hostRecords={records()}
                  selected={marked()}
                  openMessages={openMessages()}
                  onInspect={inspect}
                  onShowEvents={showEvents}
                  onChoose={choose}
                  onReplyHere={replyHere}
                  onOpenRecord={openRecord}
                />
              }
            >
              <EventStream
                tree={props.tree}
                timeline={props.timeline}
                view={view()}
                selected={selectedEvent()}
                option={optionAt()}
                layout={layout()}
                shutRuns={shutRuns()}
                onToggleRun={toggleRun}
                onSelect={select}
                onChoose={choose}
                hostRecords={placed()}
                selectedRecord={recordId()}
                onSelectRecord={(record) => {
                  const closing = recordId() === record.id
                  moveTo(undefined)
                  following = false
                  if (!closing) setRecordId(record.id)
                }}
              />
            </Show>
          </div>
          {/* The live head, not the one the last send answered with: the run
              that message started moves it again onto its own reply. */}
          <Composer
            scope={props.scope}
            head={props.tree.head}
            deleted={props.tree.deleted}
            replyTo={replyTo()}
            onClearReply={() => setReplyTarget(undefined)}
            agent={agent()}
          />
        </div>

        <div
          class="rail-grip"
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to resize the inspector"
          onPointerDown={startResize}
        />
        {/* The inspector is always there. An event, a way forward or a host
            record picked in the stream takes its place until it is let go. */}
        <aside class="rail" ref={(el) => (rail = el)}>
          <button
            type="button"
            class="ghost-button narrow-only rail-chat"
            onClick={() => setNarrowChat(true)}
          >
            chat
          </button>
          <Switch
            fallback={
              <Outline
                outline={outline()}
                open={openRows()}
                focus={focusRow()}
                flash={flashRow()}
                maximized={maximized()}
                onToggle={toggleRow}
                onFocus={setFocusRow}
                onSetOpen={setRowOpen}
                onCollapseAll={() => setOpenRows(new Set<string>())}
                onMaximize={() => setMaximized((was) => !was)}
                env={{
                  conversationId: props.conversationId,
                  get chat() {
                    return chatItems()
                  },
                  get events() {
                    return pathEvents()
                  },
                  get items() {
                    return view().items
                  },
                  get tree() {
                    return props.tree
                  },
                  get timeline() {
                    return props.timeline
                  },
                  get hostRecords() {
                    return records()
                  },
                  answers: answerSource,
                  onResume: async (targetRunId, toolCallId, answer) => {
                    const outcome = await resumeRun(props.scope, targetRunId, {
                      principal: DEVTOOLS_PRINCIPAL,
                      toolCallId,
                      ...answer,
                    })
                    // The run's own events land through the watch already open
                    // on this screen. This only refreshes what the inspector
                    // fetched itself, which the watch does not know about.
                    answerSource.refetchSuspended(targetRunId)
                    return outcome
                  },
                  onTry: (id) => setTrying(id),
                  onInspect: inspect,
                  onShowEvents: showEvents,
                  onOpenRecord: openRecord,
                }}
              />
            }
          >
            <Match when={selectedRecord()} keyed>
              {(record) => (
                <section class="rail-section">
                  <button
                    type="button"
                    class="ghost-button rail-close"
                    onClick={() => setRecordId(undefined)}
                  >
                    back to the inspector
                  </button>
                  <HostRecordDetail
                    named
                    record={record}
                    cost={recordCost(props.timeline.reports, record.id)}
                    runs={props.timeline.runs}
                    events={props.timeline.events}
                  />
                </section>
              )}
            </Match>
            <Match when={selectedEvent()} keyed>
              {(event) => (
                <EventDetail
                  event={event}
                  tree={props.tree}
                  timeline={props.timeline}
                  onReplyHere={replyHere}
                  onInspect={inspect}
                />
              )}
            </Match>
            <Match when={selectedOption()} keyed>
              {(at) => (
                <BranchDetail
                  atNodeId={at.atNodeId}
                  option={at.option}
                  options={at.options}
                  tree={props.tree}
                  onChoose={choose}
                />
              )}
            </Match>
          </Switch>
        </aside>
      </div>

      {/* Trying something is an action, not a fold, so it opens over the screen
          rather than taking a place in the rail beside the things that only
          report. */}
      <Show when={trying()} keyed>
        {(tryingRunId) => (
          <div class="try-panel">
            <header class="try-head">
              <h2 class="micro-label">replay run {runLabelOf(tryingRunId)}</h2>
              <button type="button" class="try-close" onClick={() => setTrying(undefined)}>
                close
              </button>
            </header>
            <TryThings scope={props.scope} runId={tryingRunId} />
          </div>
        )}
      </Show>
    </BlobScope.Provider>
  )
}
