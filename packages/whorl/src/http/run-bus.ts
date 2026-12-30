/**
 * Live deltas and tool progress, fanned out in-process.
 *
 * `model.output.delta` and `tool.progress` never touch the log — the only place
 * they are ever observable is the `sink` callback on the one in-flight `runTurn`/
 * `resumeTurn` call. So the request handler that starts or resumes a run
 * publishes here, keyed by conversation, and every SSE connection watching
 * that conversation subscribes to the same key. Durable events do not need
 * this — they are on the log, so any reader can see them by tailing it
 * (see `tail.ts`).
 */

import type { ClientEvent } from '../client/index.js'

/**
 * Receives each streamed client event published under a key.
 *
 * @stable
 */
export type RunBusListener = (event: ClientEvent) => void

/**
 * Fan-out for transient client events, as an interface so a host can swap in
 * one that crosses processes (Redis, NATS). It may lose events: a later durable
 * event supersedes every delta, and a tool's progress is a hint nothing depends
 * on. So a lossy transport is a valid implementation.
 *
 * @stable
 */
export interface DeltaBus {
  /** Returns an unsubscribe function. */
  subscribe(key: string, listener: RunBusListener): () => void
  publish(key: string, event: ClientEvent): void
}

/**
 * A delta bus that hands a run's streamed deltas to every listener in this process.
 *
 * @stable
 */
export class RunBus implements DeltaBus {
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
