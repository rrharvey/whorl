import { el, mount } from './dom.js'
import { parseRoute, routeHref } from './router.js'
import { ensureTenant } from './state.js'
import { renderConversation } from './views/conversation.js'
import { renderHealth } from './views/health.js'
import { renderHome } from './views/home.js'
import { renderRun } from './views/run.js'

const appOrNull = document.querySelector<HTMLDivElement>('#app')
if (appOrNull === null) throw new Error('missing #app root')
const app: HTMLDivElement = appOrNull

async function render(): Promise<void> {
  const route = parseRoute(location.hash)
  const navLinks = [el('a', { href: routeHref({ view: 'home' }) }, 'Home')]
  if (route.view !== 'home') {
    navLinks.push(
      el(
        'a',
        { href: routeHref({ view: 'conversation', conversationId: route.conversationId }) },
        'Conversation',
      ),
      el(
        'a',
        { href: routeHref({ view: 'health', conversationId: route.conversationId }) },
        'Health',
      ),
    )
  }
  const view = el('main')
  mount(app, el('nav', {}, ...navLinks), view)

  try {
    if (route.view === 'home') {
      await renderHome(view)
    } else {
      const tenant = await ensureTenant()
      const scope = {
        conversationId: route.conversationId,
        ...(tenant === undefined ? {} : { tenant }),
      }
      if (route.view === 'conversation') await renderConversation(view, scope)
      else if (route.view === 'run') await renderRun(view, scope, route.runId)
      else await renderHealth(view, scope)
    }
  } catch (error) {
    mount(
      view,
      el('p', { class: 'notice' }, error instanceof Error ? error.message : String(error)),
    )
  }
}

window.addEventListener('hashchange', () => void render())
void render()
