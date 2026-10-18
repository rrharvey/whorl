/**
 * `tool`: write a name, a description, a schema, and a function — get back
 * the `ToolHandler` shape `@rrharvey/whorl-tools` actually wants.
 *
 * `ToolHandler`'s `effectful: true` and `effectful: false` are two different
 * interfaces on purpose (`honorsIdempotencyKey` only makes sense on the
 * former), which is correct for the framework and one more thing to get right
 * for a tool that just reads something. This flattens it: leave `effectful`
 * off for a read-only tool, or set it and answer `honorsIdempotencyKey`
 * alongside it.
 */

import type { ToolArguments, ToolContext, ToolHandler, ToolResult } from '@rrharvey/whorl-tools'

/** What `run` may answer with. A plain string is shorthand for `{ content: string }`. */
export type ToolOutcome = ToolResult | string

interface ToolSpecBase {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  run(args: ToolArguments, context: ToolContext): ToolOutcome | Promise<ToolOutcome>
}

export interface ReadOnlyToolSpec extends ToolSpecBase {
  readonly effectful?: false
}

export interface EffectfulToolSpec extends ToolSpecBase {
  readonly effectful: true
  /** Whether calling `run` again with the same arguments after a crash is safe. */
  readonly honorsIdempotencyKey: boolean
}

export type ToolSpec = ReadOnlyToolSpec | EffectfulToolSpec

function toResult(outcome: ToolOutcome): ToolResult {
  return typeof outcome === 'string' ? { content: outcome } : outcome
}

export function tool(spec: ToolSpec): ToolHandler {
  async function run(args: ToolArguments, context: ToolContext): Promise<ToolResult> {
    return toResult(await spec.run(args, context))
  }

  if (spec.effectful === true) {
    return {
      declaration: {
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema,
        schemaVersion: '1',
        effectful: true,
        honorsIdempotencyKey: spec.honorsIdempotencyKey,
      },
      run,
    }
  }
  return {
    declaration: {
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      schemaVersion: '1',
      effectful: false,
    },
    run,
  }
}
