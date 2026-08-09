/**
 * Live deltas, fanned out in-process.
 *
 * `model.output.delta` never touches the log — the only place it is ever
 * observable is the `sink` callback on the one in-flight `runTurn`/
 * `resumeTurn` call. So the request handler that starts or resumes a run
 * publishes here, keyed by conversation, and every SSE connection watching
 * that conversation subscribes to the same key. Durable events do not need
 * this — they are visible to any reader independently, by polling the log
 * (see `tail.ts`).
 */

import type { ClientEvent } from '@rharvey/whorl-client'

export type RunBusListener = (event: ClientEvent) => void

export class RunBus {
  readonly #subscribers = new Map<string, Set<RunBusListener>>()

  /** Returns an unsubscribe function. */
  subscribe(key: string, listener: RunBusListener): () => void {
    let listeners = this.#subscribers.get(key)
    if (listeners === undefined) {
      listeners = new Set()
      this.#subscribers.set(key, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.#subscribers.delete(key)
    }
  }

  publish(key: string, event: ClientEvent): void {
    for (const listener of this.#subscribers.get(key) ?? []) listener(event)
  }
}
