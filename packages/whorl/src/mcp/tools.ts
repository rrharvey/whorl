/**
 * Tools from an MCP server, as handlers an agent can take.
 *
 * Whorl reads a server's tool list once and builds every handler from that
 * saved list, so the tools a run offers never change under a conversation.
 * Whorl never opens a connection itself. The host builds the client with its
 * own transport and sign-in, and Whorl calls only `listTools` and `callTool`.
 */

import { createHash } from 'node:crypto'
import type { FileInput } from '../run/media.js'
import { canonicalize } from '../tools/canonicalize.js'
import { ToolError } from '../tools/execute.js'
import {
  type ReadOnlyEvalSpec,
  type ToolArguments,
  type ToolContext,
  type ToolEvalSpec,
  type ToolHandler,
  type ToolResult,
} from '../tools/index.js'

/**
 * What a server says about one of its tools, as `tools/list` returns it.
 *
 * Only the fields Whorl reads are named. A saved list keeps whatever else the
 * server sent.
 *
 * @stable
 */
export interface McpToolInfo {
  /** The tool's name on its server, without the server's name in front. */
  readonly name: string
  readonly description?: string | undefined
  /** JSON Schema for the tool's arguments. */
  readonly inputSchema: Readonly<Record<string, unknown>>
  /** The server's own hints about the tool. Whorl reads `readOnlyHint` only when told to. */
  readonly annotations?: { readonly readOnlyHint?: boolean | undefined } | undefined
}

/**
 * A server's tools as {@link listMcpTools} returns them. It is plain JSON, so
 * a host can save it to a file and build the same tools from it in every run.
 *
 * @stable
 */
export interface McpToolList {
  readonly tools: readonly McpToolInfo[]
}

/**
 * One piece of what an MCP tool returned. `text` is set on a text block, and
 * the other fields name what a non-text block held.
 *
 * @stable
 */
export interface McpContentBlock {
  readonly type: string
  readonly text?: string | undefined
  readonly mimeType?: string | undefined
  readonly uri?: string | undefined
  readonly name?: string | undefined
  /** An image or audio block's bytes, in base64. */
  readonly data?: string | undefined
  /** An embedded resource: its address, type, and its text or base64 bytes. */
  readonly resource?:
    | {
        readonly uri?: string | undefined
        readonly mimeType?: string | undefined
        readonly text?: string | undefined
        readonly blob?: string | undefined
      }
    | undefined
}

/**
 * What a `tools/call` request answers with.
 *
 * @stable
 */
export interface McpCallResult {
  readonly content?: readonly McpContentBlock[] | undefined
  readonly structuredContent?: unknown
  readonly isError?: boolean | undefined
  /** `input_required` when the server asks for input before it will finish. */
  readonly resultType?: string | undefined
}

/**
 * The two calls Whorl makes on an MCP client. The `Client` from
 * `@modelcontextprotocol/client` fits it, and so does a test double.
 *
 * @stable
 */
export interface McpClient {
  listTools(
    params?: { cursor?: string },
    options?: { signal?: AbortSignal },
  ): Promise<{ readonly tools: readonly McpToolInfo[]; readonly nextCursor?: string | undefined }>
  callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    options?: { signal?: AbortSignal; timeout?: number },
  ): Promise<McpCallResult>
}

/**
 * Reads every tool the server offers, following the server's pages.
 *
 * Each tool keeps only the fields in {@link McpToolInfo}, so the list saves
 * the same bytes however much else the server sends.
 *
 * @stable
 */
export async function listMcpTools(
  client: McpClient,
  options: { readonly signal?: AbortSignal } = {},
): Promise<McpToolList> {
  const tools: McpToolInfo[] = []
  let cursor: string | undefined
  do {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each page names the next one
    const page = await client.listTools(
      cursor === undefined ? undefined : { cursor },
      options.signal === undefined ? undefined : { signal: options.signal },
    )
    for (const tool of page.tools) {
      tools.push(keptFields(tool))
    }
    cursor = page.nextCursor
  } while (cursor !== undefined && cursor !== '')
  return { tools }
}

function keptFields(tool: McpToolInfo): McpToolInfo {
  const readOnlyHint = tool.annotations?.readOnlyHint
  return {
    name: tool.name,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: tool.inputSchema,
    ...(readOnlyHint === undefined ? {} : { annotations: { readOnlyHint } }),
  }
}

/**
 * What {@link mcpTools} needs besides the list.
 *
 * @stable
 */
export interface McpToolsOptions {
  /**
   * The server's name. Each tool is offered to the model as
   * `<server>__<tool>`. Letters, digits, `_` and `-`, with no `__` inside and
   * no `_` at the end, so a tool's name always splits back into its server
   * and tool.
   */
  readonly server: string
  /**
   * The connected client the tools call. Leave it out where no tool runs,
   * such as a replay. A call without one fails with the code
   * `mcp-not-connected`.
   */
  readonly client?: McpClient
  /**
   * Tools, by their name on the server, that only read. Every other tool is
   * effectful: its intent is recorded before it runs, and a call a crash
   * interrupted is never retried, because Whorl cannot tell whether it ran.
   */
  readonly readOnly?: readonly string[]
  /**
   * Also treat a tool as read-only when the server marks it `readOnlyHint`.
   * Off by default, because nothing checks the server's hint, and a wrong one
   * could run a tool that sends mail twice.
   */
  readonly trustReadOnlyHint?: boolean
  /** How long one call may take before it fails. Defaults to 60 seconds. */
  readonly timeoutMs?: number
  /**
   * How a replay matches each tool's calls, by its name on the server. A
   * read-only tool takes a read-only spec and an effectful tool an effectful
   * one.
   */
  readonly evalSpecs?: Readonly<Record<string, ToolEvalSpec>>
}

/**
 * The separator between the server's name and the tool's name.
 *
 * @stable
 */
export const MCP_NAME_SEPARATOR = '__'

const DEFAULT_TIMEOUT_MS = 60_000
const SERVER_NAME = /^[A-Za-z0-9_-]+$/
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Turns a saved tool list into handlers for an agent's `tools`.
 *
 * Throws when the server name is not allowed, when a prefixed name is longer
 * than the 64 characters providers accept or has other characters, when two
 * tools end up with one name, and when `readOnly` or `evalSpecs` names a tool
 * the list lacks.
 *
 * Each declaration's `schemaVersion` is a hash of the tool's description and
 * schema, so a tool the server changed shows a new version in the context
 * record.
 *
 * @stable
 */
export function mcpTools(list: McpToolList, options: McpToolsOptions): ToolHandler[] {
  const { server } = options
  if (!SERVER_NAME.test(server) || server.includes(MCP_NAME_SEPARATOR) || server.endsWith('_')) {
    throw new TypeError(
      `MCP server name "${server}" must use only letters, digits, _ and -, with no "__" inside and no "_" at the end`,
    )
  }
  const names = new Set(list.tools.map((tool) => tool.name))
  for (const [field, listed] of [
    ['readOnly', options.readOnly ?? []],
    ['evalSpecs', Object.keys(options.evalSpecs ?? {})],
  ] as const) {
    for (const name of listed) {
      if (!names.has(name)) {
        throw new TypeError(`${server}: ${field} names "${name}", which the tool list lacks`)
      }
    }
  }

  const seen = new Set<string>()
  return list.tools.map((tool) => {
    const name = `${server}${MCP_NAME_SEPARATOR}${tool.name}`
    if (!TOOL_NAME.test(name)) {
      throw new TypeError(
        `${name}: a tool name must be 1 to 64 letters, digits, _ or -, which providers require`,
      )
    }
    if (seen.has(name)) {
      throw new TypeError(`${name}: two tools in the list have this name`)
    }
    seen.add(name)
    return handlerFor(tool, name, options)
  })
}

function handlerFor(tool: McpToolInfo, name: string, options: McpToolsOptions): ToolHandler {
  // A model reads the shape, not which draft the schema follows.
  const { $schema: _, ...inputSchema } = tool.inputSchema
  const description = tool.description ?? ''
  const schemaVersion = `mcp-${createHash('sha256')
    .update(canonicalize({ description, inputSchema }))
    .digest('hex')
    .slice(0, 12)}`
  const readOnly =
    (options.readOnly ?? []).includes(tool.name) ||
    (options.trustReadOnlyHint === true && tool.annotations?.readOnlyHint === true)
  const spec = options.evalSpecs?.[tool.name]
  const run = (args: ToolArguments, context: ToolContext): Promise<ToolResult> =>
    callServer(tool.name, args, context, options)
  const base = { name, description, inputSchema, schemaVersion }

  if (readOnly) {
    if (spec !== undefined && !isReadOnlySpec(spec)) {
      throw new TypeError(`${name}: a read-only tool needs a read-only eval spec`)
    }
    return {
      declaration: { ...base, effectful: false },
      run,
      ...(spec === undefined ? {} : { evalSpec: spec }),
    }
  }
  if (spec !== undefined && isReadOnlySpec(spec)) {
    throw new TypeError(`${name}: an effectful tool needs an effectful eval spec`)
  }
  return {
    declaration: { ...base, effectful: true, honorsIdempotencyKey: false },
    run,
    ...(spec === undefined ? {} : { evalSpec: spec }),
  }
}

// Only the read-only specs say whether the tool may run live in a replay.
function isReadOnlySpec(spec: ToolEvalSpec): spec is ReadOnlyEvalSpec {
  return spec.safeToReplayLive !== undefined
}

async function callServer(
  toolName: string,
  args: ToolArguments,
  context: ToolContext,
  options: McpToolsOptions,
): Promise<ToolResult> {
  const { client, server } = options
  if (client === undefined) {
    throw new ToolError(
      'mcp-not-connected',
      `${server}: no MCP client was given to call ${toolName}`,
    )
  }
  let result: McpCallResult
  try {
    result = await client.callTool(
      { name: toolName, arguments: { ...args } },
      {
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      },
    )
  } catch (error) {
    // A cancelled run stops here the way any other tool does.
    if (context.signal?.aborted === true) {
      throw error
    }
    const message = error instanceof Error ? error.message : String(error)
    return { content: `The ${server} server could not run ${toolName}: ${message}`, isError: true }
  }
  return resultText(result, server, toolName)
}

/**
 * Types a tool may hand the model as a file. Every provider Whorl renders for
 * takes these four images and PDF, so a server's file never fails the step on
 * one provider and pass on another.
 */
const SENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
])

/** The last segment of a resource's address, as the file's name. */
function nameFromUri(uri: string | undefined): string | undefined {
  const last = uri?.split(/[/\\]/).at(-1)
  return last === undefined || last === '' ? undefined : last
}

/** The file a block holds, when it holds bytes of a type every provider takes. */
function blockFile(block: McpContentBlock): FileInput | undefined {
  if (block.type === 'image' && block.data !== undefined && block.mimeType !== undefined) {
    const mediaType = block.mimeType.toLowerCase()
    if (!SENT_TYPES.has(mediaType)) return undefined
    return { data: base64Bytes(block.data), mediaType }
  }
  const resource = block.resource
  if (block.type === 'resource' && resource?.blob !== undefined) {
    const mediaType = resource.mimeType?.toLowerCase()
    if (mediaType === undefined || !SENT_TYPES.has(mediaType)) return undefined
    const name = nameFromUri(resource.uri)
    return { data: base64Bytes(resource.blob), mediaType, ...(name === undefined ? {} : { name }) }
  }
  return undefined
}

function base64Bytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64'))
}

/**
 * The text the model reads for a tool's result, and the files it sees beside it.
 *
 * Text blocks are joined. An image, or an embedded PDF or image, becomes a
 * file the model sees. Any other block becomes a short note naming what was
 * left out, so the model knows the tool sent more than it sees. When no block
 * holds text, the structured result stands in as JSON.
 *
 * @internal
 */
export function resultText(result: McpCallResult, server: string, toolName: string): ToolResult {
  if (result.resultType === 'input_required') {
    return {
      content: `The ${server} server asked for more input before ${toolName} could finish, which this agent cannot give.`,
      isError: true,
    }
  }
  const blocks = result.content ?? []
  const parts: string[] = []
  const files: FileInput[] = []
  for (const block of blocks) {
    const file = blockFile(block)
    if (file === undefined) parts.push(blockText(block))
    else files.push(file)
  }
  const hasText = blocks.some(
    (block) => block.type === 'text' || block.resource?.text !== undefined,
  )
  if (!hasText && result.structuredContent !== undefined) {
    parts.unshift(JSON.stringify(result.structuredContent))
  }
  return {
    content: parts.join('\n'),
    ...(result.isError === true ? { isError: true } : {}),
    ...(files.length === 0 ? {} : { files }),
  }
}

function blockText(block: McpContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text ?? ''
    case 'resource_link':
      return `[link: ${[block.name, block.uri].filter((part) => part !== undefined).join(' ')}]`
    case 'resource': {
      const resource = block.resource
      if (resource?.text !== undefined) {
        return resource.text
      }
      const named = [resource?.mimeType ?? 'binary', 'resource', resource?.uri]
      return `[${named.filter((part) => part !== undefined).join(' ')} left out]`
    }
    default:
      return `[${block.mimeType ?? block.type} left out]`
  }
}

/**
 * How a live server's tools differ from a saved list, one entry per tool.
 *
 * @stable
 */
export interface McpToolDrift {
  /** The tool's name on its server. */
  readonly name: string
  /** `added` is on the server only, `removed` in the list only, `changed` differs in description or schema. */
  readonly change: 'added' | 'removed' | 'changed'
}

/**
 * Compares a saved list with what the server offers now. An empty array means
 * they match.
 *
 * A host calls it at startup with `await listMcpTools(client)` as `live`, and
 * logs the drift or refuses to start. The saved list stays what the agent
 * offers either way, so a run never changes under a conversation.
 *
 * @stable
 */
export function compareMcpTools(saved: McpToolList, live: McpToolList): McpToolDrift[] {
  const before = new Map(saved.tools.map((tool) => [tool.name, fingerprint(tool)]))
  const after = new Map(live.tools.map((tool) => [tool.name, fingerprint(tool)]))
  const drift: McpToolDrift[] = []
  for (const [name, print] of before) {
    const now = after.get(name)
    if (now === undefined) {
      drift.push({ name, change: 'removed' })
    } else if (now !== print) {
      drift.push({ name, change: 'changed' })
    }
  }
  for (const name of after.keys()) {
    if (!before.has(name)) {
      drift.push({ name, change: 'added' })
    }
  }
  return drift
}

function fingerprint(tool: McpToolInfo): string {
  return canonicalize({ description: tool.description ?? '', inputSchema: tool.inputSchema })
}
