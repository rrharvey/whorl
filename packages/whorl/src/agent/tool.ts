/**
 * `tool`: write a name, a description, a schema, and a function — get back
 * the `ToolHandler` shape `@rharvey/whorl/tools` actually wants.
 *
 * `ToolHandler`'s `effectful: true` and `effectful: false` are two different
 * interfaces on purpose (`honorsIdempotencyKey` only makes sense on the
 * former), which is correct for the framework and one more thing to get right
 * for a tool that just reads something. This flattens it: leave `effectful`
 * off for a read-only tool, or set it and answer `honorsIdempotencyKey`
 * alongside it.
 */

import type {
  ApprovalRule,
  EffectfulEvalSpec,
  ReadOnlyEvalSpec,
  ReadOnlyTool,
  ToolArguments,
  ToolContext,
  ToolHandler,
  ToolResult,
} from '../tools/index.js'
import {
  describeIssues,
  isStandardSchema,
  jsonSchemaOf,
  type ArgumentsOf,
  type ToolInputSchema,
} from './schema.js'
import { toToolResult } from '../tools/result.js'
import { checkTimeLimit } from '../run/policy.js'

/**
 * What `run` may answer with. A plain string is shorthand for `{ content: string }`.
 *
 * @stable
 */
export type ToolOutcome = ToolResult | string

interface ToolSpecBase<HostContext, Schema extends ToolInputSchema> {
  readonly name: string
  readonly description: string
  /**
   * The arguments the model must send: plain JSON Schema, or a schema from a
   * library that implements Standard Schema and its JSON Schema extension,
   * such as Zod. With the second, the model is sent the JSON Schema it
   * describes, `run`'s arguments take its type, and a call whose arguments
   * fail it gets an error result without `run` being called.
   */
  readonly inputSchema: Schema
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
  /**
   * Whether a person must approve a call before it runs: `true` for every
   * call, or a function that answers for each call from its arguments and
   * context. The run pauses until the answer comes back, and a call that is
   * declined never runs. With a Standard Schema, a call whose arguments fail
   * it does not ask, because `run` refuses it without running.
   */
  readonly needsApproval?:
    | boolean
    | ((args: ArgumentsOf<Schema>, context: ToolContext<HostContext>) => boolean | Promise<boolean>)
  /**
   * Whether a browser sees the arguments of this tool's calls. Left out, it
   * sees them when the tool sets `needsApproval`, because a person has to read
   * them to decide, and otherwise not. Everyone who may read the conversation
   * sees what one browser sees.
   */
  readonly showArguments?: boolean
  /**
   * How long one call may take, in milliseconds. Wins over the agent's
   * `toolTimeoutMs`. When it runs out, the call's signal aborts and the call
   * fails with the code `tool-timeout`, which the model reads like any other
   * tool error.
   */
  readonly timeoutMs?: number
  /**
   * Runs the call. `context.host` is the value the host passed for this turn,
   * typed by the tool's `HostContext` parameter. Without type checking, any
   * other value it returns is sent to the model as JSON text.
   */
  run(
    args: ArgumentsOf<Schema>,
    context: ToolContext<HostContext>,
  ): ToolOutcome | Promise<ToolOutcome>
}

type PlainSchema = Readonly<Record<string, unknown>>

/**
 * A tool that only reads, such as a clock or a search.
 *
 * @stable
 */
export interface ReadOnlyToolSpec<
  HostContext = unknown,
  Schema extends ToolInputSchema = PlainSchema,
> extends ToolSpecBase<HostContext, Schema> {
  readonly effectful?: false
  /**
   * Lets this tool's calls run at the same time as other calls in the step
   * whose tools also set it, up to the agent's `toolConcurrency`. Each such
   * call reads the conversation as it stood before the first of them, so it
   * does not see the others' results. Set it only on a tool that is safe to
   * run beside itself and the others.
   */
  readonly concurrent?: boolean
  /** How an eval replays this tool's calls. Left out, an eval uses the default for a read-only tool. */
  readonly evalSpec?: ReadOnlyEvalSpec
}

/**
 * A tool that changes something outside the conversation, such as sending an email.
 *
 * @stable
 */
export interface EffectfulToolSpec<
  HostContext = unknown,
  Schema extends ToolInputSchema = PlainSchema,
> extends ToolSpecBase<HostContext, Schema> {
  readonly effectful: true
  /** Whether calling `run` again with the same arguments after a crash is safe. */
  readonly honorsIdempotencyKey: boolean
  /** An effectful call always runs alone. */
  readonly concurrent?: never
  /** How an eval replays this tool's calls. Left out, an eval uses the default for an effectful tool. */
  readonly evalSpec?: EffectfulEvalSpec
}

/**
 * What `tool` needs to build a tool: its name, description, input schema and `run` function.
 *
 * @stable
 */
export type ToolSpec<HostContext = unknown, Schema extends ToolInputSchema = PlainSchema> =
  | ReadOnlyToolSpec<HostContext, Schema>
  | EffectfulToolSpec<HostContext, Schema>

/**
 * Builds a tool the model can call from a name, a description, an input
 * schema and a function. `run` may return the text the model reads, or a full
 * result.
 *
 * With a Standard Schema such as a Zod object as `inputSchema`, `run`'s
 * arguments are typed from it. To type `context.host` as well, annotate the
 * context parameter, `(args, context: ToolContext<Db>) => ...`, because a type
 * argument written out by hand stops TypeScript from inferring the schema's.
 *
 * @stable
 */
export function tool<HostContext = unknown, Schema extends ToolInputSchema = PlainSchema>(
  spec: ToolSpec<HostContext, Schema>,
): ToolHandler {
  const schema: ToolInputSchema = spec.inputSchema
  const inputSchema = isStandardSchema(schema) ? jsonSchemaOf(spec.name, schema) : schema

  async function run(args: ToolArguments, context: ToolContext): Promise<ToolResult> {
    let checked: unknown = args
    if (isStandardSchema(schema)) {
      const result = await schema['~standard'].validate(args)
      if (result.issues !== undefined) {
        return {
          content: `The arguments do not match the schema: ${describeIssues(result.issues)}`,
          isError: true,
        }
      }
      checked = result.value
    }
    // The schema's output type is what `run` declared it takes, and the check
    // above produced it. The host's value is typed by the agent that runs
    // this tool, and the loop hands every handler the value the host passed.
    return toToolResult(
      spec.name,
      await spec.run(
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
        checked as ArgumentsOf<Schema>,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
        context as ToolContext<HostContext>,
      ),
    )
  }

  const asks = spec.needsApproval
  const needsApproval: ApprovalRule | undefined =
    typeof asks === 'function'
      ? async (args, context) => {
          let checked: unknown = args
          if (isStandardSchema(schema)) {
            const result = await schema['~standard'].validate(args)
            // `run` refuses these arguments without running, so there is nothing to approve.
            if (result.issues !== undefined) return false
            checked = result.value
          }
          // The same two casts `run` makes, for the same reasons.
          return await asks(
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see `run`
            checked as ArgumentsOf<Schema>,
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see `run`
            context as ToolContext<HostContext>,
          )
        }
      : asks
  const approval = needsApproval === undefined || needsApproval === false ? {} : { needsApproval }

  checkTimeLimit(`${spec.name}: timeoutMs`, spec.timeoutMs)
  const limit = spec.timeoutMs === undefined ? {} : { timeoutMs: spec.timeoutMs }

  const keep = {
    ...(spec.keepNewestResults === undefined ? {} : { keepNewestResults: spec.keepNewestResults }),
    // Written only when true, so a tool that never asked carries no field.
    ...(spec.strict === true ? { strict: true } : {}),
    ...(spec.showArguments === undefined ? {} : { showArguments: spec.showArguments }),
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
        inputSchema,
        schemaVersion: '1',
        effectful: true,
        honorsIdempotencyKey: spec.honorsIdempotencyKey,
        ...keep,
      },
      run,
      ...approval,
      ...limit,
      ...(spec.evalSpec === undefined ? {} : { evalSpec: spec.evalSpec }),
    }
  }
  return {
    declaration: {
      name: spec.name,
      description: spec.description,
      inputSchema,
      schemaVersion: '1',
      effectful: false,
      ...keep,
      ...(spec.concurrent === true ? { concurrent: true } : {}),
    },
    run,
    ...approval,
    ...limit,
    ...(spec.evalSpec === undefined ? {} : { evalSpec: spec.evalSpec }),
  }
}

/**
 * What `clientTool` needs: the tool as the model sees it, and how long a call may wait.
 *
 * @stable
 */
export interface ClientToolSpec {
  readonly name: string
  readonly description: string
  /** Plain JSON Schema, or a Standard Schema whose JSON Schema the model is sent. */
  readonly inputSchema: ToolInputSchema
  /** Asks the provider to guarantee that every call's arguments match `inputSchema`. */
  readonly strict?: boolean
  /**
   * Whether the browser sees the arguments of this tool's calls. Left out, it
   * does, because the page needs them to run the tool.
   */
  readonly showArguments?: boolean
  /**
   * How long a call may wait for the client's answer before it expires.
   * Left out, the agent's default applies.
   */
  readonly suspensionTimeoutMs?: number
}

/**
 * A tool the client runs, such as a confirm dialog. Build one with {@link clientTool}.
 *
 * @stable
 */
export interface ClientTool {
  readonly clientSide: true
  readonly declaration: ReadOnlyTool & { readonly clientSide: true }
}

/**
 * Anything `defineAgent` takes in `tools`: a tool the server runs, or one the client runs.
 *
 * @stable
 */
export type AgentTool = ToolHandler | ClientTool

/**
 * Whether a tool in an agent's list is run by the client.
 *
 * @stable
 */
export function isClientTool(entry: AgentTool): entry is ClientTool {
  return 'clientSide' in entry
}

/**
 * Builds a tool that the client runs, such as a confirm dialog or a file
 * picker. It has no `run`. When the model calls it, the run pauses, the
 * client answers on the run's tool-result route, and the run carries on.
 *
 * @stable
 */
export function clientTool(spec: ClientToolSpec): ClientTool {
  return {
    clientSide: true,
    declaration: {
      name: spec.name,
      description: spec.description,
      inputSchema: isStandardSchema(spec.inputSchema)
        ? jsonSchemaOf(spec.name, spec.inputSchema)
        : spec.inputSchema,
      schemaVersion: '1',
      effectful: false,
      clientSide: true,
      ...(spec.strict === true ? { strict: true } : {}),
      ...(spec.showArguments === undefined ? {} : { showArguments: spec.showArguments }),
      ...(spec.suspensionTimeoutMs === undefined
        ? {}
        : { suspensionTimeoutMs: spec.suspensionTimeoutMs }),
    },
  }
}
