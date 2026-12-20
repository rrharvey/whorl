import type { Accessor } from 'solid-js'
import { createSignal } from 'solid-js'
import type { Route } from './router.js'
import { parseRoute } from './router.js'

/**
 * The current route as a Solid signal, updated on every `hashchange`.
 * Lives apart from `router.ts` so that file stays browser-free and its
 * tests keep running in a plain node environment.
 */
export function createRouteSignal(): Accessor<Route> {
  const [route, setRoute] = createSignal(parseRoute(location.hash))
  window.addEventListener('hashchange', () => setRoute(parseRoute(location.hash)))
  return route
}
