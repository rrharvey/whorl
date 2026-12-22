/**
 * The tool declaration — host-authored, and the thing that has to exist before
 * the first tool does.
 *
 * Everything here is read at run time. `name`, `description`, `inputSchema` and
 * `strict` go out in every request; `effectful` and `honorsIdempotencyKey` decide where
 * the intent barrier goes and what resume does with a dangling record.
 *
 * {@link ToolResult} is here too, because what a tool answers with is part of
 * the same contract, and because both `execute.ts` and `eval.ts` need to name
 * it. This file imports nothing else from this package, so neither of them
 * ends up pointing at the other.
 *
 * What is deliberately *not* here: how a replay matches calls to this tool.
 * Those fields live in `eval.ts`, in a spec a host passes next to the
 * declaration at registration. Writing a tool should not require knowing how
 * replay works.
 */

import type { ContentPart } from '../events/index.js'
import type { FileInput } from '../run/media.js'

interface ToolDeclarationBase {
  /** Stable across versions. Renaming a tool orphans every fixture naming it. */
  readonly name: string

  /** What the model reads to decide whether to call this. Goes out in the request. */
  readonly description: string

  /**
   * JSON Schema for the arguments, handed to the provider unchanged.
   *
   * The framework never validates a call's arguments against it. That is the
   * provider's job and then the tool's. It does hash the schema, because the
   * schema goes into the payload and so into `renderedHash`. On a
   * {@link strict} tool, `toolRegistry` also checks that every object in the
   * schema is closed.
   */
  readonly inputSchema: Readonly<Record<string, unknown>>

  /**
   * Asks the provider to guarantee that every call's arguments match
   * {@link inputSchema}. Left out, the model's arguments are only as good as
   * the model.
   *
   * Providers that offer this need every object in the schema to set
   * `additionalProperties: false`. `toolRegistry` and `parseToolDeclaration`
   * refuse a strict tool whose schema has an object without it. Providers also
   * do not support some keywords in strict mode, such as `minimum` or
   * `maxLength`. Whorl does not check those, so leave them out of a strict
   * schema.
   *
   * It goes out in the request, so changing it moves `schemaVersion`.
   */
  readonly strict?: boolean

  /**
   * Which version of {@link description}, {@link inputSchema} and
   * {@link strict} this is.
   *
   * Lands on `context.assembled` as part of `toolSchemaVersions`, as
   * `name@schemaVersion`. Bump it whenever either field changes, for the same
   * reason `rendererVersion` bumps: both move bytes the hash covers.
   */
  readonly schemaVersion: string

  /**
   * How long a suspended call may wait before it expires.
   *
   * The most specific of three layers, resolved by `suspensionTimeoutMs` in
   * `idempotency.ts`: this, then the host's `defaultSuspensionTimeoutMs`, then
   * the framework's constant. There is always an answer, because a timeout that
   * could be absent is a suspension that could hang forever.
   *
   * Read once a tool sets {@link clientSide}; meaningless otherwise.
   */
  readonly suspensionTimeoutMs?: number

  /**
   * The tool has no handler here. The loop stages `tool.call.started` and
   * `run.paused`, then the process may exit — a client somewhere else owns
   * running it and sends the result back through resume.
   *
   * Declared rather than inferred from "offered but not registered," because
   * that inference cannot tell a deliberately client-side tool from a host
   * that forgot to register a handler. The two want opposite behavior: one
   * waits an hour for a client, the other should fail loudly at the call site.
   */
  readonly clientSide?: boolean

  /**
   * Whether a client, such as a browser, sees the arguments the model called
   * this tool with. Left out, it does for a {@link clientSide} tool and for a
   * tool whose handler sets `needsApproval`, because a person has to read those
   * arguments to answer. For every other tool the client learns the call's name
   * and that its arguments were withheld.
   *
   * It is read each time an event goes out to a client and is never written to
   * the log, so a change covers old conversations too.
   *
   * Not part of what the model sees, so it does not move `schemaVersion`.
   */
  readonly showArguments?: boolean

  /**
   * How many of this tool's newest results the default assembly policy keeps
   * when the request runs over budget. Left out, the tool's results are
   * trimmed like any other turn, oldest first.
   *
   * For a tool whose result the model should keep seeing for the rest of the
   * conversation, such as a notes app's `open_note` keeping the open note in
   * view. With `1`, only the newest result is kept, and an older one becomes an
   * ordinary turn again.
   *
   * Only successful results count. A result with `isError` set is trimmed like
   * any other turn and does not take a place. A kept result stays with the
   * assistant message that asked for it, and with every other result that
   * message's calls got, because a call without its result is refused by the
   * provider. A compaction that summarizes the stretch around a kept result
   * keeps the result too, right after the summary.
   *
   * Not part of what the model sees, so it does not move `schemaVersion`.
   */
  readonly keepNewestResults?: number
}

/**
 * A tool that changes the world: sends mail, moves money, writes a file.
 *
 * Two consequences. It never executes live under the replay shim, and its
 * intent is written durably before it runs.
 *
 * @stable
 */
export interface EffectfulTool extends ToolDeclarationBase {
  readonly effectful: true

  /**
   * Whether retrying with the same `idempotencyKey` is safe.
   *
   * This is what resume does with a dangling intent record. Where the tool
   * honors the key, resume retries. Where it does not, resume surfaces an
   * unknown outcome and stops guessing.
   */
  readonly honorsIdempotencyKey: boolean

  /** Only a read-only tool may run beside other calls. */
  readonly concurrent?: never
}

/**
 * A tool that only reads: a clock, a search, a file read.
 *
 * No intent barrier and nothing for resume to reconcile, so the key question an
 * effectful tool has to answer does not apply — and the type refuses it rather
 * than letting a host answer it pointlessly.
 *
 * @stable
 */
export interface ReadOnlyTool extends ToolDeclarationBase {
  readonly effectful: false
  readonly honorsIdempotencyKey?: never

  /**
   * Whether this tool's calls may run at the same time as other calls in the
   * same step. Left out, each call runs alone, after the one before it
   * finished.
   *
   * When the model asks for several calls in a row whose tools all set this,
   * the loop starts them together, up to the run's `toolConcurrency`. Each
   * handler then reads the path from before the first of them, so it does not
   * see the results of the calls beside it. The results still reach the
   * conversation in the order the model asked for them.
   *
   * Set it only on a tool that is safe to overlap with itself and with other
   * tools that set it. A read-only tool can still be unsafe to overlap, such
   * as one that calls a service with a tight rate limit or shares one
   * connection.
   *
   * Not part of what the model sees, so it does not move `schemaVersion`.
   */
  readonly concurrent?: boolean
}

/**
 * Two variants rather than one interface with optional fields, so `effectful`
 * narrows: a tool that changes the world must say whether the key is safe to
 * retry, and a tool that does not may not pretend to answer.
 *
 * @stable
 */
export type ToolDeclaration = EffectfulTool | ReadOnlyTool

/**
 * What a tool answers with.
 *
 * `isError: true` is a result, not an exception: the tool ran and the world
 * said no. It becomes a `tool` node with `isError` set, so the model sees the
 * refusal rather than a silence it has to guess at. A thrown error is the other
 * thing — the tool did not get to answer — and becomes `tool.call.failed`.
 *
 * @stable
 */
export interface ToolResult {
  /** What the model reads. It becomes the `tool` node the next step sends. */
  readonly content: string
  readonly isError?: boolean
  /**
   * Images and files for the model to see beside `content`, such as a chart
   * the tool drew. Each is stored as a blob in the conversation, tagged
   * `tool-io`, and sent inside the result on every later step. A provider
   * that takes no files in a tool result gets them in a user message right
   * after the result. Only a tool the server runs can return files.
   */
  readonly files?: readonly FileInput[]
  /**
   * Ends the run once this step's calls have run, with `text` as the
   * assistant's answer. No model step follows. Set it when the host already
   * knows what to say, such as a fixed sentence for a search that found
   * nothing.
   *
   * The `tool` node still holds `content`, so a later turn's model sees the
   * result the same as any other. The answer becomes an assistant node that
   * names this call in `fromToolCall`, so a reader can tell no model wrote it.
   * When several calls in one step set this, the first in the order the model
   * asked wins. A run's guardrails that opt into checking endings judge the
   * text first, and may change it or drop it so the model answers instead.
   */
  readonly endTurn?: { readonly text: string }
  /**
   * Changes to the agent's slots, applied in order once the result is on the
   * conversation. The next step's request shows them. A call that also ends
   * the turn still writes, and the next turn sees it.
   *
   * The run writes each one as the model, because the model chose the
   * arguments that led to it. So the slot's `addBy` or `removeBy` must list
   * `model`, or the write is refused and recorded as refused. The result
   * itself still reaches the model either way. A write to a slot the agent
   * does not declare is refused the same way.
   *
   * Only a tool the server runs can write. A client's answer to a client-side
   * call cannot carry this.
   */
  readonly slots?: readonly ToolSlotWrite[]
}

/**
 * A slot's content as a tool hands it over: a value the model reads as it
 * stands, or a pointer the slot's resolver turns into content.
 *
 * @stable
 */
export type ToolSlotMember =
  | { readonly kind: 'value'; readonly value: ContentPart }
  | { readonly kind: 'ref'; readonly ref: string; readonly versionId: string }

/**
 * One change a tool makes to a slot. These are the operations a hook
 * proposes, less the scope and the initiator, which the run fills in from
 * the slot's declaration and from who chose the call.
 *
 * A slot that holds one value takes `state.set` and `state.clear`. A slot that
 * holds a keyed set takes `state.add`, `state.remove` and `state.clear`.
 *
 * @stable
 */
export type ToolSlotWrite =
  | { readonly op: 'state.set'; readonly slot: string; readonly member: ToolSlotMember }
  | { readonly op: 'state.clear'; readonly slot: string }
  | {
      readonly op: 'state.add'
      readonly slot: string
      readonly key: string
      readonly member: ToolSlotMember
    }
  | { readonly op: 'state.remove'; readonly slot: string; readonly key: string }
