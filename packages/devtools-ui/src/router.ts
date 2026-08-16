export type Route =
  | { readonly view: 'home' }
  | { readonly view: 'conversation'; readonly conversationId: string }
  | { readonly view: 'run'; readonly conversationId: string; readonly runId: string }
  | { readonly view: 'health'; readonly conversationId: string }

/**
 * Parses a `location.hash` (leading `#` included or not) into a Route.
 * Hash routing isn't a stylistic choice here — `serveStatic` has no
 * history-API fallback, so a path-based route would 404 on refresh at
 * anything but `/`.
 */
export function parseRoute(hash: string): Route {
  const trimmed = hash.replace(/^#/, '')
  const segments = trimmed.split('/').filter((segment) => segment.length > 0)

  if (segments.length === 0) return { view: 'home' }

  const [kind, rawConversationId, third, rawRunId] = segments
  if (kind === 'c' && rawConversationId !== undefined) {
    const conversationId = decodeURIComponent(rawConversationId)
    if (third === 'health') return { view: 'health', conversationId }
    if (third === 'r' && rawRunId !== undefined) {
      return { view: 'run', conversationId, runId: decodeURIComponent(rawRunId) }
    }
    return { view: 'conversation', conversationId }
  }

  return { view: 'home' }
}

export function routeHref(route: Route): string {
  if (route.view === 'home') return '#/'
  if (route.view === 'conversation') return `#/c/${encodeURIComponent(route.conversationId)}`
  if (route.view === 'run') {
    return `#/c/${encodeURIComponent(route.conversationId)}/r/${encodeURIComponent(route.runId)}`
  }
  return `#/c/${encodeURIComponent(route.conversationId)}/health`
}
