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
  /**
   * How many of this tool's newest successful results stay in the request when
   * old turns are trimmed to fit the budget. Left out, its results are trimmed
   * like any other turn.
   */
  readonly keepNewestResults?: number
  /**
   * Asks the provider to guarantee that every call's arguments match
   * `inputSchema`. Every object in the schema must then set
   * `additionalProperties: false`, and `defineAgent` throws when one does not.
   */
  readonly strict?: boolean
  run(args: ToolArguments, context: ToolContext): ToolOutcome | Promise<ToolOutcome>
}

/** A tool that only reads, such as a clock or a search. */
export interface ReadOnlyToolSpec extends ToolSpecBase {
  readonly effectful?: false
  /**
   * Lets this tool's calls run at the same time as other calls in the step
   * whose tools also set it, up to the agent's `toolConcurrency`. Each such
   * call reads the conversation as it stood before the first of them, so it
   * does not see the others' results. Set it only on a tool that is safe to
   * run beside itself and the others.
   */
  readonly concurrent?: boolean
}

/** A tool that changes something outside the conversation, such as sending an email. */
export interface EffectfulToolSpec extends ToolSpecBase {
  readonly effectful: true
  /** Whether calling `run` again with the same arguments after a crash is safe. */
  readonly honorsIdempotencyKey: boolean
  /** An effectful call always runs alone. */
  readonly concurrent?: never
}

/** What `tool` needs to build a tool: its name, description, input schema and `run` function. */
export type ToolSpec = ReadOnlyToolSpec | EffectfulToolSpec

function toResult(outcome: ToolOutcome): ToolResult {
  return typeof outcome === 'string' ? { content: outcome } : outcome
}

/**
 * Builds a tool the model can call from a name, a description, a JSON schema
 * and a function. `run` may return the text the model reads, or a full result.
 */
export function tool(spec: ToolSpec): ToolHandler {
  async function run(args: ToolArguments, context: ToolContext): Promise<ToolResult> {
    return toResult(await spec.run(args, context))
  }

  const keep = {
    ...(spec.keepNewestResults === undefined ? {} : { keepNewestResults: spec.keepNewestResults }),
    // Written only when true, so a tool that never asked carries no field.
    ...(spec.strict === true ? { strict: true } : {}),
  }
  if (spec.effectful === true) {
    // The type refuses this, but a plain JavaScript config can still pass it,
    // and a dropped flag would leave the host thinking the calls overlap.
    if ((spec as { readonly concurrent?: unknown }).concurrent !== undefined) {
      throw new TypeError(`${spec.name}: concurrent must be absent on an effectful tool`)
    }
    return {
      declaration: {
        name: spec.name,
        description: spec.description,
        inputSchema: spec.inputSchema,
        schemaVersion: '1',
        effectful: true,
        honorsIdempotencyKey: spec.honorsIdempotencyKey,
        ...keep,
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
      ...keep,
      ...(spec.concurrent === true ? { concurrent: true } : {}),
    },
    run,
  }
}
