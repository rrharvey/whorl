/**
 * The `progress` function a turn hands the host code it runs: a tool's
 * handler, a hook, a reply check or a resolver.
 */

import type { JsonValue } from '../events/index.js'
import type { ResolverRegistry } from './resolver.js'
import type { RunWriter, StageRefs } from './writer.js'

/**
 * The most one progress report may hold, in bytes of JSON. Progress goes to
 * clients without a tag to redact by and never reaches the log, so a tool must
 * not be able to send its result this way.
 */
const MAX_PROGRESS_BYTES = 4096

/** Progress for one piece of work, open from when it starts until it ends. */
export interface OpenProgress {
  readonly send: (data: JsonValue) => void
  /** Ends it. Code that outlives its work can send nothing more. */
  readonly end: () => void
}

/**
 * Opens progress for one piece of work. `refs` names the step, and the tool
 * call when a tool's handler is the one that sends it.
 *
 * The event holds a copy of `data`, so code that goes on changing the object
 * it passed does not change what was sent.
 */
export function openProgress(run: RunWriter, refs: StageRefs): OpenProgress {
  let ended = false
  return {
    send(data) {
      if (!ended) run.progress(copyOf(data), refs)
    },
    end() {
      ended = true
    },
  }
}

/** Runs `work` with a `progress` function that stops working once `work` has ended. */
export async function withProgress<T>(
  run: RunWriter,
  refs: StageRefs,
  work: (progress: OpenProgress['send']) => T | Promise<T>,
): Promise<T> {
  const progress = openProgress(run, refs)
  try {
    return await work(progress.send)
  } finally {
    progress.end()
  }
}

/**
 * The same resolvers, with each `resolve` able to send progress on this run.
 *
 * Slot reads and writes also happen outside a turn, where nobody is watching a
 * run, so the code that calls a resolver does not know of one. The turn wraps
 * the registry once instead.
 */
export function resolversWithProgress(
  resolvers: ResolverRegistry,
  run: RunWriter,
  refs: StageRefs,
): ResolverRegistry {
  return {
    get(id) {
      const resolver = resolvers.get(id)
      if (resolver === undefined) return undefined
      return {
        id: resolver.id,
        version: resolver.version,
        resolve: (ref, versionId) =>
          withProgress(run, refs, (progress) => resolver.resolve(ref, versionId, { progress })),
      }
    },
  }
}

function copyOf(data: JsonValue): JsonValue {
  // Typed as always a string, but `undefined` for a function or `undefined`,
  // which untyped host code can pass.
  const json: string | undefined = JSON.stringify(data)
  if (json === undefined) throw new TypeError('progress must be a JSON value')
  const bytes = new TextEncoder().encode(json).byteLength
  if (bytes > MAX_PROGRESS_BYTES) {
    throw new RangeError(
      `progress is ${bytes} bytes of JSON, over the limit of ${MAX_PROGRESS_BYTES}`,
    )
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parsed from JSON just written
  return JSON.parse(json) as JsonValue
}
