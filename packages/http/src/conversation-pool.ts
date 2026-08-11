/**
 * One open `ConversationWriter` per conversation, for the life of the process.
 *
 * `openConversation` bumps the stream's epoch, fencing any writer already
 * open on it. Calling it fresh per request would fence the host's own
 * previous request out on the second call. Keeping one writer per
 * conversation and handing back the cached one is the only way a host can
 * safely serve more than one request against the same conversation.
 *
 * No idle eviction — a writer, once opened, stays open until `closeAll`
 * (graceful shutdown). An idle-close policy is a real question for a
 * long-running multi-tenant deployment, but there is no usage data yet to
 * size one against.
 *
 * There is one eviction path: `evict`, for a writer another process has
 * fenced. Without it, the first time a second host opens the same
 * conversation, this host's cached writer fails every request forever.
 */

import {
  ConversationWriter,
  openConversation,
  type ConversationWriterOptions,
} from '@rharvey/whorl-conversation'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'

function poolKey(scope: ConversationScope): string {
  return `${scope.tenantId}:${scope.conversationId}`
}

export class ConversationPool {
  readonly #driver: StorageDriver
  readonly #options: ConversationWriterOptions
  readonly #writers = new Map<string, Promise<ConversationWriter>>()

  constructor(driver: StorageDriver, options: ConversationWriterOptions) {
    this.#driver = driver
    this.#options = options
  }

  /** Opens the writer on first use for this conversation; returns the cached one after. */
  get(scope: ConversationScope): Promise<ConversationWriter> {
    const key = poolKey(scope)
    let writer = this.#writers.get(key)
    if (writer === undefined) {
      const opening = openConversation(this.#driver, scope, this.#options)
      writer = opening
      this.#writers.set(key, opening)
      // A failed open must not stay cached — one transient driver error would
      // otherwise make every later request for this conversation fail with
      // the same stale rejection. Drop it so the next request retries.
      void opening.catch(() => {
        if (this.#writers.get(key) === opening) this.#writers.delete(key)
      })
    }
    return writer
  }

  /**
   * Drops the cached writer so the next `get` opens a fresh one. For a writer
   * another process has fenced — the fenced handle is closed in the
   * background, and whatever its close throws is swallowed, because a dead
   * writer's cleanup must not take a live request down.
   */
  evict(scope: ConversationScope): void {
    const key = poolKey(scope)
    const writer = this.#writers.get(key)
    if (writer === undefined) return
    this.#writers.delete(key)
    void writer
      .then((opened) => opened.close())
      .catch(() => {
        // Already fenced or already closed — either way, gone.
      })
  }

  async closeAll(): Promise<void> {
    const pending = [...this.#writers.values()]
    this.#writers.clear()
    // A writer whose open failed has nothing to close — skip it.
    const settled = await Promise.allSettled(pending)
    const writers = settled
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value)
    await Promise.all(writers.map((writer) => writer.close()))
  }
}
