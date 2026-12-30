/**
 * The `progress` function a tool's handler is given.
 */

import type { JsonValue } from '../events/index.js'
import type { RunWriter, StageRefs } from './writer.js'

/**
 * The most one progress report may hold, in bytes of JSON. Progress goes to
 * clients without a tag to redact by and never reaches the log, so a tool must
 * not be able to send its result this way.
 */
const MAX_PROGRESS_BYTES = 4096

/** One call's progress, open from when its handler starts until the call ends. */
export interface CallProgress {
  readonly send: (data: JsonValue) => void
  /** Ends it. A handler that outlives its call can send nothing more. */
  readonly end: () => void
}

/**
 * Opens progress for one call. `refs` must name the call.
 *
 * The event holds a copy of `data`, so a handler that goes on changing the
 * object it passed does not change what was sent.
 */
export function callProgress(run: RunWriter, refs: StageRefs): CallProgress {
  let index = 0
  let ended = false
  return {
    send(data) {
      if (ended) return
      run.progress(index, copyOf(data), refs)
      index += 1
    },
    end() {
      ended = true
    },
  }
}

function copyOf(data: JsonValue): JsonValue {
  // Typed as always a string, but `undefined` for a function or `undefined`,
  // which untyped host code can pass.
  const json: string | undefined = JSON.stringify(data)
  if (json === undefined) throw new TypeError('tool progress must be a JSON value')
  const bytes = new TextEncoder().encode(json).byteLength
  if (bytes > MAX_PROGRESS_BYTES) {
    throw new RangeError(
      `tool progress is ${bytes} bytes of JSON, over the limit of ${MAX_PROGRESS_BYTES}`,
    )
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parsed from JSON just written
  return JSON.parse(json) as JsonValue
}
