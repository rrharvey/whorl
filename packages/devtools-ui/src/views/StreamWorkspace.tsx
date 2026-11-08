/**
 * The conversation screen: the recorded event stream on the left, and on the
 * right the world as it stood at the selected event.
 *
 * The stream is built here rather than inside the list, because both columns
 * read it — the list draws it, and the rail folds the part of it that ends at
 * the selection.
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
  fetchConversationHostRecords,
  fetchHealth,
  fetchRunCost,
  fetchRunScore,
  fetchRunVerify,
  fetchSuspendedCall,
  resumeRun,
} from '../api.js'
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
import { latchTrue } from '../latch.js'
import { LENSES, lensCounts, litRows, type LensId } from '../lenses.js'
import { placeRecords } from '../host-rows.js'
import { defaultView, type RailView } from '../rail-views.js'
import type { Place } from '../router.js'
import { routeHref } from '../router.js'
import { buildStream, type StreamNode } from '../stream.js'
import { BranchDetail } from './BranchDetail.jsx'
import { ChatView } from './ChatView.jsx'
import { EventDetail } from './EventDetail.jsx'
import { EventStream } from './EventStream.jsx'
import { HostRecordDetail } from './HostRecordDetail.jsx'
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
  // Both held here rather than in the rail: the rail is rebuilt whenever the
  // cursor moves, and a pin that forgot itself on every arrow key would not be
  // a pin. `showing` is the tab clicked by hand, which lasts only until the
  // cursor moves on; `pinned` outlasts it.
  const [pinned, setPinned] = createSignal<RailView | undefined>()
  const [showing, setShowing] = createSignal<RailView | undefined>()
  // Which lenses are lit, and whether they light one row per thing or the
  // whole family. Nothing lit means every row is.
  const [lenses, setLenses] = createSignal<ReadonlySet<LensId>>(knownLenses(opening?.lenses))
  const [wide, setWide] = createSignal(opening?.wide ?? false)
  // A reading mode, not a lens: it replaces the row rendering rather than
  // dimming rows, so it is its own signal instead of one more entry in
  // `lenses`.
  const [chat, setChat] = createSignal(false)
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

  // The host's own records of its runs' work, asked for again each time the
  // timeline changes. So a record still running when it was fetched is brought
  // up to date by the next whorl event, which at the latest is the end of the
  // tool call it was made in. A failed look leaves the last answer standing:
  // the records are extra, and the screen is worth more than the warning.
  const recordsKey = createMemo(() => ({
    scope: props.scope,
    events: props.timeline.events.length,
  }))
  const [hostRecords] = createResource(
    recordsKey,
    async (key, { value }): Promise<readonly HostRecord[]> => {
      try {
        return await fetchConversationHostRecords(key.scope)
      } catch {
        return value ?? []
      }
    },
  )
  const records = (): readonly HostRecord[] => hostRecords.latest ?? []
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

  // Which rail tab is open, worked out here rather than in the rail: the rail
  // is rebuilt from scratch whenever the cursor moves, and what the run tab
  // fetches has to outlive that.
  const railView = createMemo((): RailView | undefined => {
    const event = selectedEvent()
    if (event === undefined) return undefined
    return showing() ?? pinned() ?? defaultView(event.type)
  })

  // The run the selected event belongs to — its own, or the run whose work
  // produced it. A string, so walking from row to row inside one run leaves
  // this memo's value unchanged and nothing downstream reruns.
  const runId = createMemo((): string | undefined => {
    const event = selectedEvent()
    const found = event?.runId ?? event?.causedByRunId
    return found === undefined ? undefined : String(found)
  })

  // The run tab's answers are fetched here, not in the rail, and keyed on the
  // run rather than the row: arrowing through a run asks once, not once a row.
  // Nothing is asked at all until the tab has been opened a first time.
  // The run being tried again, if the reader opened the panel. Held here so it
  // outlives the rail, and so the cursor can move underneath it.
  const [trying, setTrying] = createSignal<string | undefined>()
  /** "run 3" where the run is one of this conversation's, the raw id otherwise. */
  const runLabelOf = (id: string): string =>
    String(props.timeline.runs.find((run) => String(run.runId) === id)?.sequence ?? id)

  const runWanted = latchTrue(() => railView() === 'run')
  const runKey = createMemo(() => {
    const id = runId()
    return runWanted() === undefined || id === undefined ? undefined : { scope: props.scope, id }
  })
  const [verification] = createResource(runKey, (key) => fetchRunVerify(key.scope, key.id))
  const [cost] = createResource(runKey, (key) => fetchRunCost(key.scope, key.id))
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
    // Read so this runs again whenever the stream grows.
    void pathEvents().length
    if (following && canvas !== undefined) canvas.scrollTop = canvas.scrollHeight
  })

  // The cursor moving is what ends a tab picked by hand: the next event opens
  // on whatever it opens on.
  const moveTo = (next: Cursor | undefined): void => {
    setCursor(next)
    setRecordId(undefined)
    setShowing(undefined)
    if (next === undefined) return
    // Standing on the last row is still reading the end, so the ride carries
    // on. Standing anywhere else stops it, whether you got there by clicking
    // or by walking up with the arrow keys.
    const last = pathEvents().at(-1)
    following = last !== undefined && sameCursor(next, eventCursor(last))
  }

  // Arrow keys walk the stream, so a reader can hold one fold open and scrub.
  const onKey = (keyboard: KeyboardEvent): void => {
    const target = keyboard.target
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
    // While the replay panel is open it owns the keyboard: Escape closes it,
    // and the arrow keys must not scrub the stream behind it.
    if (trying() !== undefined) {
      if (keyboard.key !== 'Escape') return
      setTrying(undefined)
      keyboard.preventDefault()
      return
    }
    if (keyboard.key === 'ArrowDown') moveTo(stepCursor(stops(), cursor(), 1))
    else if (keyboard.key === 'ArrowUp') moveTo(stepCursor(stops(), cursor(), -1))
    else if (keyboard.key === 'Escape') moveTo(undefined)
    else return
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

  // Choosing a different way forward rebuilds the path, so any place further
  // down means nothing any more. The cursor stays on the choice itself, which
  // is now the way being followed, so the next arrow key carries on into it.
  const choose = (atNodeId: string, nodeId: string): void => {
    setChoices((current) => new Map(current).set(atNodeId, nodeId))
    moveTo({ kind: 'option', atNodeId, nodeId })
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
        </div>
        <LensBar
          on={lenses()}
          wide={wide()}
          counts={counts()}
          onToggle={toggleLens}
          onWide={setWide}
        />
        <button
          type="button"
          class="ghost-button chat-toggle"
          aria-pressed={chat()}
          onClick={() => setChat((was) => !was)}
        >
          {chat() ? 'events' : 'chat'}
        </button>
        {/* Inside the header rather than under it: the header is what the
            stream is already laid out below, so a warning arriving late does
            not shove the rows the reader is looking at. */}
        <HealthStrip report={health()} runLabel={runLabelOf} />
      </header>

      <div class="convo-workspace">
        <div class="convo-left">
          <div class="canvas" ref={(el) => (canvas = el)}>
            <Show when={!chat()} fallback={<ChatView path={view().path} nodeById={nodeById()} />}>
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

        <aside class="rail">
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
                <HostRecordDetail
                  record={record}
                  runs={props.timeline.runs}
                  events={props.timeline.events}
                />
              )}
            </Match>
            <Match when={selectedEvent()} keyed>
              {(event) => (
                <EventDetail
                  scope={props.scope}
                  event={event}
                  pinned={pinned()}
                  showing={showing()}
                  onShow={(name) => setShowing(name)}
                  onPin={(name) => setPinned(name)}
                  onUnpin={() => setPinned(undefined)}
                  index={eventIndex()}
                  events={pathEvents()}
                  items={view().items}
                  tree={props.tree}
                  timeline={props.timeline}
                  verification={verification()}
                  verifyLoading={verification.loading}
                  suspended={suspended()}
                  suspendedLoading={suspended.loading}
                  onResume={async (targetRunId, toolCallId, result) => {
                    const outcome = await resumeRun(props.scope, targetRunId, {
                      principal: DEVTOOLS_PRINCIPAL,
                      toolCallId,
                      result,
                    })
                    // The run's own events land through the watch already
                    // open on this screen; this only refreshes what the rail
                    // itself fetched, which the watch does not know about.
                    void refetchSuspended()
                    return outcome
                  }}
                  verifyError={verification.error}
                  cost={cost()}
                  hostRecords={records()}
                  scores={scores()}
                  onTry={(id) => setTrying(id)}
                  onReplyHere={(nodeId) => {
                    // Replying at the live head is an ordinary send, not a
                    // fork — cutting a branch there would record a
                    // 'deliberate second line' that never happened.
                    setReplyTarget(nodeId === props.tree.head ? undefined : nodeId)
                  }}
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
