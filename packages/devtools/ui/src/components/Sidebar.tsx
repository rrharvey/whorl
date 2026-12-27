import { createEffect, createResource, createSignal, For, on, onCleanup, Show } from 'solid-js'
import { fetchConversations, fetchConversationTree } from '../api.js'
import { IN_BACKGROUND, keepingWhatIsShown, lookAgainEvery } from '../background.js'
import { formatRelative, formatTimestamp } from '../format.js'
import { randomConversationName } from '../names.js'
import type { Route } from '../router.js'
import { routeHref } from '../router.js'
import {
  agentChoices,
  conversationChanges,
  pickAgent,
  pickedAgent,
  setSelectedTenant,
  tenantTitle,
  type TenantSummary,
} from '../state.js'
import { Badge } from './Badge.jsx'
import { WhorlMark } from './WhorlMark.jsx'

interface ListQuery {
  readonly tenant: string
  readonly principal: string | undefined
  readonly agent: string | undefined
  readonly search: string | undefined
  readonly window: TimeWindow
  readonly showArchived: boolean
  readonly limit: number
}

/** Which conversations the list covers by when they were last active. */
type TimeWindow = 'all' | '30d'

/** An id already in use, and whether that conversation is hidden from the list. */
interface TakenId {
  readonly conversationId: string
  readonly archived: boolean
  readonly deleted: boolean
}

/**
 * Whether a conversation already holds messages under this id. A failed look
 * answers "free", because a warning that could not be checked is no reason to
 * stop someone starting a conversation.
 */
async function takenId(
  tenant: string | undefined,
  conversationId: string,
): Promise<TakenId | undefined> {
  try {
    const tree = await fetchConversationTree(
      tenant === undefined ? { conversationId } : { tenant, conversationId },
    )
    if (tree.nodes.length === 0) return undefined
    return { conversationId, archived: tree.archived, deleted: tree.deleted }
  } catch {
    return undefined
  }
}

/** Rows asked for at first, and how many more each "Show more" adds. */
const PAGE_SIZE = 50

/** How long typing has to pause before the search goes to the server. */
const SEARCH_DELAY_MS = 300

const DAY_MS = 24 * 60 * 60 * 1000

/** Whether there is an agent to pick. With one, the sidebar says nothing about agents. */
const severalAgents = (): boolean => agentChoices().length > 0

export function Sidebar(props: {
  readonly route: Route
  readonly tenants: readonly TenantSummary[] | undefined
  readonly tenant: string | undefined
  /** Folded to a thin strip, which gives the conversation screen the width. */
  readonly shut?: boolean
  readonly onToggle?: () => void
}) {
  const [newId, setNewId] = createSignal('')
  // A typed id that already names a conversation. Start warns instead of
  // quietly opening it, and "Open it" is there for when continuing it is the point.
  const [taken, setTaken] = createSignal<TakenId | undefined>(undefined)
  const open = (conversationId: string) => {
    location.hash = routeHref({ view: 'conversation', conversationId })
    setNewId('')
    setTaken(undefined)
  }
  const start = async () => {
    const typed = newId().trim()
    if (typed.length === 0) {
      // A made-up name that happens to be in use gets another draw.
      for (let draw = 0; draw < 5; draw += 1) {
        const name = randomConversationName()
        // oxlint-disable-next-line eslint/no-await-in-loop
        if ((await takenId(props.tenant, name)) === undefined) {
          open(name)
          return
        }
      }
      open(randomConversationName())
      return
    }
    const found = await takenId(props.tenant, typed)
    if (found === undefined) open(typed)
    else setTaken(found)
  }
  const [tenantInput, setTenantInput] = createSignal('')
  // The search box and the applied search are two signals, so the server is
  // asked once typing pauses instead of on every keystroke.
  const [searchInput, setSearchInput] = createSignal('')
  const [searchApplied, setSearchApplied] = createSignal<string | undefined>(undefined)
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  const applySearch = () => {
    clearTimeout(searchTimer)
    const trimmed = searchInput().trim()
    setSearchApplied(trimmed.length > 0 ? trimmed : undefined)
  }
  onCleanup(() => clearTimeout(searchTimer))
  const [timeWindow, setTimeWindow] = createSignal<TimeWindow>('all')
  const [showArchived, setShowArchived] = createSignal(false)
  // The principal box applies on Enter or blur, for the same reason.
  const [principalInput, setPrincipalInput] = createSignal('')
  const [principalApplied, setPrincipalApplied] = createSignal<string | undefined>(undefined)
  const applyPrincipal = () => {
    const trimmed = principalInput().trim()
    setPrincipalApplied(trimmed.length > 0 ? trimmed : undefined)
  }
  // `undefined` lists every agent's conversations.
  const [agentFilter, setAgentFilter] = createSignal<string | undefined>(undefined)
  // "Show more" asks again for more rows. The list is sorted by activity, which
  // moves while you read, so asking for the next page from an offset could
  // skip a row. A changed filter starts again from one page.
  const [limit, setLimit] = createSignal(PAGE_SIZE)
  createEffect(
    on(
      [() => props.tenant, principalApplied, agentFilter, searchApplied, timeWindow, showArchived],
      () => setLimit(PAGE_SIZE),
      { defer: true },
    ),
  )

  const [listing, { refetch: refetchListing }] = createResource(
    (): ListQuery | undefined =>
      props.tenant === undefined
        ? undefined
        : {
            tenant: props.tenant,
            principal: principalApplied(),
            agent: agentFilter(),
            search: searchApplied(),
            window: timeWindow(),
            showArchived: showArchived(),
            limit: limit(),
          },
    keepingWhatIsShown((query: ListQuery) =>
      fetchConversations(query.tenant, {
        archived: query.showArchived ? 'include' : undefined,
        principal: query.principal,
        agent: query.agent,
        q: query.search,
        // Worked out on each fetch, so a list left open keeps its window current.
        since: query.window === '30d' ? Date.now() - 30 * DAY_MS : undefined,
        limit: query.limit,
      }),
    ),
  )

  // An app running beside the dev tools starts conversations this screen never
  // hears about, so the list looks for them. A search reads every message, so
  // a list with one applied waits for the next change instead.
  lookAgainEvery(() => {
    if (props.tenant !== undefined && searchApplied() === undefined) {
      void refetchListing(IN_BACKGROUND)
    }
  })

  // The list is fetched once per tenant, so it has to be asked again when the
  // conversation on screen gains events. A refetch keeps the rows already
  // shown until the new ones land, so the list does not blink.
  createEffect(
    on(
      conversationChanges,
      () => {
        if (props.tenant !== undefined) void refetchListing()
      },
      { defer: true },
    ),
  )

  const rows = () => listing()?.conversations ?? []
  const matched = () => listing()?.matched ?? 0

  // An agent that left the config still has conversations to find.
  const agentsToFilter = () => [
    ...agentChoices(),
    ...(listing()?.agents ?? []).filter((name) => !agentChoices().includes(name)),
  ]

  const labeled = (): TenantSummary | undefined =>
    props.tenants?.find((tenant) => tenant.tenantId === props.tenant && tenant.label !== undefined)

  const activeConversationId = (): string | undefined =>
    props.route.view === 'home' ? undefined : props.route.conversationId

  return (
    <Show
      when={props.shut !== true}
      fallback={
        <aside class="sidebar sidebar-shut">
          <a class="brand" href={routeHref({ view: 'home' })} title="whorl">
            <WhorlMark class="brand-mark" />
          </a>
          <button
            type="button"
            class="ghost-button side-toggle"
            title="Show the conversations"
            aria-label="Show the conversations"
            onClick={() => props.onToggle?.()}
          >
            »
          </button>
        </aside>
      }
    >
      <aside class="sidebar">
        <div class="brand-row">
          <a class="brand" href={routeHref({ view: 'home' })}>
            <WhorlMark class="brand-mark" />
            whorl
          </a>
          <Show when={props.onToggle}>
            <button
              type="button"
              class="ghost-button side-toggle"
              title="Hide the conversations for more room"
              aria-label="Hide the conversations"
              onClick={() => props.onToggle?.()}
            >
              «
            </button>
          </Show>
        </div>

        <Show when={props.tenants !== undefined && props.tenants.length > 1}>
          <div class="side-section">
            <span class="micro-label">Tenant</span>
            <select
              class="tenant-select"
              value={props.tenant ?? ''}
              onChange={(event) => {
                const value = event.currentTarget.value
                setSelectedTenant(value.length > 0 ? value : undefined)
              }}
            >
              <Show when={props.tenant === undefined}>
                <option value="">pick a tenant…</option>
              </Show>
              <For each={props.tenants}>
                {(tenant) => <option value={tenant.tenantId}>{tenantTitle(tenant)}</option>}
              </For>
            </select>
          </div>
        </Show>
        <Show when={props.tenants?.length === 1 ? labeled() : undefined}>
          {(tenant) => (
            <div class="side-section">
              <span class="micro-label">Tenant</span>
              <span class="side-note mono" title={tenant().tenantId}>
                {tenantTitle(tenant())}
              </span>
            </div>
          )}
        </Show>
        <Show when={props.tenants !== undefined && props.tenants.length === 0}>
          <div class="side-section">
            <span class="micro-label">Tenant</span>
            {/* The server lists a tenant only once a message has been written
              under it, so an empty database has nothing to pick from. The
              first conversation needs a tenant id typed here. Any id works,
              and the first message sent under it creates the tenant. */}
            <form
              class="new-convo"
              onSubmit={(submit) => {
                submit.preventDefault()
                const trimmed = tenantInput().trim()
                if (trimmed.length === 0) return
                setSelectedTenant(trimmed)
              }}
            >
              <input
                type="text"
                class="side-filter tenant-input"
                placeholder="tenant id"
                value={tenantInput()}
                onInput={(event) => setTenantInput(event.currentTarget.value)}
              />
              <button type="submit" disabled={tenantInput().trim().length === 0}>
                Use
              </button>
            </form>
            <p class="side-note tenant-note">
              <Show
                when={props.tenant}
                fallback="This database has no tenants yet. Name one to start the first conversation."
              >
                {(named) => (
                  <>
                    New conversations go to tenant <span class="mono">{named()}</span>.
                  </>
                )}
              </Show>
            </p>
          </div>
        </Show>

        <Show when={props.tenant !== undefined}>
          <div class="side-section">
            <span class="micro-label">New conversation</span>
            <Show when={severalAgents()}>
              <select
                class="side-filter agent-pick"
                aria-label="Agent for a new conversation"
                value={pickedAgent() ?? ''}
                onChange={(event) => pickAgent(event.currentTarget.value)}
              >
                <For each={agentChoices()}>{(name) => <option value={name}>{name}</option>}</For>
              </select>
            </Show>
            <form
              class="new-convo"
              onSubmit={(submit) => {
                submit.preventDefault()
                // An empty box starts a conversation under a made-up name.
                void start()
              }}
            >
              <input
                type="text"
                class="side-filter"
                placeholder="id (optional)"
                title="Leave it empty for a made-up name"
                value={newId()}
                onInput={(event) => {
                  setNewId(event.currentTarget.value)
                  setTaken(undefined)
                }}
              />
              <button type="submit">Start</button>
            </form>
            <Show when={taken()}>
              {(found) => (
                <div class="id-taken" role="alert">
                  <span>
                    <span class="mono">{found().conversationId}</span> is already a conversation
                    {found().deleted ? ', deleted' : found().archived ? ', archived' : ''}. Open it
                    to continue it, or pick another id.
                  </span>
                  <span class="id-taken-buttons">
                    <button type="button" onClick={() => open(found().conversationId)}>
                      Open it
                    </button>
                    <button
                      type="button"
                      class="ghost-button"
                      onClick={() => {
                        setNewId('')
                        setTaken(undefined)
                      }}
                    >
                      Pick another
                    </button>
                  </span>
                </div>
              )}
            </Show>
            {/* Nothing is written yet — opening this screen only reads an empty
              tree. The conversation exists once the composer sends the first
              message, the same as any other conversation. */}
          </div>

          <div class="side-section">
            <span class="micro-label">Conversations</span>
            <input
              type="search"
              class="side-filter"
              placeholder="search ids and messages"
              value={searchInput()}
              onInput={(event) => {
                setSearchInput(event.currentTarget.value)
                clearTimeout(searchTimer)
                searchTimer = setTimeout(applySearch, SEARCH_DELAY_MS)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') applySearch()
              }}
            />
            <Show when={severalAgents()}>
              <select
                class="side-filter agent-filter"
                aria-label="Which agent's conversations"
                value={agentFilter() ?? ''}
                onChange={(event) => {
                  const name = event.currentTarget.value
                  setAgentFilter(name === '' ? undefined : name)
                }}
              >
                <option value="">All agents</option>
                <For each={agentsToFilter()}>{(name) => <option value={name}>{name}</option>}</For>
              </select>
            </Show>
            <select
              class="side-filter window-select"
              aria-label="Which conversations, by last activity"
              value={timeWindow()}
              onChange={(event) =>
                setTimeWindow(event.currentTarget.value === '30d' ? '30d' : 'all')
              }
            >
              <option value="all">All</option>
              <option value="30d">Last 30 days</option>
            </select>
            <label class="side-check">
              <input
                type="checkbox"
                checked={showArchived()}
                onChange={(event) => setShowArchived(event.currentTarget.checked)}
              />
              Show archived
            </label>
            <input
              type="text"
              class="side-filter"
              placeholder="filter by principal"
              value={principalInput()}
              onInput={(event) => setPrincipalInput(event.currentTarget.value)}
              onChange={applyPrincipal}
              onKeyDown={(event) => {
                if (event.key === 'Enter') applyPrincipal()
              }}
            />
          </div>
          <nav class="convo-list">
            <Show when={!listing.loading || listing() !== undefined}>
              <Show when={rows().length > 0} fallback={<p class="side-note">No conversations.</p>}>
                <For each={rows()}>
                  {(conversation) => (
                    <a
                      class="convo-item"
                      classList={{ active: conversation.conversationId === activeConversationId() }}
                      href={routeHref({
                        view: 'conversation',
                        conversationId: conversation.conversationId,
                      })}
                    >
                      <Show
                        when={conversation.preview}
                        fallback={
                          <span class="convo-id mono" title={conversation.conversationId}>
                            {conversation.conversationId}
                          </span>
                        }
                      >
                        {(preview) => (
                          <span class="convo-title" title={conversation.conversationId}>
                            {preview()}
                          </span>
                        )}
                      </Show>
                      <span class="convo-meta">
                        <Show when={severalAgents() ? conversation.agent : undefined}>
                          {(name) => (
                            <>
                              <span class="convo-agent mono">{name()}</span>
                              {' · '}
                            </>
                          )}
                        </Show>
                        <Show when={conversation.lastActivity !== undefined}>
                          <span title={formatTimestamp(conversation.lastActivity)}>
                            {formatRelative(conversation.lastActivity)}
                          </span>
                          {' · '}
                        </Show>
                        {conversation.runCount} runs · {conversation.messageCount} messages
                        <Show when={conversation.archived}>
                          {' '}
                          <Badge kind="muted">archived</Badge>
                        </Show>
                        <Show when={conversation.deleted}>
                          {' '}
                          <Badge kind="error">deleted</Badge>
                        </Show>
                      </span>
                    </a>
                  )}
                </For>
                <div class="convo-count">
                  <span>
                    {rows().length < matched()
                      ? `${rows().length} of ${matched()} shown`
                      : `${matched()} ${matched() === 1 ? 'conversation' : 'conversations'}`}
                  </span>
                  <Show when={rows().length < matched()}>
                    <button
                      type="button"
                      class="ghost-button show-more"
                      onClick={() => setLimit((current) => current + PAGE_SIZE)}
                    >
                      Show more
                    </button>
                  </Show>
                </div>
              </Show>
            </Show>
          </nav>
        </Show>
      </aside>
    </Show>
  )
}
