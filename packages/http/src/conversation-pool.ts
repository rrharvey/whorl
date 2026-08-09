/**
 * One open `ConversationWriter` per conversation, for the life of the process.
 *
 * `openConversation` bumps the stream's epoch, fencing any writer already
 * open on it. Calling it fresh per request would fence the host's own
 * previous request out on the second call. Keeping one writer per
 * conversation and handing back the cached one is the only way a host can
 * safely serve more than one request against the same conversation.
 *
 * No eviction here — a writer, once opened, stays open until `closeAll`
 * (graceful shutdown). An idle-close policy is a real question for a
 * long-running multi-tenant deployment, but there is no usage data yet to
 * size one against.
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
