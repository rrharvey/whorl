/**
 * One open `ConversationWriter` per conversation, handed out under a lease.
 *
 * `openConversation` bumps the stream's epoch, so any writer already open
 * on it has its next write rejected. Calling it fresh per request would do that to the host's own
 * previous request out on the second call. Keeping one writer per
 * conversation and handing back the cached one is the only way a host can
 * safely serve more than one request against the same conversation.
 *
 * ## Why a lease and not just a writer
 *
 * A writer nothing is using is worth closing: it holds a folded tree that grows
 * with the conversation, a buffer, a driver handle, and an epoch. Closing one a
 * run still holds would fail that run's next append, so the pool has to know
 * which writers are free. A lease is how it knows. `lease` marks the entry in
 * use, `release` marks it done, and `closeIdle` only ever touches an entry with
 * no leases out.
 *
 * **The lease is not what makes this safe on its own. This is:** every writer in
 * this package comes from here — `openConversation` is called in this file and
 * nowhere else — so every write goes through a lease. The sweep is sound only
 * while that stays true. Handing a pooled writer to something that outlives its
 * lease would break it, and that shape does exist elsewhere in the codebase:
 * `expireSuspension` writes through a `ConversationWriter` its caller supplies.
 * Nothing here does that.
 *
 * A lease that is never released pins its writer for the life of the process,
 * which is exactly what every writer did before leases existed. Forgetting one
 * costs memory and never correctness.
 *
 * ## Sweeping without a clock
 *
 * `closeIdle` closes every unleased entry that has not been leased since the
 * last call, and gives the rest one more chance. So a writer unused between two
 * consecutive sweeps goes, and one survives between one and two intervals after
 * its last use. That imprecision is fine for a cache and it buys a pool with no
 * timestamps and no clock to inject.
 *
 * When to sweep is not this file's business. `createHttpHost` owns the timer,
 * and a host that sets no interval keeps every writer, as before.
 *
 * There is one other way out: a lease's `evict`, for a writer another process
 * has taken over. Without it, the first time a second host opens the same
 * conversation, this host's cached writer fails every request forever.
 */

import {
  ConversationWriter,
  openConversation,
  type ConversationWriterOptions,
} from '../conversation/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { streamKey } from '../log/stream.js'

/**
 * The parts are length-prefixed by `streamKey`. A plain `tenant:conversation`
 * join would give tenant `a` with conversation `b:c` the writer of tenant
 * `a:b` with conversation `c`, and with it that tenant's whole conversation.
 */
function poolKey(scope: ConversationScope): string {
  return streamKey({ scope: 'conversation', ...scope })
}

/** A writer, plus the caller's promise to say when it is done with it. */
export interface ConversationLease {
  readonly conversation: ConversationWriter
  /**
   * Idempotent. Releasing twice must not drop the count below what is really
   * out, or a sweep would close a writer another caller still holds.
   */
  release(): void
  /**
   * Drops this writer from the pool so the next `lease` opens a fresh one. For
   * a writer another process has taken over. The old handle is closed in the
   * background, and whatever its close throws is swallowed, because a dead
   * writer's cleanup must not take a live request down.
   *
   * Only this writer goes. Several requests can find the same writer dead, and
   * the later ones must not close the replacement the first one opened, because
   * a run may already be writing through it.
   *
   * Other leases are ignored on purpose. A writer that was taken over is
   * already useless to whoever holds it.
   */
  evict(): void
}

interface Entry {
  readonly opening: Promise<ConversationWriter>
  /** How many callers hold this writer right now. */
  leases: number
  /** Set by `lease`, cleared by a sweep — the second chance. */
  usedSinceSweep: boolean
}

export class ConversationPool {
  readonly #driver: StorageDriver
  readonly #options: ConversationWriterOptions
  readonly #entries = new Map<string, Entry>()

  constructor(driver: StorageDriver, options: ConversationWriterOptions) {
    this.#driver = driver
    this.#options = options
  }

  /**
   * Opens the writer on first use for this conversation; returns the cached one
   * after. The writer stays out of reach of `closeIdle` until the lease is
   * released.
   */
  async lease(scope: ConversationScope): Promise<ConversationLease> {
    const key = poolKey(scope)
    let entry = this.#entries.get(key)
    if (entry === undefined) {
      const opening = openConversation(this.#driver, scope, this.#options)
      entry = { opening, leases: 0, usedSinceSweep: true }
      this.#entries.set(key, entry)
      // A failed open must not stay cached — one transient driver error would
      // otherwise make every later request for this conversation fail with
      // the same stale rejection. Drop it so the next request retries.
      void opening.catch(() => {
        if (this.#entries.get(key) === entry) this.#entries.delete(key)
      })
    }

    const held = entry
    held.leases += 1
    held.usedSinceSweep = true
    let conversation: ConversationWriter
    try {
      conversation = await held.opening
    } catch (error) {
      // The open this lease was counting on never happened, so the count has to
      // come back down. The entry is already dropped by the catch above.
      held.leases -= 1
      throw error
    }

    let released = false
    return {
      conversation,
      release: () => {
        if (released) return
        released = true
        // The captured entry, not a fresh lookup: an eviction may have replaced
        // it, and this lease belongs to the writer it was taken against.
        held.leases -= 1
      },
      evict: () => {
        if (this.#entries.get(key) !== held) return
        this.#entries.delete(key)
        void conversation.close().catch(() => {
          // Already taken over or already closed — either way, gone.
        })
      },
    }
  }

  /**
   * Closes every writer nothing has leased since the previous call, and gives
   * every other unleased writer one more interval.
   *
   * A close that fails is swallowed per writer, the same as `evict`: one
   * conversation's bad handle must not stop the rest being reclaimed.
   */
  async closeIdle(): Promise<void> {
    const closing: Promise<unknown>[] = []
    // Deleting the current entry mid-iteration is fine for a `Map` — the
    // iterator carries on from where it was.
    for (const [key, entry] of this.#entries) {
      // In use right now. Its flag is already set — taking the lease set it —
      // so leaving the entry untouched gives it the fresh chance it deserves.
      if (entry.leases > 0) continue
      if (entry.usedSinceSweep) {
        entry.usedSinceSweep = false
        continue
      }
      this.#entries.delete(key)
      closing.push(
        entry.opening
          .then((opened) => opened.close())
          .catch(() => {
            // A writer that cannot be closed is still out of the pool.
          }),
      )
    }
    await Promise.all(closing)
  }

  /** Whether this pool holds a writer on the conversation, or is opening one. */
  has(scope: ConversationScope): boolean {
    return this.#entries.has(poolKey(scope))
  }

  async closeAll(): Promise<void> {
    const pending = [...this.#entries.values()].map((entry) => entry.opening)
    this.#entries.clear()
    // A writer whose open failed has nothing to close — skip it.
    const settled = await Promise.allSettled(pending)
    const writers = settled
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value)
    await Promise.all(writers.map((writer) => writer.close()))
  }
}
