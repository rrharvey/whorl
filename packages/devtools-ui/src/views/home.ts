import type { ConversationListing } from '@rharvey/whorl-devtools'
import { fetchConversations, fetchTenants } from '../api.js'
import { el, mount } from '../dom.js'
import { routeHref } from '../router.js'
import { getTenant, setTenant } from '../state.js'

function conversationTable(conversations: readonly ConversationListing[]): HTMLElement {
  const rows = conversations.map((conversation) =>
    el(
      'tr',
      {},
      el(
        'td',
        {},
        el(
          'a',
          {
            href: routeHref({ view: 'conversation', conversationId: conversation.conversationId }),
          },
          conversation.conversationId,
        ),
      ),
      el('td', {}, String(conversation.streamCount)),
      el('td', {}, String(conversation.runCount)),
      el('td', {}, String(conversation.messageCount)),
      el('td', {}, conversation.deleted ? 'deleted' : ''),
    ),
  )
  return el(
    'table',
    {},
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', {}, 'conversation'),
        el('th', {}, 'streams'),
        el('th', {}, 'runs'),
        el('th', {}, 'messages'),
        el('th', {}, ''),
      ),
    ),
    el('tbody', {}, ...rows),
  )
}

async function renderConversationList(root: Element, tenant: string | undefined): Promise<void> {
  const listArea = el('div', {})
  const filter = el('input', { type: 'text', placeholder: 'filter by conversation id' })
  const principalFilter = el('input', { type: 'text', placeholder: 'filter by principal' })
  const applyPrincipal = el('button', { type: 'button' }, 'Apply')

  let conversations: readonly ConversationListing[] = []

  function renderFiltered(): void {
    const needle = filter.value.trim().toLowerCase()
    const filtered =
      needle.length === 0
        ? conversations
        : conversations.filter((c) => c.conversationId.toLowerCase().includes(needle))
    mount(listArea, conversationTable(filtered))
  }

  async function load(): Promise<void> {
    const principal = principalFilter.value.trim()
    const { conversations: fetched } = await fetchConversations(
      tenant,
      principal.length > 0 ? principal : undefined,
    )
    conversations = fetched
    renderFiltered()
  }

  filter.addEventListener('input', renderFiltered)
  applyPrincipal.addEventListener('click', () => void load())

  root.append(
    el('h2', {}, 'Conversations'),
    el('p', {}, filter, principalFilter, applyPrincipal),
    listArea,
  )
  await load()
}

async function renderTenantPicker(root: Element, tenants: readonly string[]): Promise<void> {
  root.append(
    el('h2', {}, 'Tenants'),
    el(
      'ul',
      {},
      ...tenants.map((tenant) => {
        const link = el('a', { href: '#' }, tenant)
        link.addEventListener('click', (event) => {
          event.preventDefault()
          setTenant(tenant)
          void renderHome(root)
        })
        return el('li', {}, link)
      }),
    ),
  )
}

export async function renderHome(root: Element): Promise<void> {
  mount(root, el('h1', {}, 'Whorl dev tools'))
  const { tenants } = await fetchTenants()

  if (tenants.length === 0) {
    root.append(el('p', {}, 'No tenants in this database.'))
    return
  }

  if (tenants.length === 1) {
    setTenant(tenants[0])
  }

  const tenant = getTenant()
  if (tenant === undefined) {
    await renderTenantPicker(root, tenants)
    return
  }

  root.append(el('p', {}, `Tenant: ${tenant}`))
  await renderConversationList(root, tenant)
}
