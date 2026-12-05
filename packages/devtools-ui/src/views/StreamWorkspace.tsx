/**
 * The conversation screen. It opens on the chat, and each deeper level of
 * detail is one step from the thing it describes.
 *
 * There are four levels. The chat shows messages, tool calls and one line per
 * run. A card, a run line or a fork marker opens in place. The side panel
 * shows one selected thing in full, and can be dragged wider or given the
 * whole screen. The event stream shows every recorded
 * event, and it is the only level where a single event is selected.
 *
 * The stream is built here, outside both views, because everything reads it.
 * The chat is folded from it, the event list draws it, and the side panel
 * counts over the part of it that ends at the selection.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  HealthReport,
  HostRecord,
  TimelineEvent,
} from '@rrharvey/whorl-devtools'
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
import {
  fetchHealth,
  fetchRunScore,
  fetchRunSlots,
  fetchStepRequest,
  fetchRunVerify,
  fetchSuspendedCall,
  resumeRun,
} from '../api.js'
import { formatExactMs, formatRollup, formatSpend, formatTokens } from '../format.js'
import { findReport, recordsOf } from '../run-report.js'
import { buildTrace } from '../trace.js'
import { Badge } from '../components/Badge.jsx'
import { Composer, DEVTOOLS_PRINCIPAL } from '../components/Composer.jsx'
import { partPreview } from '../components/ContentParts.jsx'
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
import { LENSES, lensCounts, litRows, type LensId } from '../lenses.js'
import { placeRecords } from '../host-rows.js'
import type { Place } from '../router.js'
import { routeHref } from '../router.js'
import { buildChat, firstEventOf, previousCall, sameThing, type Thing } from '../chat.js'
import { buildStream, type StreamNode } from '../stream.js'
import { BranchDetail } from './BranchDetail.jsx'
import { ChatView } from './ChatView.jsx'
import { EventDetail } from './EventDetail.jsx'
import { EventStream } from './EventStream.jsx'
import { HostRecordDetail } from './HostRecordDetail.jsx'
import { CALL_TABS, type CallTab } from './CallPanel.jsx'
import { Inspector } from './Inspector.jsx'
import { TOOL_TABS, type ToolTab } from './ToolPanel.jsx'
import type { RunAnswers } from './RunSections.jsx'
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

/**
 * A fetch's answer, or nothing when it failed. Reading a failed fetch throws,
 * and one endpoint a server does not offer must not take the screen down.
 */
/** The key the side panel's width is kept under, so a width chosen once holds for every conversation. */
const RAIL_WIDTH_KEY = 'whorl.devtools.rail-width'

/** The narrowest and widest the side panel may be dragged, as shares of the screen. */
const RAIL_MIN = 25
const RAIL_MAX = 80

/** The side panel's width as last dragged, or half the screen. */
function storedRailWidth(): number {
  try {
    const stored = Number(globalThis.localStorage.getItem(RAIL_WIDTH_KEY))
    return stored >= RAIL_MIN && stored <= RAIL_MAX ? stored : 50
  } catch {
    // A browser that refuses storage still gets a panel, at half the screen.
    return 50
  }
}

function settled<T>(resource: { (): T | undefined; readonly error: unknown }): T | undefined {
  return resource.error === undefined ? resource() : undefined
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
  // The thing the side panel has open: a message, a tool call, a model call or
  // a run. It is apart from the cursor, which only ever stands on one event in
  // the stream. Setting either clears the other, so the panel has one subject.
  const [thing, setThing] = createSignal<Thing | undefined>(opening?.thing)
  // Which tab each kind of panel has open. Held here, so moving from one model
  // call to the next keeps the reader on the tab they were comparing.
  const [callTab, setCallTab] = createSignal<CallTab>(
    CALL_TABS.find((tab) => opening?.thing?.kind === 'call' && tab.id === opening.tab)?.id ??
      'request',
  )
  const [toolTab, setToolTab] = createSignal<ToolTab>(
    TOOL_TABS.find((tab) => opening?.thing?.kind === 'tool' && tab.id === opening.tab)?.id ??
      'input',
  )
  // The side panel's share of the screen, and whether it has all of it.
  const [railWidth, setRailWidth] = createSignal(storedRailWidth())
  const [maximized, setMaximized] = createSignal(opening?.max === true)
  // Which lenses are lit, and whether they light one row per thing or the
  // whole family. Nothing lit means every row is.
  const [lenses, setLenses] = createSignal<ReadonlySet<LensId>>(knownLenses(opening?.lenses))
  const [wide, setWide] = createSignal(opening?.wide ?? false)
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

  const lit = createMemo(() => litRows(pathEvents(), lenses(), wide()))
  const counts = createMemo(() => lensCounts(pathEvents(), wide()))

  const toggleLens = (id: LensId): void => {
    setLenses((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      // With no lens on there is nothing to widen, so the setting goes with
      // the last lens rather than waiting to surprise the next one.
      if (next.size === 0) setWide(false)
      return next
    })
  }

  /** Every place the cursor can stand: each event, and each way forward. */
  const stops = createMemo(() => cursorStops(view().items, lit()))

  // Where the cursor's event sits right now. The rail folds everything up to
  // this row, so it is worked out from the path each time rather than held —
  // the row moves when a new event lands above it, the event does not.
  const eventIndex = createMemo(() => indexOfCursor(pathEvents(), cursor()))

  const selectedEvent = createMemo(() => {
    const found = eventIndex()
    return found < 0 ? undefined : pathEvents()[found]
  })

  const optionAt = createMemo(() => {
    const at = cursor()
    return at?.kind === 'option' ? { atNodeId: at.atNodeId, nodeId: at.nodeId } : undefined
  })

  // The run the side panel is about: the selected run, or the run a selected
  // model call belongs to. A string, so moving between the steps of one run
  // leaves this memo's value unchanged and nothing downstream runs again.
  const runId = createMemo((): string | undefined => {
    const open = thing()
    return open?.kind === 'run' || open?.kind === 'call' ? open.runId : undefined
  })

  // What the panel says about a run is fetched here and keyed on the run. The
  // panel is rebuilt whenever the selection changes, and a fetch living inside
  // it would fire again on every step of the same run. Nothing is asked until
  // a run or one of its model calls is opened.
  // The run being tried again, if the reader opened the panel. Held here so it
  // outlives the rail, and so the cursor can move underneath it.
  const [trying, setTrying] = createSignal<string | undefined>()
  /**
   * The header's total: every token the conversation sent and got back, and
   * what that cost. It counts every branch, because a branch nobody is looking
   * at was still paid for.
   */
  const conversationSpend = (): string => {
    const totals = props.timeline.metrics
    const parts = [
      // Everything the requests sent, cache reads and writes included.
      `${formatTokens(totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens)} in`,
      `${formatTokens(totals.outputTokens)} out`,
    ]
    const report = props.timeline.report
    if (report === undefined) {
      const spend = formatSpend(totals)
      if (spend !== undefined) parts.push(spend)
      return parts.join(' · ')
    }
    // The server added up the runs no other run started. Each of their
    // figures already holds the runs beneath it and the host's records.
    const cost = formatRollup(report.cost)
    if (cost !== undefined) parts.push(cost)
    if (report.runMs > 0) parts.push(formatExactMs(report.runMs))
    return parts.join(' · ')
  }

  /** "run 3" where the run is one of this conversation's, the raw id otherwise. */
  const runLabelOf = (id: string): string =>
    String(props.timeline.runs.find((run) => String(run.runId) === id)?.sequence ?? id)

  const runKey = createMemo(() => {
    const id = runId()
    return id === undefined ? undefined : { scope: props.scope, id }
  })
  const [verification] = createResource(runKey, (key) => fetchRunVerify(key.scope, key.id))
  const [scores] = createResource(
    runKey,
    async (key) => (await fetchRunScore(key.scope, key.id)).scores,
  )
  // Whether a run is suspended can change while its tab sits open — a call
  // pauses, or an answer resumes it — so this key also carries how many of
  // the run's own events the timeline holds. `runKey` alone would only ask
  // once, on the moment the tab opened.
  const runEventCount = createMemo(
    () => props.timeline.events.filter((event) => String(event.runId) === runId()).length,
  )
  const suspendedKey = createMemo(() => {
    const key = runKey()
    return key === undefined ? undefined : { ...key, at: runEventCount() }
  })
  const [suspended, { refetch: refetchSuspended }] = createResource(suspendedKey, (key) =>
    fetchSuspendedCall(key.scope, key.id),
  )
  // Asked again each time the run records another step, so a model call opened
  // while its run is still going finds its own step's slots. Keyed on the step
  // count, not every event, so the run's other events ask nothing.
  const runStepCount = createMemo(
    () =>
      props.timeline.events.filter(
        (event) => String(event.runId) === runId() && event.type === 'context.assembled',
      ).length,
  )
  const slotsKey = createMemo(() => {
    const key = runKey()
    return key === undefined ? undefined : { ...key, steps: runStepCount() }
  })
  const [slots] = createResource(slotsKey, (key) => fetchRunSlots(key.scope, key.id))
  // A request is one step's whole payload, so it is asked for only when that
  // step's model call is open, and once per step.
  const requestKey = createMemo(
    () => {
      const open = thing()
      return open?.kind === 'call'
        ? { scope: props.scope, id: open.runId, step: open.stepIndex }
        : undefined
    },
    undefined,
    { equals: (a, b) => a?.id === b?.id && a?.step === b?.step && a?.scope === b?.scope },
  )
  const [request] = createResource(requestKey, (key) =>
    fetchStepRequest(key.scope, key.id, key.step),
  )
  // The request before the open one, which the Diff tab compares with. It is
  // a second whole payload, so it is asked for only while that tab is open.
  const previousKey = createMemo(
    () => {
      const open = thing()
      if (open?.kind !== 'call' || callTab() !== 'diff') return undefined
      const before = previousCall(chatItems(), open.runId, open.stepIndex)
      return before === undefined
        ? undefined
        : { scope: props.scope, id: before.runId, step: before.stepIndex }
    },
    undefined,
    { equals: (a, b) => a?.id === b?.id && a?.step === b?.step && a?.scope === b?.scope },
  )
  const [previousRequest] = createResource(previousKey, (key) =>
    fetchStepRequest(key.scope, key.id, key.step),
  )

  // What the panel reads about the run. Each field is read only when the panel
  // draws it, and a fetch that failed reads as nothing. Reading a failed
  // fetch throws, and one endpoint a server does not offer must not take the
  // whole screen down. The context check keeps its error, because the panel
  // says why a check could not run.
  const answers: RunAnswers = {
    get verification() {
      return settled(verification)
    },
    get verifyLoading() {
      return verification.loading
    },
    get verifyError(): unknown {
      return verification.error
    },
    get slots() {
      return settled(slots)
    },
    get slotsLoading() {
      return slots.loading
    },
    get request() {
      return settled(request)
    },
    get requestLoading() {
      return request.loading
    },
    get requestError(): unknown {
      return request.error
    },
    get previous() {
      return previousKey() === undefined ? undefined : settled(previousRequest)
    },
    get previousLoading() {
      return previousRequest.loading
    },
    get previousError(): unknown {
      return previousKey() === undefined ? undefined : previousRequest.error
    },
    get scores() {
      return settled(scores)
    },
    get suspended() {
      return settled(suspended)
    },
    get suspendedLoading() {
      return suspended.loading
    },
  }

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

  /** The thing in the side panel, its tab and the panel's size, in the shape the URL takes. */
  const openThing = (): Pick<Place, 'thing' | 'tab' | 'max'> => {
    const open = thing()
    if (open === undefined) return {}
    const tab = open.kind === 'call' ? callTab() : open.kind === 'tool' ? toolTab() : undefined
    return {
      thing: open,
      ...(tab === undefined ? {} : { tab }),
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
      wide: wide(),
      ...(mode() === 'events' ? { events: true } : {}),
      ...openThing(),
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
    setThing(undefined)
    if (next === undefined) return
    // Standing on the last row is still reading the end, so the ride carries
    // on. Standing anywhere else stops it, whether you got there by clicking
    // or by walking up with the arrow keys.
    const last = pathEvents().at(-1)
    following = last !== undefined && sameCursor(next, eventCursor(last))
  }

  // The run whose calls `j` and `k` walk: the run open in the panel, or the
  // run of the model call or tool call open in it.
  const walkedRun = (): string | undefined => {
    const open = thing()
    if (open === undefined || open.kind === 'message' || open.kind === 'conversation') {
      return undefined
    }
    if (open.kind !== 'tool') return open.runId
    for (const item of chatItems()) {
      if (item.kind === 'tool' && item.call.toolCallId === open.toolCallId) return item.call.runId
    }
    return undefined
  }

  // Moves the panel to the next or the previous call of the run, in the order
  // the trace lists them. From the run itself, `j` opens its first call.
  const walkCalls = (by: 1 | -1): boolean => {
    const id = walkedRun()
    if (id === undefined) return false
    const report = findReport(props.timeline.reports, id)
    // The run's own calls, in the order the trace lists them. The work around
    // a request, host records and runs beneath are rows to look at, not stops.
    const rows = (report === undefined ? [] : buildTrace(report).rows).filter(
      (row): row is typeof row & { readonly thing: Thing } =>
        row.depth === 0 && (row.kind === 'model' || row.kind === 'tool') && row.thing !== undefined,
    )
    const at = rows.findIndex((row) => sameThing(row.thing, thing()))
    const next = rows[at < 0 ? (by === 1 ? 0 : rows.length - 1) : at + by]
    if (next === undefined) return false
    setThing(next.thing)
    return true
  }

  // The number keys open the tabs of the panel in view, counting from 1.
  const pickTab = (key: string): boolean => {
    const open = thing()
    const at = Number(key) - 1
    if (open?.kind === 'call') {
      const tab = CALL_TABS[at]
      if (tab === undefined) return false
      setCallTab(tab.id)
      return true
    }
    if (open?.kind === 'tool') {
      const tab = TOOL_TABS[at]
      if (tab === undefined) return false
      setToolTab(tab.id)
      return true
    }
    return false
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
    // Only the stream has rows to walk. In the chat the arrow keys scroll.
    const walking = mode() === 'events'
    if (walking && keyboard.key === 'ArrowDown') moveTo(stepCursor(stops(), cursor(), 1))
    else if (walking && keyboard.key === 'ArrowUp') moveTo(stepCursor(stops(), cursor(), -1))
    else if (keyboard.key === 'Escape') moveTo(undefined)
    else if (keyboard.key === 'j' && recordId() === undefined && walkCalls(1)) following = false
    else if (keyboard.key === 'k' && recordId() === undefined && walkCalls(-1)) following = false
    else if (/^[1-9]$/.test(keyboard.key) && recordId() === undefined && pickTab(keyboard.key)) {
      // The tab changed. Nothing else to do.
    } else return
    keyboard.preventDefault()
  }
  createEffect(() => {
    globalThis.addEventListener('keydown', onKey)
    onCleanup(() => globalThis.removeEventListener('keydown', onKey))
  })

  const select = (event: TimelineEvent, how: 'toggle' | 'select'): void => {
    const clicked = eventCursor(event)
    const closing = how === 'toggle' && sameCursor(cursor(), clicked)
    moveTo(closing ? undefined : clicked)
  }

  // Opening a thing in the side panel. Opening the thing already open closes
  // the panel, the same way a second click on a stream row does.
  const inspect = (next: Thing): void => {
    const closing = recordId() === undefined && sameThing(thing(), next)
    setCursor(undefined)
    setRecordId(undefined)
    setThing(closing ? undefined : next)
    following = false
  }

  // From a thing to its own rows in the stream: the view changes and the
  // cursor lands on the thing's first event, which the list scrolls to.
  const showEvents = (of: Thing): void => {
    setMode('events')
    const first = firstEventOf(pathEvents(), of)
    moveTo(first === undefined ? undefined : eventCursor(first))
  }

  // A host record opens over whatever the panel held, and closing it goes back
  // there. A record is the host's and has no place in the chat or the stream.
  const openRecord = (id: string): void => {
    setRecordId((was) => (was === id ? undefined : id))
    following = false
  }

  const replyHere = (nodeId: string): void => {
    // Replying at the live head is an ordinary send. Cutting a branch there
    // would record a deliberate second line that never happened.
    setReplyTarget(nodeId === props.tree.head ? undefined : nodeId)
  }

  // Back to the chat. A single event is only ever selected in the stream, so
  // the cursor stays behind. A thing open in the panel comes along.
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
    const move = (at: PointerEvent): void => {
      const share = ((box.right - at.clientX) / box.width) * 100
      setRailWidth(Math.min(RAIL_MAX, Math.max(RAIL_MIN, Math.round(share))))
    }
    const stop = (): void => {
      globalThis.removeEventListener('pointermove', move)
      globalThis.removeEventListener('pointerup', stop)
      try {
        globalThis.localStorage.setItem(RAIL_WIDTH_KEY, String(railWidth()))
      } catch {
        // The width still holds for this visit.
      }
    }
    globalThis.addEventListener('pointermove', move)
    globalThis.addEventListener('pointerup', stop)
  }

  // A new subject starts at the top of the panel. Left alone, the panel would
  // keep the scroll of whatever it showed last.
  let rail: HTMLElement | undefined
  createEffect(() => {
    void thing()
    void recordId()
    void cursor()
    if (rail !== undefined) rail.scrollTop = 0
  })

  const somethingOpen = (): boolean =>
    selectedRecord() !== undefined ||
    thing() !== undefined ||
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
    <>
      <header class="page-header">
        <div class="page-title">
          <h1 class="mono">{props.conversationId}</h1>
          <CopyButton text={props.conversationId} label="Copy conversation id" />
          <Show when={props.tree.deleted}>
            <Badge kind="error">deleted</Badge>
          </Show>
          <Show when={props.timeline.metrics.modelCalls > 0 || records().length > 0}>
            <button
              type="button"
              class="page-spend mono"
              classList={{ on: thing()?.kind === 'conversation' }}
              aria-pressed={thing()?.kind === 'conversation'}
              disabled={props.timeline.report === undefined}
              title="Every run in this conversation, on every branch, including runs inside runs such as compactions and the host's records of outside calls. The time is each run's first event to its last, added up. Click to see it run by run."
              onClick={() => inspect({ kind: 'conversation' })}
            >
              {conversationSpend()}
            </button>
          </Show>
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
                title={`The server could not read the host's records, so every cost leaves them out: ${message}`}
              >
                <Badge kind="error">host records unread</Badge>
              </span>
            )}
          </Show>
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
        {/* Lenses pick out rows of the stream, so they show only with it. The
            chat already puts tool calls and trouble in plain sight. */}
        <Show when={mode() === 'events'}>
          <LensBar
            on={lenses()}
            wide={wide()}
            counts={counts()}
            onToggle={toggleLens}
            onWide={setWide}
          />
        </Show>
        {/* Inside the header rather than under it: the header is what the
            stream is already laid out below, so a warning arriving late does
            not shove the rows the reader is looking at. */}
        <HealthStrip report={health()} runLabel={runLabelOf} />
      </header>

      <div
        class="convo-workspace"
        classList={{
          'rail-shut': !somethingOpen() && mode() === 'chat',
          // Only a thing's panel can take the whole width. The stream's own
          // panel describes the row beside it, so the two stay together.
          'rail-max': maximized() && thing() !== undefined && recordId() === undefined,
        }}
        style={{ '--rail-width': `${railWidth()}%` }}
        ref={(el) => (workspace = el)}
      >
        <div class="convo-left">
          <div class="canvas" ref={(el) => (canvas = el)}>
            <Show
              when={mode() === 'events'}
              fallback={
                <ChatView
                  chat={chatItems()}
                  events={pathEvents()}
                  timeline={props.timeline}
                  nodeById={nodeById()}
                  hostRecords={records()}
                  selected={recordId() === undefined ? thing() : undefined}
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
                lit={lit()}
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
          />
        </div>

        {/* In the chat the panel is there only while something is open, so
            the conversation has the full width until a reader asks for more. */}
        <Show when={somethingOpen() || mode() === 'events'}>
          <div
            class="rail-grip"
            role="separator"
            aria-orientation="vertical"
            aria-label="Drag to resize the side panel"
            onPointerDown={startResize}
          />
          <aside class="rail" ref={(el) => (rail = el)}>
            <Switch
              fallback={
                <section class="rail-section">
                  <h2 class="micro-label">nothing selected</h2>
                  <p class="rail-hint">
                    Pick an event on the left, or press ↓, to see how things stood there.
                  </p>
                </section>
              }
            >
              <Match when={selectedRecord()} keyed>
                {(record) => (
                  <>
                    <button
                      type="button"
                      class="ghost-button rail-close"
                      onClick={() => setRecordId(undefined)}
                    >
                      close
                    </button>
                    <HostRecordDetail
                      record={record}
                      runs={props.timeline.runs}
                      events={props.timeline.events}
                    />
                  </>
                )}
              </Match>
              <Match when={thing()} keyed>
                {(open) => (
                  <Inspector
                    conversationId={props.conversationId}
                    thing={open}
                    tabs={{ call: callTab(), tool: toolTab() }}
                    onCallTab={setCallTab}
                    onToolTab={setToolTab}
                    frame={{
                      maximized: maximized(),
                      onMaximize: () => setMaximized((was) => !was),
                      onClose: () => setThing(undefined),
                    }}
                    chat={chatItems()}
                    events={pathEvents()}
                    items={view().items}
                    tree={props.tree}
                    timeline={props.timeline}
                    answers={answers}
                    hostRecords={records()}
                    onResume={async (targetRunId, toolCallId, result) => {
                      const outcome = await resumeRun(props.scope, targetRunId, {
                        principal: DEVTOOLS_PRINCIPAL,
                        toolCallId,
                        result,
                      })
                      // The run's own events land through the watch already
                      // open on this screen. This only refreshes what the
                      // panel itself fetched, which the watch does not know
                      // about.
                      void refetchSuspended()
                      return outcome
                    }}
                    onTry={(id) => setTrying(id)}
                    onReplyHere={replyHere}
                    onInspect={inspect}
                    onShowEvents={showEvents}
                    onOpenRecord={openRecord}
                  />
                )}
              </Match>
              <Match when={selectedEvent()} keyed>
                {(event) => (
                  <EventDetail
                    event={event}
                    index={eventIndex()}
                    events={pathEvents()}
                    items={view().items}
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
        </Show>
      </div>

      {/* Trying something is an action, not a fold, so it opens over the screen
          rather than taking a place in the rail beside the things that only
          report. */}
      <Show when={trying()} keyed>
        {(tryingRunId) => (
          <div class="try-panel">
            <header class="try-head">
              <h2 class="micro-label">trying run {runLabelOf(tryingRunId)} again</h2>
              <button type="button" class="try-close" onClick={() => setTrying(undefined)}>
                close
              </button>
            </header>
            <TryThings scope={props.scope} runId={tryingRunId} />
          </div>
        )}
      </Show>
    </>
  )
}
