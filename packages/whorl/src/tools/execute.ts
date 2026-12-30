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

import type { CalledSkill } from '../conversation/node.js'
import type {
  ContentPart,
  ConversationId,
  JsonValue,
  NodeId,
  PrincipalId,
  RunId,
  TenantId,
} from '../events/index.js'
import type { EffectfulTool, ReadOnlyTool, ToolDeclaration, ToolResult } from './declaration.js'
import type { EffectfulEvalSpec, ReadOnlyEvalSpec } from './eval.js'
import { strictSchemaIssues } from './strict.js'

/**
 * The arguments a tool is called with, after parsing.
 *
 * @stable
 */
export type ToolArguments = Readonly<Record<string, unknown>>

/**
 * Which conversation a call belongs to, and under which tenant.
 *
 * The same two fields the storage layer keys every stream by, so a handler can
 * hand this straight to a driver or to its own tenant-keyed store. It is
 * written out here because this package sits below the one that defines the
 * storage layer's copy.
 *
 * @stable
 */
export interface ToolScope {
  readonly tenantId: TenantId
  readonly conversationId: ConversationId
}

/**
 * One message on the path a call was made from, as the conversation tree holds
 * it.
 *
 * Fields of the tree's message node, copied out. The run hands over copies so
 * a handler cannot change the tree the next step is built from. `parts` are
 * the parts the log recorded. A large one is a `ref` with a uri, and a secret
 * is `dropped`, so a handler reading text checks `kind` first.
 *
 * The tool fields let a handler find its own earlier results. An `assistant`
 * message names the calls it asked for in `toolCalls`, and a `tool` message
 * names the call it answers in `toolCallId`. A tool that should not repeat
 * itself in one conversation, such as one that opens a note already open,
 * matches the two to find the results it gave before.
 *
 * @stable
 */
export interface ToolPathMessage {
  readonly nodeId: NodeId
  readonly role: 'user' | 'assistant' | 'system' | 'tool'
  readonly parts: readonly ContentPart[]
  /** The skills the person called with a `user` message. Absent when they called none. */
  readonly skills?: readonly CalledSkill[]
  /** The calls an `assistant` message asked for. Absent when it asked for none. */
  readonly toolCalls?: readonly ToolPathCall[]
  /** The call a `tool` message answers. */
  readonly toolCallId?: string
  /** Set on a `tool` message whose result was a failure. */
  readonly isError?: boolean
}

/**
 * One call an assistant message asked for: its id and the tool's name.
 *
 * @stable
 */
export interface ToolPathCall {
  readonly toolCallId: string
  readonly name: string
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
 *
 * Whorl records the call's arguments, its result and how long it took, and
 * nothing the handler does inside it. A handler that calls a model or a paid
 * service of its own keeps that record in the host's own store. `runId` and
 * `toolCallId` are the keys that join such a record back to the log.
 *
 * @stable
 */
export interface ToolContext<HostContext = unknown> {
  readonly toolCallId: string
  readonly idempotencyKey: string
  /**
   * Aborted when the run is cancelled, or when this call or the turn runs out
   * of time. A handler that ignores it delays cancellation. On a time limit
   * the run stops waiting for it.
   */
  readonly signal?: AbortSignal
  /** The tenant and conversation the run belongs to. */
  readonly scope: ToolScope
  /** The run that asked for this call. A resumed run keeps the id it started with. */
  readonly runId: RunId
  /**
   * Which step of the run asked for this call, counting from 0. A tool that
   * expects to be called on a given step can tell when it was called later.
   */
  readonly stepIndex: number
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
   * step. A call that runs at the same time as others reads the path from
   * before all of them, so it ends at the assistant message. The user message
   * the turn answers is the last `user` entry.
   */
  readonly path: readonly ToolPathMessage[]
  /**
   * The value the host passed for this turn as `hostContext`, such as a
   * database handle or the signed-in user's record. `undefined` when the host
   * passed none. Whorl never writes it to the log.
   */
  readonly host: HostContext
  /**
   * Tells connected clients what this call is doing, such as
   * `progress({ phase: 'reading', done: 3, of: 8 })`. Whorl does not read
   * `data`. The host and its client agree on its shape.
   *
   * Every client on the conversation receives `data` as written, with nothing
   * withheld, so never put in it anything the user may not see. It is a hint
   * about a running call: it never enters the log, the model never sees it,
   * and a client that connects later never gets it.
   *
   * Throws when `data` is not JSON, or is over 4,096 bytes of it. Does nothing
   * once the call has ended, or in a `needsApproval` check, which comes before
   * the call starts.
   */
  readonly progress: (data: JsonValue) => void
}

interface ToolHandlerBase {
  run(args: ToolArguments, context: ToolContext): Promise<ToolResult> | ToolResult
  /**
   * Whether a person must approve a call before it runs. `true` asks for every
   * call. A function asks only when it answers `true`, and is handed the
   * call's arguments and the same context `run` would get. Left out, no call
   * asks.
   *
   * A call that asks pauses the run before it starts and writes `run.paused`
   * with `waitingFor: "approval"`. The answer comes back through `resumeTurn`
   * as a `decision`. A yes runs the call, and a no gives the model an error
   * result that says the call was declined. Under a replay no call asks,
   * because the recording answers it.
   *
   * Not part of what the model sees, so it does not move `schemaVersion`.
   */
  readonly needsApproval?: ApprovalRule
  /**
   * How long one call may take, in milliseconds. Wins over the agent's
   * `toolTimeoutMs`. When it runs out, the call's signal aborts, the run stops
   * waiting, and the call fails with the code `tool-timeout`. A handler that
   * ignores its signal keeps running, and its answer is dropped.
   *
   * Not part of what the model sees, so it does not move `schemaVersion`.
   */
  readonly timeoutMs?: number
}

/**
 * When a call to a tool needs a person's approval: always, or when a function
 * of the call's arguments and context says so.
 *
 * @stable
 */
export type ApprovalRule =
  | boolean
  | ((args: ToolArguments, context: ToolContext) => boolean | Promise<boolean>)

/**
 * A handler for a tool that changes the world, with the matching spec it may
 * carry.
 *
 * `evalSpec` is optional because eval is opt-in — see `eval.ts` for what a tool
 * that skips it gets.
 *
 * @stable
 */
export interface EffectfulToolHandler extends ToolHandlerBase {
  readonly declaration: EffectfulTool
  readonly evalSpec?: EffectfulEvalSpec
}

/**
 * A handler for a read-only tool, with the matching spec it may carry.
 *
 * @stable
 */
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
 *
 * @stable
 */
export type ToolHandler = EffectfulToolHandler | ReadOnlyToolHandler

/**
 * A failure with a code worth recording.
 *
 * Anything else a handler throws becomes `tool-failed`, which is honest but
 * says nothing. This is how a tool says `rate-limited` or `not-found` and has
 * it survive into the log where a projection can count it.
 *
 * @advanced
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

/**
 * Finds the handler for a tool name, and lists every tool declaration for the
 * request sent to the model.
 *
 * @stable
 */
export interface ToolRegistry {
  /** Undefined for a name nothing declared. The model can and does invent them. */
  get(name: string): ToolHandler | undefined
  /** Every declaration, in the order the host gave them. This is what the renderer sends. */
  readonly declarations: readonly ToolDeclaration[]
}

/**
 * Builds a registry, refusing two handlers with the same name, and a strict
 * tool whose schema has an object without `additionalProperties: false`.
 *
 * A duplicate is a startup error rather than a last-one-wins, because the two
 * would differ in exactly the way that makes the wrong one being picked
 * invisible: same name, same schema, different effect. A strict tool with an
 * open object is a startup error because the provider would refuse every
 * request that offers it.
 *
 * @stable
 */
export function toolRegistry(handlers: readonly ToolHandler[]): ToolRegistry {
  const byName = new Map<string, ToolHandler>()
  for (const handler of handlers) {
    const { name } = handler.declaration
    if (byName.has(name)) {
      throw new TypeError(`two tools are declared with the name ${name}`)
    }
    if (handler.declaration.strict === true) {
      const issues = strictSchemaIssues(handler.declaration.inputSchema)
      if (issues.length > 0) {
        throw new TypeError(`strict tool ${name} has an open object:\n- ${issues.join('\n- ')}`)
      }
    }
    byName.set(name, handler)
  }
  return {
    get: (name) => byName.get(name),
    declarations: handlers.map((handler) => handler.declaration),
  }
}

/**
 * The empty registry, for a run with no tools. Shared, because it holds nothing.
 *
 * @internal
 */
export const NO_TOOLS: ToolRegistry = toolRegistry([])

/**
 * The arguments of a tool call, parsed, or the reason they could not be.
 *
 * @internal
 */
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
 *
 * @internal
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
