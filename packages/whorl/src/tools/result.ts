/**
 * Checks what a tool's `run` returned before anything records it.
 *
 * The types say `run` returns a `ToolResult`, but Node runs a TypeScript
 * config without checking its types, and a JavaScript config has none. A plain
 * object that got through would reach the model as the word "undefined".
 */

import type { ToolResult } from './declaration.js'

/** What the model reads when `run` returned nothing to read. */
const NOTHING_RETURNED = 'The tool ran and returned nothing.'

/** Every field of `ToolResult`. The type makes a missing or misspelled one an error. */
const RESULT_FIELDS: Readonly<Record<keyof ToolResult, true>> = {
  content: true,
  isError: true,
  files: true,
  endTurn: true,
  slots: true,
}

/**
 * Turns whatever a handler returned into a `ToolResult` the model can read.
 *
 * A result whose `content` is text is returned as it is. Any other value
 * becomes JSON text, and nothing at all becomes a sentence that says so. An
 * object made only of `ToolResult` fields keeps the others, and its `content`
 * alone is converted.
 *
 * These are not failures, because the tool has already run. A model told that
 * a sent email failed would send it again. Only a value with no JSON form
 * throws, such as a function or an object that contains itself.
 *
 * @internal
 */
export function toToolResult(name: string, returned: unknown): ToolResult {
  if (typeof returned === 'object' && returned !== null) {
    if ('content' in returned && typeof returned.content === 'string') {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `content` was the one required field
      return returned as ToolResult
    }
    const fields = Object.keys(returned)
    if (fields.length > 0 && fields.every((field) => Object.hasOwn(RESULT_FIELDS, field))) {
      const content = 'content' in returned ? returned.content : undefined
      return { ...returned, content: asText(name, content) }
    }
  }
  return { content: asText(name, returned) }
}

function asText(name: string, value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return NOTHING_RETURNED
  let text: string | undefined
  let reason = `a ${typeof value} has no JSON form`
  try {
    // Typed as a string, but `undefined` for a function or a symbol.
    text = JSON.stringify(value)
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error)
  }
  if (text === undefined) {
    throw new TypeError(
      `${name} ran, but what it returned cannot be turned into text: ${reason}. ` +
        'Return a string, a { content } object, or a value JSON can hold',
    )
  }
  return text
}
