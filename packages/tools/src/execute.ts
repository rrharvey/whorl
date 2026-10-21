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

import type {
  ContentPart,
  ConversationId,
  NodeId,
  PrincipalId,
  RunId,
  TenantId,
} from '@rrharvey/whorl-events'
import type { EffectfulTool, ReadOnlyTool, ToolDeclaration, ToolResult } from './declaration.js'
import type { EffectfulEvalSpec, ReadOnlyEvalSpec } from './eval.js'

/** The arguments a tool is called with, after parsing. */
export type ToolArguments = Readonly<Record<string, unknown>>

/**
 * Which conversation a call belongs to, and under which tenant.
 *
 * The same two fields the storage layer keys every stream by, so a handler can
 * hand this straight to a driver or to its own tenant-keyed store. It is
 * written out here because this package sits below the one that defines the
 * storage layer's copy.
 */
export interface ToolScope {
  readonly tenantId: TenantId
  readonly conversationId: ConversationId
}

/**
 * One message on the path a call was made from, as the conversation tree holds
 * it.
 *
 * Three fields of the tree's message node, copied out. The run hands over
 * copies so a handler cannot change the tree the next step is built from.
 * `parts` are the parts the log recorded. A large one is a `ref` with a uri,
 * and a secret is `dropped`, so a handler reading text checks `kind` first.
 */
export interface ToolPathMessage {
  readonly nodeId: NodeId
  readonly role: 'user' | 'assistant' | 'system' | 'tool'
  readonly parts: readonly ContentPart[]
}

/**
 * What a handler is told about the call it is running.
 *
 * `idempotencyKey` is always present, whatever the tool declared. The
 * framework always generates one, for every tool call, and leaves it up to
 * the handler whether to use it — a key that appeared only for effectful
 * tools would make this a field a handler has to check for before it can
 * trust it's there.
 *
 * `scope`, `runId`, `principal` and `path` say whose turn this is. One
 * registry serves every turn a host runs, for every tenant, so these fields
 * are the only way a handler learns which tenant's data to read. They are
 * always present for the same reason the key is.
 */
export interface ToolContext {
  readonly toolCallId: string
  readonly idempotencyKey: string
  /** Aborted when the run is cancelled. A handler that ignores it delays cancellation. */
  readonly signal?: AbortSignal
  /**
   * Where a handler records what it spends: model calls of its own, and paid
   * services that are not models. Spend a handler makes without it reaches no
   * record, so no metrics row and no spend cap can see it.
   */
  readonly meter: ToolMeter
  /** The tenant and conversation the run belongs to. */
  readonly scope: ToolScope
  /** The run that asked for this call. A resumed run keeps the id it started with. */
  readonly runId: RunId
  /**
   * Who the run is acting for: the principal on the command that started the
   * run, or on the one that resumed it after a client-side tool answered. It is
   * the host's own stand-in ID, never a name or an email.
   */
  readonly principal: PrincipalId
  /**
   * The conversation from its first message down to the head, oldest first,
   * as it stands when this call starts. It ends at the assistant message that
   * asked for the call, or at the result of the call before it in the same
   * step. The user message the turn answers is the last `user` entry.
   */
  readonly path: readonly ToolPathMessage[]
}

/**
 * Token counts for one model call a tool made.
 *
 * The same shape the run records for its own model calls, so the metrics
 * projection meters a tool's call exactly as it meters the run's. It is written
 * out here because this package sits below the one that defines the run's copy.
 */
export interface ToolModelUsage {
  readonly normalized: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cacheReadTokens?: number
    readonly cacheWriteTokens?: number
  }
  /** The provider's own usage object, verbatim. Nothing in the framework reads it. */
  readonly provider: unknown
}

/**
 * A model call a tool is about to make. The metrics projection prices the call
 * by `providerId` and `model`, and the log keeps `body` as the record of what
 * the model was asked.
 */
export interface ToolModelRequest {
  readonly providerId: string
  readonly model: string
  /**
   * The request the tool built, as JSON text: the prompt, the data in it, and
   * the settings that shape the answer. The meter writes it to the log before
   * `send` runs, so a call cannot go out unrecorded. It also records the text's
   * UTF-8 length as `renderedBytes`, the field the run's own requests carry.
   *
   * This is the body the tool hands over, not the bytes on the wire. A client
   * library may reshape it on the way out, so send the library the same
   * object this text came from.
   */
  readonly body: string
  /**
   * What the call is for, such as `fit-score` or `extract`, so a reader can tell
   * one kind of call from another without parsing its body. The meter records
   * it on `model.request.started`, and the metrics row for the call carries it.
   * At most 64 characters, and never empty. The meter refuses anything else
   * with a `TypeError` before the call goes out.
   */
  readonly purpose?: string
}

/** What a tool's model call came back with. `value` goes back to the tool untouched. */
export interface ToolModelReply<T> {
  readonly value: T
  readonly usage: ToolModelUsage
  /**
   * The provider's response, as JSON text. The meter writes it on
   * `model.response.completed`, so the log holds what the model answered as well
   * as what it was asked. It is required for the reason the request body is: a
   * call cannot come back unrecorded.
   *
   * Keep it whole, including an answer the tool goes on to reject. An answer
   * that fails the tool's own checks is the one a reader most wants to see, and
   * its usage is still spend.
   */
  readonly body: string
  /** Why the model stopped. Defaults to `end`, which is what a call that does not generate text does. */
  readonly stopReason?: 'end' | 'max-tokens' | 'stop-sequence' | 'tool-use' | 'other'
  /** When the first and last tokens arrived, if the tool streamed and measured them. */
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
}

/**
 * Records the spend one tool call makes.
 *
 * A model call goes through {@link ToolMeter.model}, which writes it to a run
 * of its own beneath the run that called the tool, the way a compaction's
 * summary is written. Anything else that costs money goes through
 * {@link ToolMeter.spend}, which rides on the tool call's own outcome event.
 * Both record quantities. Neither records money, because prices change and a
 * dollar figure in a permanent event would be wrong the first time one did.
 */
export interface ToolMeter {
  /**
   * Runs one model call and records it.
   *
   * `send` makes the call and returns its value with the usage the provider
   * reported and the response body. The request is recorded before `send`
   * runs and the response after it returns. When `send` throws, the failure is recorded and the
   * error is rethrown to the tool unchanged. A {@link ToolError} keeps its
   * code on the record.
   *
   * Calls made at the same time run one after another. A run's steps are
   * sequential, and each model call is one step of the run that records them.
   */
  model<T>(
    request: ToolModelRequest,
    send: (signal: AbortSignal | undefined) => Promise<ToolModelReply<T>>,
  ): Promise<T>
  /**
   * Records spend that is not a model call, such as one paid search query.
   *
   * `meter` names what was used, like `search/query`. A host's price sheet
   * prices it by that name. Calls with the same name add up, so the tool call's
   * outcome event carries one quantity per name.
   */
  spend(meter: string, quantity: number): void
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
