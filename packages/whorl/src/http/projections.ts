/**
 * Keeps the host's projections on the conversations it is writing.
 *
 * A projection reads a conversation only while something has told it to follow
 * that conversation, and each one followed costs a discovery loop and a
 * subscription. So a host follows a conversation when it opens a writer on it,
 * and lets go once the pool has closed that writer. Letting go loses nothing:
 * the saved checkpoint is where the next follow starts.
 *
 * The sweep asks the pool what is still open rather than being told of each
 * close, so a writer that went away for another reason, such as another process
 * taking the conversation over, is let go of the same way.
 *
 * A projection reports its own failures through its `onError`. Nothing here
 * waits on one or fails because of one, so a broken projection never costs a
 * request.
 */

import type { ConversationScope, Projection, StorageDriver } from '../log/index.js'
import { readerLag } from '../log/index.js'
import { streamKey } from '../log/stream.js'

interface Followed {
  readonly scope: ConversationScope
  following: boolean
  /**
   * Every follow and unfollow of this conversation, one after another. An
   * unfollow closes every stream of its conversation, so a follow that ran
   * beside it could have its own streams closed under it.
   */
  work: Promise<void>
}

export class FollowedConversations {
  readonly #driver: StorageDriver
  readonly #projections: readonly Projection[]
  readonly #followed = new Map<string, Followed>()

  constructor(driver: StorageDriver, projections: readonly Projection[]) {
    this.#driver = driver
    this.#projections = projections
  }

  /** Starts every projection on this conversation, unless they are on it already. */
  follow(scope: ConversationScope): void {
    if (this.#projections.length === 0) return
    const key = conversationKey(scope)
    const held = this.#followed.get(key)
    if (held?.following === true) return
    const followed = held ?? { scope, following: false, work: Promise.resolve() }
    followed.following = true
    this.#followed.set(key, followed)
    followed.work = followed.work.then(() =>
      this.#each((projection) => projection.followConversation(scope)),
    )
  }

  /**
   * Lets go of every conversation `isOpen` says no to. It starts the work and
   * does not wait for it, so a projection whose store has hung cannot stop the
   * sweep that called this from closing writers.
   */
  releaseIdle(isOpen: (scope: ConversationScope) => boolean): void {
    for (const [key, followed] of this.#followed) {
      if (!followed.following || isOpen(followed.scope)) continue
      followed.following = false
      followed.work = this.#letGo(key, followed)
    }
  }

  /**
   * Waits until every projection has read all of these conversations, then
   * stops them. For shutdown, where the last events of a run were written a
   * moment ago. A conversation left behind would catch up only when somebody
   * next wrote to it.
   */
  async close(finishing: readonly ConversationScope[]): Promise<void> {
    const scopes = new Map(finishing.map((scope) => [conversationKey(scope), scope]))
    await Promise.all(
      [...scopes].map(async ([key, scope]) => {
        await this.#followed.get(key)?.work
        await this.#each((projection) => this.#catchUp(projection, scope))
      }),
    )
    await this.#each((projection) => projection.stop())
  }

  async #letGo(key: string, followed: Followed): Promise<void> {
    await followed.work
    // One last look, for a run that started since the projection last looked for
    // new streams. Without it that run would wait for the next message to the
    // conversation before it was counted.
    await this.#each((projection) => projection.followConversation(followed.scope))
    await this.#each((projection) => projection.unfollowConversation(followed.scope))
    // Followed again while this was on its way: the next piece of work belongs
    // to this same entry, so it has to stay.
    if (!followed.following) this.#followed.delete(key)
  }

  async #catchUp(projection: Projection, scope: ConversationScope): Promise<void> {
    const streams = await this.#driver.listStreams(scope)
    await Promise.all(
      streams.map(async (stream) => {
        const { lag, tailSeq } = await readerLag(this.#driver, projection.reader, stream)
        if (lag > 0) await projection.waitFor(stream, tailSeq)
      }),
    )
  }

  /** Runs `use` on every projection. A failure is the projection's own to report. */
  async #each(use: (projection: Projection) => Promise<void>): Promise<void> {
    await Promise.allSettled(this.#projections.map(async (projection) => await use(projection)))
  }
}

/** The same length-prefixed key the pool uses, so no two conversations can share one. */
function conversationKey(scope: ConversationScope): string {
  return streamKey({ scope: 'conversation', ...scope })
}
