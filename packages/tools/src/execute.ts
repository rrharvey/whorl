/**
 * Running a tool: the handler a host writes, and the registry the loop looks it
 * up in.
 *
 * Nothing here writes an event. The loop owns the `tool.call.*` lifecycle,
 * because the loop is what holds the writer and knows where the tier-1 barrier
 * goes. This file's job is narrower: turn a name and some arguments into a
 * result, or into an honest failure.
 *
 * A handler is given parsed arguments and never the raw JSON. Parsing happens
 * once, in {@link parseArguments}, so "the arguments never finished streaming"
 * is a condition the loop can see before it has written any intent record —
 * which is exactly the case the `unpaired-tool-call:dropped` deviation exists
 * for.
 */

import type { EffectfulTool, ReadOnlyTool, ToolDeclaration } from './declaration.js'
import type { EffectfulEvalSpec, ReadOnlyEvalSpec } from './eval.js'

/** The arguments a tool is called with, after parsing. */
export type ToolArguments = Readonly<Record<string, unknown>>

/**
 * What a handler is told about the call it is running.
 *
 * `idempotencyKey` is always present, whatever the tool declared. The
 * framework always generates one, for every tool call, and leaves it up to
 * the handler whether to use it — a key that appeared only for effectful
 * tools would make this a field a handler has to check for before it can
 * trust it's there.
 */
export interface ToolContext {
  readonly toolCallId: string
  readonly idempotencyKey: string
  /** Aborted when the run is cancelled. A handler that ignores it delays cancellation. */
  readonly signal?: AbortSignal
}

/**
 * What a tool answers with.
 *
 * `isError: true` is a result, not an exception: the tool ran and the world
 * said no. It becomes a `tool` node with `isError` set, so the model sees the
 * refusal rather than a silence it has to guess at. A thrown error is the other
 * thing — the tool did not get to answer — and becomes `tool.call.failed`.
 */
export interface ToolResult {
  readonly content: string
  readonly isError?: boolean
}

interface ToolHandlerBase {
  run(args: ToolArguments, context: ToolContext): Promise<ToolResult> | ToolResult
}

/**
 * A handler for a tool that changes the world, with the matching spec it may
 * carry.
 *
 * `evalSpec` is optional because eval is opt-in — see `eval.ts` for what a tool
 * that skips it gets.
 */
export interface EffectfulToolHandler extends ToolHandlerBase {
  readonly declaration: EffectfulTool
  readonly evalSpec?: EffectfulEvalSpec
}

/** A handler for a read-only tool, with the matching spec it may carry. */
export interface ReadOnlyToolHandler extends ToolHandlerBase {
  readonly declaration: ReadOnlyTool
  readonly evalSpec?: ReadOnlyEvalSpec
}

/**
 * A union rather than a generic, so the declaration and the spec cannot
 * disagree: an effectful tool may only be registered with an effectful spec.
 *
 * A generic would say the same thing at the call site and then lose it, because
 * `toolRegistry` takes a `readonly ToolHandler[]` and the parameter would widen
 * to `unknown` the moment two differently-shaped handlers went into one array.
 */
export type ToolHandler = EffectfulToolHandler | ReadOnlyToolHandler

/**
 * A failure with a code worth recording.
 *
 * Anything else a handler throws becomes `tool-failed`, which is honest but
 * says nothing. This is how a tool says `rate-limited` or `not-found` and has
 * it survive into the log where a projection can count it.
 */
export class ToolError extends Error {
  override readonly name = 'ToolError'
  readonly code: string
  readonly retriable: boolean

  constructor(
    code: string,
    message: string,
    options: { readonly retriable?: boolean; readonly cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
    this.retriable = options.retriable ?? false
  }
}

export interface ToolRegistry {
  /** Undefined for a name nothing declared. The model can and does invent them. */
  get(name: string): ToolHandler | undefined
  /** Every declaration, in the order the host gave them. This is what the renderer sends. */
  readonly declarations: readonly ToolDeclaration[]
}

/**
 * Builds a registry, refusing two handlers with the same name.
 *
 * A duplicate is a startup error rather than a last-one-wins, because the two
 * would differ in exactly the way that makes the wrong one being picked
 * invisible: same name, same schema, different effect.
 */
export function toolRegistry(handlers: readonly ToolHandler[]): ToolRegistry {
  const byName = new Map<string, ToolHandler>()
  for (const handler of handlers) {
    const { name } = handler.declaration
    if (byName.has(name)) {
      throw new TypeError(`two tools are declared with the name ${name}`)
    }
    byName.set(name, handler)
  }
  return {
    get: (name) => byName.get(name),
    declarations: handlers.map((handler) => handler.declaration),
  }
}

/** The empty registry, for a run with no tools. Shared, because it holds nothing. */
export const NO_TOOLS: ToolRegistry = toolRegistry([])

export type ArgumentsResult =
  | { readonly ok: true; readonly value: ToolArguments }
  | { readonly ok: false; readonly reason: string }

/**
 * Parses a call's arguments, and says why not when it cannot.
 *
 * Returned rather than thrown. "The model's JSON did not finish" is a normal
 * thing that happens on a truncated stream, and the loop has a specific answer
 * for it — drop the call — rather than a failure to report.
 *
 * Empty text parses as `{}`. A tool that takes no arguments is a real tool, and
 * providers differ about whether they send `{}` or nothing at all.
 */
export function parseArguments(text: string): ArgumentsResult {
  const trimmed = text.trim()
  if (trimmed === '') return { ok: true, value: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'unparsable JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'tool arguments must be a JSON object' }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { ok: true, value: parsed as ToolArguments }
}
