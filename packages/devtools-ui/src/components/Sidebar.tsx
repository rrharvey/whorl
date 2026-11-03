import type { ConversationListing } from '@rrharvey/whorl-devtools'
import { createResource, createSignal, For, Show } from 'solid-js'
import { fetchConversations } from '../api.js'
import { formatRelative, formatTimestamp } from '../format.js'
import type { Route } from '../router.js'
import { routeHref } from '../router.js'
import { setSelectedTenant, tenantTitle, type TenantSummary } from '../state.js'
import { Badge } from './Badge.jsx'
import { WhorlMark } from './WhorlMark.jsx'

interface ListQuery {
  readonly tenant: string
  readonly principal: string | undefined
}

export function Sidebar(props: {
  readonly route: Route
  readonly tenants: readonly TenantSummary[] | undefined
  readonly tenant: string | undefined
}) {
  const [newId, setNewId] = createSignal('')
  const [idFilter, setIdFilter] = createSignal('')
  // Two signals so typing in the principal box doesn't refetch per
  // keystroke — the applied value only moves on Enter or blur.
  const [principalInput, setPrincipalInput] = createSignal('')
  const [principalApplied, setPrincipalApplied] = createSignal<string | undefined>(undefined)
  const applyPrincipal = () => {
    const trimmed = principalInput().trim()
    setPrincipalApplied(trimmed.length > 0 ? trimmed : undefined)
  }

  const [listing] = createResource(
    (): ListQuery | undefined =>
      props.tenant === undefined
        ? undefined
        : { tenant: props.tenant, principal: principalApplied() },
    async (query: ListQuery) =>
      (await fetchConversations(query.tenant, query.principal)).conversations,
  )

  const filtered = (): readonly ConversationListing[] => {
    const conversations = listing() ?? []
    const needle = idFilter().trim().toLowerCase()
    if (needle.length === 0) return conversations
    return conversations.filter(
      (c) =>
        c.conversationId.toLowerCase().includes(needle) ||
        (c.preview?.toLowerCase().includes(needle) ?? false),
    )
  }

  const labeled = (): TenantSummary | undefined =>
    props.tenants?.find((tenant) => tenant.tenantId === props.tenant && tenant.label !== undefined)

  const activeConversationId = (): string | undefined =>
    props.route.view === 'home' ? undefined : props.route.conversationId

  return (
    <aside class="sidebar">
      <a class="brand" href={routeHref({ view: 'home' })}>
        <WhorlMark class="brand-mark" />
        whorl
      </a>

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
        <p class="side-note">No tenants in this database.</p>
      </Show>

      <Show when={props.tenant !== undefined}>
        <div class="side-section">
          <span class="micro-label">New conversation</span>
          <form
            class="new-convo"
            onSubmit={(submit) => {
              submit.preventDefault()
              const trimmed = newId().trim()
              if (trimmed.length === 0) return
              location.hash = routeHref({ view: 'conversation', conversationId: trimmed })
              setNewId('')
            }}
          >
            <input
              type="text"
              class="side-filter"
              placeholder="conversation id"
              value={newId()}
              onInput={(event) => setNewId(event.currentTarget.value)}
            />
            <button type="submit" disabled={newId().trim().length === 0}>
              Start
            </button>
          </form>
          {/* Nothing is written yet — opening this screen only reads an empty
              tree. The conversation exists once the composer sends the first
              message, the same as any other conversation. */}
        </div>

        <div class="side-section">
          <span class="micro-label">Conversations</span>
          <input
            type="text"
            class="side-filter"
            placeholder="filter by id or text"
            value={idFilter()}
            onInput={(event) => setIdFilter(event.currentTarget.value)}
          />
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
            <Show
              when={filtered().length > 0}
              fallback={<p class="side-note">No conversations.</p>}
            >
              <For each={filtered()}>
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
                      <Show when={conversation.lastActivity !== undefined}>
                        <span title={formatTimestamp(conversation.lastActivity)}>
                          {formatRelative(conversation.lastActivity)}
                        </span>
                        {' · '}
                      </Show>
                      {conversation.runCount} runs · {conversation.messageCount} messages
                      <Show when={conversation.deleted}>
                        {' '}
                        <Badge kind="error">deleted</Badge>
                      </Show>
                    </span>
                  </a>
                )}
              </For>
            </Show>
          </Show>
        </nav>
      </Show>
    </aside>
  )
}
