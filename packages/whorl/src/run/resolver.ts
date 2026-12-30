/**
 * The resolver contract: host code that turns a slot member's `ref` into
 * the text the model sees.
 *
 * Same input, same version, always the same output. That's what lets a
 * pinned `contentHash` mean something later.
 *
 * `resolve` is async because real resolvers read files or call a service.
 * It never runs inside `decide` (which is synchronous) — it runs once per
 * step, right before `decide`.
 */

import type { ContentPart, JsonValue } from '../events/index.js'

/**
 * What a resolver is given beside the reference.
 *
 * @stable
 */
export interface ResolverContext {
  /**
   * Tells the clients on this conversation what the resolver is doing, such as
   * `progress({ label: 'Loading your plan' })`. Works as `progress` on a
   * tool's context does. Does nothing outside a turn, such as when the host
   * writes a slot itself or the dev tools read one back.
   */
  readonly progress: (data: JsonValue) => void
}

/**
 * For a resolver called outside a turn, where no client is watching a run.
 *
 * @internal
 */
export const OUTSIDE_A_TURN: ResolverContext = { progress: () => {} }

/**
 * Turns a reference stored in a slot into the content the model sees. A host
 * registers one resolver for each kind of reference it stores.
 *
 * @stable
 */
export interface Resolver {
  /** Matches a slot declaration's `resolver` field. */
  readonly id: string
  /** Combined with `id` as `id@version` on `context.assembled`'s `resolverVersions`. Bump for any output change. */
  readonly version: string
  /** The content must depend on `ref` and `versionId` alone. */
  resolve(ref: string, versionId: string, context: ResolverContext): Promise<ContentPart>
}

/**
 * Looks a resolver up by the id a slot declaration names.
 *
 * @stable
 */
export interface ResolverRegistry {
  get(id: string): Resolver | undefined
}

/**
 * Builds a registry. Throws if two resolvers share an id.
 *
 * @advanced
 */
export function resolverRegistry(resolvers: readonly Resolver[]): ResolverRegistry {
  const byId = new Map<string, Resolver>()
  for (const resolver of resolvers) {
    if (byId.has(resolver.id)) {
      throw new TypeError(`two resolvers are declared with the same id: ${resolver.id}`)
    }
    byId.set(resolver.id, resolver)
  }
  return { get: (id) => byId.get(id) }
}

/**
 * For a run with no `ref` slots, which needs no resolvers.
 *
 * @internal
 */
export const NO_RESOLVERS: ResolverRegistry = resolverRegistry([])
