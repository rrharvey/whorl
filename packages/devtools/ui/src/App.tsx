/**
 * The app shell: persistent sidebar plus a routed main pane.
 *
 * Rule inherited from the old `dom.ts` helper this package was built on:
 * data reaches the DOM as text nodes only — never through Solid's
 * `innerHTML` prop. Trace payloads and message content are model/tool
 * output, and text-only insertion is what keeps that output from becoming
 * markup.
 */

import type { JSX } from 'solid-js'
import { createResource, createSignal, ErrorBoundary, Show } from 'solid-js'
import type { Scope } from './api.js'
import { fetchCapabilities, fetchTenants } from './api.js'
import { IN_BACKGROUND, keepingWhatIsShown, lookAgainEvery } from './background.js'
import { errorMessage, Notice } from './components/Notice.jsx'
import { Sidebar } from './components/Sidebar.jsx'
import { createRouteSignal } from './route-signal.js'
import type { Route } from './router.js'
import { resolveTenant, setServer } from './state.js'
import { ConversationView } from './views/ConversationView.jsx'
import { HomeView } from './views/HomeView.jsx'

/** The key the sidebar's folded state is kept under, so it holds across reloads. */
const SIDEBAR_SHUT_KEY = 'whorl.devtools.sidebar-shut'

function storedSidebarShut(): boolean {
  try {
    return globalThis.localStorage.getItem(SIDEBAR_SHUT_KEY) === 'true'
  } catch {
    return false
  }
}

export function App() {
  const route = createRouteSignal()
  const [sidebarShut, setSidebarShut] = createSignal(storedSidebarShut())
  const toggleSidebar = (): void => {
    const next = !sidebarShut()
    setSidebarShut(next)
    try {
      globalThis.localStorage.setItem(SIDEBAR_SHUT_KEY, String(next))
    } catch {
      // A browser that refuses storage folds the sidebar for this visit only.
    }
  }
  const [tenants, { refetch: refetchTenants }] = createResource(
    true,
    keepingWhatIsShown(async () => (await fetchTenants()).tenants),
  )
  // An app writing to this database names the first tenant with its first
  // message. Once there is one, the list stays as it is, because a screen with
  // no tenant picked follows the busiest and would jump between them.
  lookAgainEvery(() => {
    if (tenants.error === undefined && tenants()?.length === 0) void refetchTenants(IN_BACKGROUND)
  })
  // A server that does not answer is treated as one that only reads. The routes
  // wait for this, so a first message always names the agent on screen.
  const [asked] = createResource(async () => {
    setServer(await fetchCapabilities().catch(() => ({ write: false, delete: false })))
    return true
  })
  const tenant = () => resolveTenant(tenants())
  const needsTenantPick = () => (tenants()?.length ?? 0) > 1 && tenant() === undefined
  // An empty database lists no tenant, so the sidebar asks for an id. Until
  // one is typed, a conversation screen has no tenant to send a message under.
  const needsTenantName = () => tenants()?.length === 0 && tenant() === undefined

  const scopeFor = (conversationId: string): Scope => {
    const resolved = tenant()
    return { conversationId, ...(resolved === undefined ? {} : { tenant: resolved }) }
  }

  // Conversation and run fetches are ambiguous until a tenant is known, so
  // those routes wait behind the picker instead of firing tenantless
  // requests.
  const routed = (current: Route): JSX.Element => {
    if (current.view === 'home') {
      return (
        <HomeView
          tenants={tenants()}
          needsTenantPick={needsTenantPick()}
          needsTenantName={needsTenantName()}
        />
      )
    }
    return (
      <Show
        when={!needsTenantPick() && !needsTenantName()}
        fallback={
          <Notice>
            {needsTenantName()
              ? 'This database has no tenants yet. Name one in the sidebar first.'
              : 'Multiple tenants — pick one in the sidebar first.'}
          </Notice>
        }
      >
        <Show when={current.view === 'conversation' ? current : undefined} keyed>
          {(conversationRoute) => (
            <ConversationView
              scope={scopeFor(conversationRoute.conversationId)}
              place={conversationRoute.place}
            />
          )}
        </Show>
        {/* The route parses and there is no screen behind it. What health has
            to say that the stream cannot is said on the conversation screen
            instead, so this points there rather than drawing a blank. */}
        <Show when={current.view === 'health'}>
          <Notice>
            There is no separate health screen. A conversation warns about itself at the top of its
            own screen — a passed deadline, a run gone quiet, a projection still folding.
          </Notice>
        </Show>
      </Show>
    )
  }

  return (
    <div class="shell" classList={{ 'side-shut': sidebarShut() }}>
      <Sidebar
        route={route()}
        tenants={tenants()}
        tenant={tenant()}
        shut={sidebarShut()}
        onToggle={toggleSidebar}
      />
      <main class="main">
        <Show
          when={tenants.error === undefined}
          fallback={<Notice>{errorMessage(tenants.error)}</Notice>}
        >
          <Show
            when={tenants() !== undefined && asked() === true}
            fallback={<p class="dim">Loading…</p>}
          >
            <Show when={route()} keyed>
              {(current) => (
                <ErrorBoundary fallback={(error) => <Notice>{errorMessage(error)}</Notice>}>
                  {routed(current)}
                </ErrorBoundary>
              )}
            </Show>
          </Show>
        </Show>
      </main>
    </div>
  )
}
