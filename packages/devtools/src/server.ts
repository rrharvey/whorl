/**
 * The dev tools server: a second `node:http` host, loopback by default,
 * reading everything and — when a caller injects a host — trying things.
 *
 * Mirrors `createHttpHost`'s shape: a plain options object in, a
 * `RequestListener` and a `close()` out, so an application mounts both
 * servers side by side. This is a second server rather than more routes on
 * `packages/http` for these reasons: different trust level,
 * different audience, content shown rather than redacted because the
 * destination is the operator's own screen.
 */

import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import {
  createServer,
  type IncomingMessage,
  type RequestListener,
  type Server,
  type ServerResponse,
} from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import {
  conversationId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  ulid,
  type RefContent,
  type RunId,
} from '@rharvey/whorl/events'
import {
  MESSAGE_APPENDED,
  type ConversationEraser,
  type MessageNode,
} from '@rharvey/whorl/conversation'
import { DEFAULT_UPLOAD_MEDIA_TYPES } from '@rharvey/whorl/http'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import { LocalLogNotifier, StreamHub, type LogNotifier } from '@rharvey/whorl/log'
import type { PriceSheet } from '@rharvey/whorl/metrics'
import type { AnyScorer } from '@rharvey/whorl/eval'
import {
  readStream,
  UnknownSkillError,
  type Renderer,
  type ToolCallDecision,
} from '@rharvey/whorl/run'
import { sha256, storeFile } from '@rharvey/whorl/run/advanced'
import type { ToolResult } from '@rharvey/whorl/tools'
import { conversationExists, setArchived } from './archive.js'
import {
  conversationTree,
  parseMarkFilter,
  parseLimit,
  parseTime,
  searchConversations,
  type SearchConversationsOptions,
} from './conversations.js'
import { conversationCost, runCost } from './cost.js'
import { destroyWhenReady, markForDeletion, readersSeen } from './deletion.js'
import { conversationReport, runReport } from './report.js'
import { stepRequest, verifyRun, type VerifyOptions } from './context.js'
import { healthReport } from './health.js'
import {
  agentOf,
  agentOfRun,
  agentToRun,
  rebuildOptions,
  servedAgents,
  type RecordedAgent,
} from './agents.js'
import type { AgentsHostOptions, HostOptions } from './host.js'
import {
  conversationHostRecords,
  runHostRecords,
  type HostRecordsProvider,
} from './host-records.js'
import { compareRuns, editPrompt, runReplay } from './replay.js'
import { createRunLog, type RunLogLine } from './run-log.js'
import { listRuns, runTrace, suspendedCall } from './runs.js'
import {
  ConversationWriters,
  readExpectedHead,
  readFork,
  resumeSuspendedCall,
  sendMessage,
  type SendMessageOutcome,
} from './send.js'
import { scoreRun } from './score.js'
import { runSlots } from './slots.js'
import { startSse, writeSseEvent } from './sse.js'
import { listTenants, resolveTenant, TenantResolutionError, type TenantLabeler } from './tenant.js'
import { conversationTimeline } from './timeline.js'
import { watchConversation } from './watch.js'

/**
 * What the dev tools server reads and runs: the driver, and the host's agent
 * when it should send, replay or rebuild.
 *
 * @stable
 */
export interface DevtoolsServerOptions {
  readonly driver: StorageDriver
  /**
   * The agent to run, or several as `agents`. Enables sending, `/replay` and
   * `/compare`, and a full rebuild on `/verify`. Read-only views work without it.
   *
   * With several, the first message of a conversation picks its agent, and each
   * recorded run is rebuilt with the slots and tools of the agent that ran it.
   */
  readonly host?: HostOptions | AgentsHostOptions
  /**
   * Enables the hash check on `/verify` without `host`. A server given `host`
   * also sends, resumes and replays, and each of those opens a writer. A host
   * reading a log some other process serves passes only this, so the server
   * checks contexts and never writes. When both are given, this one wins.
   */
  readonly renderer?: Renderer
  /**
   * More renderers for `/verify` and a step's request. Each step is rebuilt by
   * the one whose version it recorded, so a host whose runs used another
   * provider, or an older renderer, can still open those steps.
   */
  readonly renderers?: readonly Renderer[]
  /**
   * Answers with the host's own records of a run's work, such as each paid
   * call a tool made, so the screen and `whorl runs trace` show them beside
   * the run. Omit it and both show none. It must only read.
   */
  readonly hostRecords?: HostRecordsProvider
  readonly prices?: PriceSheet
  readonly scorers?: readonly AnyScorer[]
  /** The rotating JSONL file a `JsonlDiagnosticSink` writes, if the host runs one. Feeds `/health`'s `faults`. */
  readonly diagnosticsFile?: string
  /**
   * The readers the host runs against its log, by checkpoint name. `/health`
   * lists one that has never saved a place as not started. Omit it and
   * `/health` reports only the readers that have saved a place.
   *
   * A deleted conversation is erased once every one of these has read past
   * it. Omit it and a delete waits for every reader that has saved a place on
   * any stream in the database. An empty list waits for none.
   */
  readonly readers?: readonly string[]
  /**
   * Stores a delete erases after the conversation's streams are gone, such as
   * the host recorder's. Omit it and a delete leaves every store's rows alone.
   */
  readonly erasers?: readonly ConversationEraser[]
  /** Built files to serve for everything that is not an API route. No default — omit to serve no UI. */
  readonly uiDir?: string
  /**
   * Names a tenant for the screen. A tenant id is a stand-in the host issued,
   * so only the host can say what to call it. Omit it and the UI shows ids.
   */
  readonly labelTenant?: TenantLabeler
  /**
   * Called with one readable line for each turn, model call and tool call this
   * server runs, for a terminal. Lines never hold a message's text, and a
   * failure's line holds its error message. Omit it and the server prints
   * nothing about runs, which suits a server mounted inside an application.
   */
  readonly log?: (line: RunLogLine) => void
}

/**
 * The dev tools HTTP server: a request listener, and a way to start listening.
 *
 * @stable
 */
export interface DevtoolsServer {
  readonly requestListener: RequestListener
  /**
   * Binds `127.0.0.1` unless told otherwise, so exposing the dev tools takes
   * a deliberate act. A caller that wants the request listener
   * on its own server, or behind its own tunnel, uses `requestListener`
   * directly and never calls this.
   */
  listen(port: number, host?: string): Promise<Server>
  close(): Promise<void>
}

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/**
 * The status for each refused message. 409 says look again: the head moved, or
 * the conversation has another agent. 410 says it takes no more messages.
 */
const REFUSAL_STATUS = {
  'stale-head': 409,
  'other-agent': 409,
  deleted: 410,
  destroyed: 410,
} as const satisfies Record<Exclude<SendMessageOutcome, { ok: true }>['reason'], number>

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body, undefined, 2))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const CONVERSATION_ROUTE = /^\/conversations\/([^/]+)$/
const CONVERSATION_RUNS_ROUTE = /^\/conversations\/([^/]+)\/runs$/
const CONVERSATION_COST_ROUTE = /^\/conversations\/([^/]+)\/cost$/
const CONVERSATION_REPORT_ROUTE = /^\/conversations\/([^/]+)\/report$/
const CONVERSATION_EVENTS_ROUTE = /^\/conversations\/([^/]+)\/events$/
const CONVERSATION_MESSAGES_ROUTE = /^\/conversations\/([^/]+)\/messages$/
const CONVERSATION_BLOBS_ROUTE = /^\/conversations\/([^/]+)\/blobs$/
const CONVERSATION_STREAM_ROUTE = /^\/conversations\/([^/]+)\/stream$/
const CONVERSATION_HOST_RECORDS_ROUTE = /^\/conversations\/([^/]+)\/host-records$/
const CONVERSATION_ARCHIVE_ROUTE = /^\/conversations\/([^/]+)\/(archive|unarchive)$/
const CONVERSATION_DELETE_ROUTE = /^\/conversations\/([^/]+)\/delete$/
const RUN_TRACE_ROUTE = /^\/runs\/([^/]+)\/trace$/
const RUN_COST_ROUTE = /^\/runs\/([^/]+)\/cost$/
const RUN_REPORT_ROUTE = /^\/runs\/([^/]+)\/report$/
const RUN_VERIFY_ROUTE = /^\/runs\/([^/]+)\/verify$/
const RUN_SLOTS_ROUTE = /^\/runs\/([^/]+)\/slots$/
const RUN_STEP_REQUEST_ROUTE = /^\/runs\/([^/]+)\/steps\/(\d+)\/request$/
const RUN_SCORE_ROUTE = /^\/runs\/([^/]+)\/score$/
const RUN_SUSPENDED_ROUTE = /^\/runs\/([^/]+)\/suspended$/
const RUN_RESUME_ROUTE = /^\/runs\/([^/]+)\/resume$/
const RUN_HOST_RECORDS_ROUTE = /^\/runs\/([^/]+)\/host-records$/

/** How long a delete waits for readers before it answers that they are behind. */
const DELETE_PATIENCE = { attempts: 6, delayMs: 500 }

/**
 * Creates the dev tools HTTP server. It serves the web UI and the JSON routes
 * the UI and the CLI share.
 *
 * @stable
 */
export function createDevtoolsServer(options: DevtoolsServerOptions): DevtoolsServer {
  const { driver } = options
  // Read once here, so a map of agents that cannot be served stops the server at startup.
  const served = options.host === undefined ? undefined : servedAgents(options.host)
  const belongsTo = (recorded: RecordedAgent): string | undefined => agentOf(served, recorded)

  /** What rebuilding a run's requests needs, from the agent that ran it. */
  async function rebuilding(scope: ConversationScope, target: RunId): Promise<VerifyOptions> {
    const found = await rebuildOptions(driver, scope, target, { ...options, served })
    if (found !== undefined) return found
    throw new HttpError(
      501,
      'no renderer configured — pass `renderer` or `host` to `createDevtoolsServer`',
    )
  }

  /** The agent to carry a recorded run on, or to replay it. Refused when it is not served. */
  async function runningAgent(scope: ConversationScope, target: RunId): Promise<HostOptions> {
    if (served === undefined) {
      throw new HttpError(501, 'no host configured — pass `host` to `createDevtoolsServer`')
    }
    const found = await agentToRun(driver, served, scope, target)
    if ('error' in found) throw new HttpError(409, found.error)
    return found.agent
  }

  // How a write in this process tells a watch in this process, without either
  // going back to the database to find out. It only reaches this process, and
  // that is the case it is for: the local loop, where `whorl-dev` is both the
  // thing writing and the thing watching. A database some other process writes
  // is noticed by the hub's own poll instead, a second or two later.
  const local = new LocalLogNotifier()
  const runLog =
    options.log === undefined
      ? undefined
      : createRunLog({
          driver,
          hub: () => hub(),
          write: options.log,
          ...(options.prices === undefined ? {} : { prices: options.prices }),
        })
  const notifier: LogNotifier = runLog?.notifier(local) ?? local

  // Opened on the first message sent, not at startup: a server nobody writes
  // through never opens a writer, which is what keeps the read-only case
  // read-only.
  let openWriters: ConversationWriters | undefined
  const writers = (host: HostOptions | AgentsHostOptions): ConversationWriters => {
    openWriters ??= new ConversationWriters(driver, host.secretHashKey, notifier)
    return openWriters
  }

  // Likewise on the first watch. One hub for the whole server, so two screens
  // on the same conversation share a single read loop per stream.
  let openHub: StreamHub | undefined
  const hub = (): StreamHub => {
    // No `pollIntervalMs`: the hub already tells the two cases apart on its
    // own. A stream this process writes gets a poke and settles onto a slow
    // backstop; a stream nobody here writes never gets one and stays on the
    // fast one. Naming an interval would flatten both into whichever we chose.
    openHub ??= new StreamHub(driver, { notifier })
    return openHub
  }

  /** Tails still open, so shutting down can end them rather than wait on them. */
  const liveTails = new Set<ServerResponse>()

  async function requireScope(query: URLSearchParams): Promise<ConversationScope> {
    const conversation = query.get('conversation')
    if (conversation === null) throw new HttpError(400, 'missing "conversation" query parameter')
    const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
    return { tenantId: tenant, conversationId: conversationId(conversation) }
  }

  async function handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    query: URLSearchParams,
  ): Promise<boolean> {
    if (pathname === '/tenants' && req.method === 'GET') {
      const labeled = options.labelTenant === undefined ? {} : { label: options.labelTenant }
      writeJson(res, 200, { tenants: await listTenants(driver, labeled) })
      return true
    }

    if (pathname === '/conversations' && req.method === 'GET') {
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      writeJson(
        res,
        200,
        await searchConversations(driver, tenant, {
          ...searchOptions(query),
          agentOf: belongsTo,
        }),
      )
      return true
    }

    const conversationMatch = req.method === 'GET' ? CONVERSATION_ROUTE.exec(pathname) : null
    if (conversationMatch?.[1] !== undefined) {
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(conversationMatch[1]),
      }
      writeJson(res, 200, await conversationTree(driver, scope, belongsTo))
      return true
    }

    const conversationRunsMatch =
      req.method === 'GET' ? CONVERSATION_RUNS_ROUTE.exec(pathname) : null
    if (conversationRunsMatch?.[1] !== undefined) {
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(conversationRunsMatch[1]),
      }
      writeJson(res, 200, { runs: await listRuns(driver, scope) })
      return true
    }

    const conversationCostMatch =
      req.method === 'GET' ? CONVERSATION_COST_ROUTE.exec(pathname) : null
    if (conversationCostMatch?.[1] !== undefined) {
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(conversationCostMatch[1]),
      }
      const costOptions = options.prices === undefined ? {} : { prices: options.prices }
      writeJson(res, 200, await conversationCost(driver, scope, costOptions))
      return true
    }

    const conversationReportMatch =
      req.method === 'GET' ? CONVERSATION_REPORT_ROUTE.exec(pathname) : null
    if (conversationReportMatch?.[1] !== undefined) {
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(conversationReportMatch[1]),
      }
      // The same object `whorl conversations report` prints, and the timeline's `report`.
      writeJson(
        res,
        200,
        await conversationReport(driver, scope, {
          ...(options.prices === undefined ? {} : { prices: options.prices }),
          ...(options.hostRecords === undefined ? {} : { hostRecords: options.hostRecords }),
        }),
      )
      return true
    }

    const conversationEventsMatch =
      req.method === 'GET' ? CONVERSATION_EVENTS_ROUTE.exec(pathname) : null
    if (conversationEventsMatch?.[1] !== undefined) {
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(conversationEventsMatch[1]),
      }
      writeJson(
        res,
        200,
        await conversationTimeline(driver, scope, {
          ...(options.prices === undefined ? {} : { prices: options.prices }),
          ...(options.hostRecords === undefined ? {} : { hostRecords: options.hostRecords }),
        }),
      )
      return true
    }

    const conversationRecordsMatch =
      req.method === 'GET' ? CONVERSATION_HOST_RECORDS_ROUTE.exec(pathname) : null
    if (conversationRecordsMatch?.[1] !== undefined) {
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(conversationRecordsMatch[1]),
      }
      writeJson(res, 200, {
        hostRecords: await conversationHostRecords(driver, scope, options.hostRecords),
      })
      return true
    }

    const blobsMatch = CONVERSATION_BLOBS_ROUTE.exec(pathname)
    if (blobsMatch?.[1] !== undefined && (req.method === 'POST' || req.method === 'GET')) {
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(blobsMatch[1]),
      }
      if (req.method === 'POST') {
        if (options.host === undefined)
          throw new HttpError(501, 'no host configured — pass `host` to `createDevtoolsServer`')
        const uploaded = await handleUpload(driver, scope, req, query.get('name') ?? undefined)
        writeJson(res, uploaded.status, uploaded.body)
        return true
      }
      await serveBlob(driver, scope, query.get('uri') ?? '', res)
      return true
    }

    const messagesMatch = req.method === 'POST' ? CONVERSATION_MESSAGES_ROUTE.exec(pathname) : null
    if (messagesMatch?.[1] !== undefined) {
      if (options.host === undefined)
        throw new HttpError(501, 'no host configured — pass `host` to `createDevtoolsServer`')
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(messagesMatch[1]),
      }
      const body = await readJsonBody(req)
      const outcome = await handleSendMessage(
        driver,
        writers(options.host),
        options.host,
        scope,
        body,
      )
      // A refused message is not an error the server made: the head moved, or
      // the conversation is gone, or its id belonged to one that was erased. 409 says "look again and try", which is what
      // a second window on the same conversation should do.
      writeJson(res, outcome.ok ? 202 : REFUSAL_STATUS[outcome.reason], outcome)
      return true
    }

    const archiveMatch = req.method === 'POST' ? CONVERSATION_ARCHIVE_ROUTE.exec(pathname) : null
    if (archiveMatch?.[1] !== undefined) {
      if (options.host === undefined)
        throw new HttpError(501, 'no host configured — pass `host` to `createDevtoolsServer`')
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(archiveMatch[1]),
      }
      const body = await readJsonBody(req)
      if (!isRecord(body) || typeof body['principal'] !== 'string') {
        throw new HttpError(400, '"principal" is required')
      }
      // Archiving a conversation nobody wrote to would create it just to hide it.
      if (!(await conversationExists(driver, scope))) {
        writeJson(res, 404, { ok: false, reason: 'not-found' })
        return true
      }
      const context = {
        traceId: traceId(`trace_${ulid()}`),
        initiator: 'user' as const,
        principal: principalId(body['principal']),
      }
      const archive = archiveMatch[2] === 'archive'
      const outcome = await writers(options.host).using(scope, context.principal, (writer) =>
        setArchived(writer, context, archive),
      )
      writeJson(res, outcome.ok ? 200 : 410, outcome)
      return true
    }

    const deleteMatch = req.method === 'POST' ? CONVERSATION_DELETE_ROUTE.exec(pathname) : null
    if (deleteMatch?.[1] !== undefined) {
      if (options.host === undefined)
        throw new HttpError(501, 'no host configured — pass `host` to `createDevtoolsServer`')
      const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
      const scope: ConversationScope = {
        tenantId: tenant,
        conversationId: conversationId(deleteMatch[1]),
      }
      const body = await readJsonBody(req)
      if (!isRecord(body) || typeof body['principal'] !== 'string') {
        throw new HttpError(400, '"principal" is required')
      }
      if (!(await conversationExists(driver, scope))) {
        writeJson(res, 404, { ok: false, reason: 'not-found' })
        return true
      }
      const context = {
        traceId: traceId(`trace_${ulid()}`),
        initiator: 'user' as const,
        principal: principalId(body['principal']),
      }
      await writers(options.host).using(scope, context.principal, (writer) =>
        markForDeletion(writer, context),
      )
      // The conversation takes no more writes, so the writer this server kept
      // for it has nothing left to do.
      await writers(options.host).release(scope)
      // A reader in this process usually reads past the mark within a second,
      // so a few short looks save the person a second click.
      const outcome = await destroyWhenReady(
        driver,
        scope,
        {
          readers: options.readers ?? (await readersSeen(driver)),
          ...(options.erasers === undefined ? {} : { erasers: options.erasers }),
        },
        DELETE_PATIENCE,
      )
      writeJson(res, 200, { ok: true, ...outcome })
      return true
    }

    if (pathname === '/capabilities' && req.method === 'GET') {
      writeJson(res, 200, {
        write: options.host !== undefined,
        delete: options.host !== undefined,
        agents: [...(served?.byName ?? [])].map(([name, agent]) => capabilityOf(name, agent)),
        ...(served?.defaultAgent === undefined ? {} : { defaultAgent: served.defaultAgent }),
      })
      return true
    }

    if (pathname === '/health' && req.method === 'GET') {
      const healthOptions = {
        ...(options.diagnosticsFile === undefined
          ? {}
          : { diagnosticsFile: options.diagnosticsFile }),
        ...(options.readers === undefined ? {} : { readers: options.readers }),
      }
      writeJson(res, 200, await healthReport(driver, await requireScope(query), healthOptions))
      return true
    }

    const traceMatch = req.method === 'GET' ? RUN_TRACE_ROUTE.exec(pathname) : null
    if (traceMatch?.[1] !== undefined) {
      const scope = await requireScope(query)
      // The same object `whorl runs trace` prints: the trace, and the host's records beside it.
      const [trace, hostRecords] = await Promise.all([
        runTrace(driver, scope, runId(traceMatch[1])),
        runHostRecords(driver, scope, runId(traceMatch[1]), options.hostRecords),
      ])
      writeJson(res, 200, { ...trace, hostRecords })
      return true
    }

    const reportMatch = req.method === 'GET' ? RUN_REPORT_ROUTE.exec(pathname) : null
    if (reportMatch?.[1] !== undefined) {
      const scope = await requireScope(query)
      // The same object `whorl runs report` prints.
      const answer = await runReport(driver, scope, runId(reportMatch[1]), {
        ...(options.prices === undefined ? {} : { prices: options.prices }),
        ...(options.hostRecords === undefined ? {} : { hostRecords: options.hostRecords }),
      })
      if (answer === undefined) throw new HttpError(404, `no run ${reportMatch[1]} here`)
      writeJson(res, 200, answer)
      return true
    }

    const costMatch = req.method === 'GET' ? RUN_COST_ROUTE.exec(pathname) : null
    if (costMatch?.[1] !== undefined) {
      const scope = await requireScope(query)
      const costOptions = options.prices === undefined ? {} : { prices: options.prices }
      writeJson(res, 200, await runCost(driver, scope, runId(costMatch[1]), costOptions))
      return true
    }

    const verifyMatch = req.method === 'GET' ? RUN_VERIFY_ROUTE.exec(pathname) : null
    if (verifyMatch?.[1] !== undefined) {
      const scope = await requireScope(query)
      const target = runId(verifyMatch[1])
      const result = await verifyRun(driver, scope, target, await rebuilding(scope, target))
      writeJson(res, 200, result)
      return true
    }

    const requestMatch = req.method === 'GET' ? RUN_STEP_REQUEST_ROUTE.exec(pathname) : null
    if (requestMatch?.[1] !== undefined && requestMatch[2] !== undefined) {
      const scope = await requireScope(query)
      const step = Number(requestMatch[2])
      const target = runId(requestMatch[1])
      const result = await stepRequest(driver, scope, target, step, await rebuilding(scope, target))
      writeJson(res, 200, result)
      return true
    }

    // Works without a host: a `value` member's text is on the record. Only a
    // `ref` member needs the agent's resolvers to be read again.
    const slotsMatch = req.method === 'GET' ? RUN_SLOTS_ROUTE.exec(pathname) : null
    if (slotsMatch?.[1] !== undefined) {
      const scope = await requireScope(query)
      const target = runId(slotsMatch[1])
      const agent =
        served === undefined ? undefined : await agentOfRun(driver, served, scope, target)
      writeJson(res, 200, await runSlots(driver, scope, target, agent?.slots))
      return true
    }

    const runRecordsMatch = req.method === 'GET' ? RUN_HOST_RECORDS_ROUTE.exec(pathname) : null
    if (runRecordsMatch?.[1] !== undefined) {
      const scope = await requireScope(query)
      writeJson(res, 200, {
        hostRecords: await runHostRecords(
          driver,
          scope,
          runId(runRecordsMatch[1]),
          options.hostRecords,
        ),
      })
      return true
    }

    const scoreMatch = req.method === 'GET' ? RUN_SCORE_ROUTE.exec(pathname) : null
    if (scoreMatch?.[1] !== undefined) {
      const scope = await requireScope(query)
      const scoreOptions = options.scorers === undefined ? {} : { scorers: options.scorers }
      writeJson(res, 200, {
        scores: await scoreRun(driver, scope, runId(scoreMatch[1]), scoreOptions),
      })
      return true
    }

    const suspendedMatch = req.method === 'GET' ? RUN_SUSPENDED_ROUTE.exec(pathname) : null
    if (suspendedMatch?.[1] !== undefined) {
      const scope = await requireScope(query)
      const call = await suspendedCall(driver, scope, runId(suspendedMatch[1]))
      writeJson(res, 200, { call: call ?? null })
      return true
    }

    const resumeMatch = req.method === 'POST' ? RUN_RESUME_ROUTE.exec(pathname) : null
    if (resumeMatch?.[1] !== undefined) {
      if (options.host === undefined)
        throw new HttpError(501, 'no host configured — pass `host` to `createDevtoolsServer`')
      const scope = await requireScope(query)
      const body = await readJsonBody(req)
      const target = runId(resumeMatch[1])
      const agent = await runningAgent(scope, target)
      const outcome = await handleResume(driver, writers(options.host), agent, scope, target, body)
      writeJson(res, 200, outcome)
      return true
    }

    if (pathname === '/replay' && req.method === 'POST') {
      if (options.host === undefined)
        throw new HttpError(501, 'no host configured — pass `host` to `createDevtoolsServer`')
      const body = await readJsonBody(req)
      writeJson(res, 200, await handleReplay(driver, runningAgent, body, notifier))
      return true
    }

    if (pathname === '/compare' && req.method === 'POST') {
      const body = await readJsonBody(req)
      writeJson(res, 200, await handleCompare(driver, body))
      return true
    }

    return false
  }

  /**
   * Holds the response open and writes a line into it whenever the
   * conversation grows. Kept out of `handleApi` on purpose: that function
   * answers "did I handle this?" with a boolean, and a response that is still
   * open when it returns is neither answer.
   */
  async function handleStream(
    req: IncomingMessage,
    res: ServerResponse,
    idParam: string,
    query: URLSearchParams,
  ): Promise<void> {
    // Everything that could be refused is checked before the head goes out.
    // Once an event stream has started there is no status code left to say
    // anything with.
    const tenant = await resolveTenant(driver, query.get('tenant') ?? undefined)
    const scope: ConversationScope = {
      tenantId: tenant,
      conversationId: conversationId(idParam),
    }

    startSse(res)
    liveTails.add(res)
    // A reader that walked away mid-write is not a fault to report.
    res.on('error', () => undefined)

    const stopped = new AbortController()
    req.on('close', () => {
      stopped.abort()
    })

    try {
      await watchConversation({
        driver,
        hub: hub(),
        scope,
        signal: stopped.signal,
        onChanged: () => {
          // Nothing in the frame: what changed is the whole point of asking
          // again, and this only has to wake the reader up.
          writeSseEvent(res, { event: 'changed', data: {} })
        },
      })
    } finally {
      liveTails.delete(res)
      res.end()
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const pathname = url.pathname

    const streamMatch = req.method === 'GET' ? CONVERSATION_STREAM_ROUTE.exec(pathname) : null
    if (streamMatch?.[1] !== undefined) {
      await handleStream(req, res, streamMatch[1], url.searchParams)
      return
    }

    if (await handleApi(req, res, pathname, url.searchParams)) return

    if (options.uiDir !== undefined && (req.method === 'GET' || req.method === 'HEAD')) {
      if (await serveStatic(options.uiDir, pathname, res)) return
    }

    writeJson(res, 404, { error: 'not-found' })
  }

  const requestListener: RequestListener = (req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end()
        return
      }
      // `conversationId()`/`runId()`/`tenantId()`/`principalId()` reject a
      // malformed value with a plain `TypeError` — a caller's bad request,
      // not this server's bug, so it answers 400 rather than 500.
      //
      // A `TenantResolutionError` means the request named no tenant and the
      // database could not supply one: it holds none, or it holds several.
      // The caller fixes that by passing `?tenant=`, so it also answers 400,
      // and the body carries the error's `code` so a script can tell the two
      // cases apart without reading the message.
      if (error instanceof TenantResolutionError) {
        writeJson(res, 400, { error: error.message, code: error.code })
        return
      }
      const status =
        error instanceof HttpError
          ? error.status
          : error instanceof TypeError || error instanceof UnknownSkillError
            ? 400
            : 500
      if (status === 500) console.error('devtools request failed', error)
      writeJson(res, status, { error: errorMessage(error) })
    })
  }

  // Only servers `listen()` itself started. A caller mounting `requestListener`
  // on its own `http.Server` owns that server's lifecycle, not this one.
  const owned = new Set<Server>()

  return {
    requestListener,
    listen(port: number, host = '127.0.0.1'): Promise<Server> {
      const server = createServer(requestListener)
      owned.add(server)
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.removeListener('error', reject)
          resolve(server)
        })
      })
    },
    async close(): Promise<void> {
      // Tails first. A tail is a response that never ends on its own, and
      // `server.close()` below waits for every open response — so one left
      // open is not a slow shutdown, it is no shutdown at all.
      //
      // Two things end them, and either would do on its own. Closing the hub
      // ends what they are watching, which ends them; destroying the responses
      // covers a tail that has not reached the hub yet, in the moment between
      // the connection being answered and its watch starting.
      for (const res of liveTails) res.destroy()
      liveTails.clear()
      runLog?.close()
      await openHub?.close()
      openHub = undefined

      // Every read opens and folds and returns, so reads hold nothing. Writers
      // are the exception: sending a message opens one and keeps it, and a
      // writer left open holds the conversation's epoch against whatever opens
      // it next. Closing the driver stays the caller's job, the same as it is
      // for `createHttpHost`.
      await openWriters?.close()
      openWriters = undefined
      await Promise.all(
        [...owned].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
      )
      owned.clear()
    },
  }
}

/**
 * The filters `GET /conversations` takes: `archived` and `deleted` (each
 * `exclude`, `include` or `only`), `principal`, `q` for text, `since` as an ISO date or epoch
 * milliseconds, `agent`, and `limit`.
 */
function searchOptions(query: URLSearchParams): SearchConversationsOptions {
  const archived = query.get('archived')
  const deleted = query.get('deleted')
  const principal = query.get('principal')
  const search = query.get('q')
  const since = query.get('since')
  const agent = query.get('agent')
  const limit = query.get('limit')
  return {
    ...(archived === null ? {} : { archived: parseMarkFilter(archived, 'archived') }),
    ...(deleted === null ? {} : { deleted: parseMarkFilter(deleted, 'deleted') }),
    ...(principal === null ? {} : { principal }),
    ...(search === null ? {} : { search }),
    ...(since === null ? {} : { since: parseTime(since, 'since') }),
    ...(agent === null ? {} : { agent }),
    ...(limit === null ? {} : { limit: parseLimit(limit, 'limit') }),
  }
}

interface ReplayRequestBody {
  readonly source: {
    readonly tenantId: string
    readonly conversationId: string
    readonly runId: string
  }
  readonly into: { readonly conversationId: string }
  readonly principal: string
  readonly prompt?: { readonly text: string; readonly version?: string }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asReplayBody(value: unknown): ReplayRequestBody {
  if (!isRecord(value)) throw new HttpError(400, 'expected a JSON object body')
  const source = value['source']
  const into = value['into']
  const principal = value['principal']
  if (!isRecord(source) || !isRecord(into) || typeof principal !== 'string') {
    throw new HttpError(400, '"source", "into", and "principal" are required')
  }
  const { tenantId: sourceTenant, conversationId: sourceConversation, runId: sourceRun } = source
  const { conversationId: intoConversation } = into
  if (
    typeof sourceTenant !== 'string' ||
    typeof sourceConversation !== 'string' ||
    typeof sourceRun !== 'string' ||
    typeof intoConversation !== 'string'
  ) {
    throw new HttpError(
      400,
      '"source" needs tenantId, conversationId, runId; "into" needs conversationId',
    )
  }
  const prompt = value['prompt']
  if (
    prompt !== undefined &&
    (!isRecord(prompt) ||
      typeof prompt['text'] !== 'string' ||
      (prompt['version'] !== undefined && typeof prompt['version'] !== 'string'))
  ) {
    throw new HttpError(400, '"prompt", if given, needs text, and its version must be a string')
  }
  return {
    source: { tenantId: sourceTenant, conversationId: sourceConversation, runId: sourceRun },
    into: { conversationId: intoConversation },
    principal,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above
    ...(prompt === undefined ? {} : { prompt: prompt as { text: string; version?: string } }),
  }
}

async function handleReplay(
  driver: StorageDriver,
  agentFor: (scope: ConversationScope, target: RunId) => Promise<HostOptions>,
  body: unknown,
  notifier: LogNotifier,
) {
  const parsed = asReplayBody(body)
  const source = {
    scope: {
      tenantId: tenantId(parsed.source.tenantId),
      conversationId: conversationId(parsed.source.conversationId),
    },
    runId: runId(parsed.source.runId),
  }
  const into = {
    tenantId: source.scope.tenantId,
    conversationId: conversationId(parsed.into.conversationId),
  }
  const context = {
    traceId: traceId(`trace_${ulid()}`),
    initiator: 'user' as const,
    principal: principalId(parsed.principal),
  }
  const host = await agentFor(source.scope, source.runId)
  if (parsed.prompt !== undefined) {
    return editPrompt(driver, host, source, into, context, parsed.prompt, notifier)
  }
  return runReplay(driver, host, { source, into, context, notifier })
}

/** One agent as `/capabilities` lists it: its name, its model, and the skills a person may call. */
function capabilityOf(name: string | undefined, agent: HostOptions) {
  return {
    ...(name === undefined ? {} : { name }),
    model: agent.model,
    ...(agent.callableSkills === undefined ? {} : { skills: agent.callableSkills.list }),
  }
}

/** The optional `skills` of a message: the names of the skills it calls. */
function readSkills(value: unknown): readonly string[] {
  if (value === undefined) return []
  const names: readonly unknown[] = Array.isArray(value) ? value : [undefined]
  return names.map((name) => {
    if (typeof name !== 'string' || name === '') {
      throw new HttpError(400, '"skills" must be a list of names')
    }
    return name
  })
}

async function handleSendMessage(
  driver: StorageDriver,
  writers: ConversationWriters,
  host: HostOptions | AgentsHostOptions,
  scope: ConversationScope,
  body: unknown,
) {
  if (!isRecord(body)) throw new HttpError(400, 'expected a JSON object body')
  const text = body['text']
  const principal = body['principal']
  if (typeof text !== 'string' || typeof principal !== 'string') {
    throw new HttpError(400, '"text" and "principal" are required')
  }
  const expectedHeadNodeId = readExpectedHead(
    body['expectedHeadNodeId'],
    'expectedHeadNodeId' in body,
  )
  const fork = readFork(body['fork'])
  const agent = body['agent']
  if (agent !== undefined && typeof agent !== 'string') {
    throw new HttpError(400, '"agent" must be a string')
  }
  const files = await readFiles(driver, scope, body['files'])
  const skills = readSkills(body['skills'])
  if (text === '' && files.length === 0 && skills.length === 0) {
    throw new HttpError(400, '"text", "files" or "skills" is required')
  }
  const context = {
    traceId: traceId(`trace_${ulid()}`),
    initiator: 'user' as const,
    principal: principalId(principal),
  }
  return sendMessage(driver, writers, host, scope, context, {
    text,
    ...(files.length === 0 ? {} : { files }),
    ...(skills.length === 0 ? {} : { skills }),
    expectedHeadNodeId,
    ...(fork === undefined ? {} : { fork }),
    ...(agent === undefined ? {} : { agent }),
  })
}

async function handleResume(
  driver: StorageDriver,
  writers: ConversationWriters,
  host: HostOptions,
  scope: ConversationScope,
  target: RunId,
  body: unknown,
) {
  if (!isRecord(body)) throw new HttpError(400, 'expected a JSON object body')
  const principal = body['principal']
  const rawToolCallId = body['toolCallId']
  if (typeof principal !== 'string') throw new HttpError(400, '"principal" is required')
  if (typeof rawToolCallId !== 'string' || rawToolCallId.length === 0) {
    throw new HttpError(400, '"toolCallId" is required')
  }
  const answer = readAnswer(body)
  const context = {
    traceId: traceId(`trace_${ulid()}`),
    initiator: 'user' as const,
    principal: principalId(principal),
  }
  return resumeSuspendedCall(
    driver,
    writers,
    host,
    scope,
    context,
    target,
    toolCallId(rawToolCallId),
    answer,
  )
}

/** A resume's `result` for a client-side call, or its `decision` on a call that waits for approval. */
function readAnswer(
  body: Record<string, unknown>,
): { readonly result: ToolResult } | { readonly decision: ToolCallDecision } {
  const decision = body['decision']
  if (decision !== undefined) {
    if (!isRecord(decision) || typeof decision['approved'] !== 'boolean') {
      throw new HttpError(400, '"decision.approved" must be a boolean')
    }
    const reason = decision['reason']
    if (reason !== undefined && typeof reason !== 'string') {
      throw new HttpError(400, '"decision.reason" must be a string')
    }
    const approved = decision['approved']
    return { decision: reason === undefined ? { approved } : { approved, reason } }
  }
  const result = body['result']
  if (!isRecord(result) || typeof result['content'] !== 'string') {
    throw new HttpError(400, '"result.content" or "decision" is required')
  }
  const isError = result['isError']
  if (isError !== undefined && typeof isError !== 'boolean') {
    throw new HttpError(400, '"result.isError" must be a boolean')
  }
  return {
    result: { content: result['content'], ...(isError === undefined ? {} : { isError }) },
  }
}

async function handleCompare(driver: StorageDriver, body: unknown) {
  if (!isRecord(body)) throw new HttpError(400, 'expected a JSON object body')
  const replay = asAddress(body['replay'], 'replay')
  const source = asAddress(body['source'], 'source')
  return compareRuns(driver, replay, source)
}

function asAddress(value: unknown, field: string) {
  if (!isRecord(value)) throw new HttpError(400, `"${field}" is required`)
  const t = value['tenantId']
  const c = value['conversationId']
  const r = value['runId']
  if (typeof t !== 'string' || typeof c !== 'string' || typeof r !== 'string') {
    throw new HttpError(400, `"${field}" needs tenantId, conversationId, runId`)
  }
  return { scope: { tenantId: tenantId(t), conversationId: conversationId(c) }, runId: runId(r) }
}

/** The largest file the dev tools take: 20 MiB, the same default an HTTP host has. */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

/** A media type without parameters or case, or `undefined` for anything that is not one. */
function bareMediaType(value: string | undefined): string | undefined {
  const type = value?.split(';')[0]?.trim().toLowerCase()
  return type !== undefined && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) ? type : undefined
}

/**
 * Stores one uploaded file as a blob in the conversation, from the raw body.
 * The dev tools take the same media types an HTTP host takes by default.
 */
async function handleUpload(
  driver: StorageDriver,
  scope: ConversationScope,
  req: IncomingMessage,
  name: string | undefined,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const mediaType = bareMediaType(req.headers['content-type'])
  if (mediaType === undefined || !DEFAULT_UPLOAD_MEDIA_TYPES.includes(mediaType)) {
    req.resume()
    return { status: 415, body: { error: 'unsupported-media', mediaType: mediaType ?? null } }
  }
  if (
    name !== undefined &&
    // oxlint-disable-next-line no-control-regex -- control characters are what this refuses
    (name.length === 0 || name.length > 255 || /[\u0000-\u001f\u007f/\\]/.test(name))
  ) {
    req.resume()
    throw new HttpError(400, 'a file name is 1 to 255 characters, with no slashes')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no encoding is set, so this yields Buffer chunks
    const piece = chunk as Buffer
    size += piece.byteLength
    if (size > MAX_UPLOAD_BYTES)
      throw new HttpError(413, `a file is at most ${MAX_UPLOAD_BYTES} bytes`)
    chunks.push(piece)
  }
  if (size === 0) throw new HttpError(400, 'an upload holds at least one byte')
  const data = new Uint8Array(Buffer.concat(chunks))
  const part = await storeFile(
    driver,
    scope,
    { data, mediaType, ...(name === undefined ? {} : { name }) },
    ['user-content'],
  )
  return {
    status: 201,
    body: {
      uri: part.uri,
      mediaType,
      bytes: part.bytes,
      hash: part.hash,
      ...(name === undefined ? {} : { name }),
    },
  }
}

/**
 * Serves a blob's bytes, typed by the part that names it. Headers keep a
 * browser from running anything in it.
 */
async function serveBlob(
  driver: StorageDriver,
  scope: ConversationScope,
  uri: string,
  res: ServerResponse,
): Promise<void> {
  const bytes = uri === '' ? undefined : await driver.readBlob(scope, uri)
  const named = bytes === undefined ? undefined : await namingPart(driver, scope, uri)
  if (bytes === undefined || named === undefined) {
    writeJson(res, 404, { error: 'not-found' })
    return
  }
  res.writeHead(200, {
    'Content-Type': named.mediaType,
    'Content-Length': String(bytes.byteLength),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cache-Control': 'private, max-age=31536000, immutable',
  })
  res.end(Buffer.from(bytes))
}

/** The first message part in the conversation that names `uri`. */
async function namingPart(
  driver: StorageDriver,
  scope: ConversationScope,
  uri: string,
): Promise<RefContent | undefined> {
  const events = await readStream(driver, { scope: 'conversation', ...scope })
  for (const event of events) {
    if (event.type !== MESSAGE_APPENDED) continue
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a message.appended payload is a node
    const node = event.payload as MessageNode
    const part = node.parts.find((each) => each.kind === 'ref' && each.uri === uri)
    if (part?.kind === 'ref') return part
  }
  return undefined
}

/**
 * A message's `files`, each read back from the conversation so its size and
 * hash are the bytes' own.
 */
async function readFiles(
  driver: StorageDriver,
  scope: ConversationScope,
  value: unknown,
): Promise<readonly RefContent[]> {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new HttpError(400, '"files" must be a list')
  const parts: RefContent[] = []
  for (const entry of value as readonly unknown[]) {
    if (
      !isRecord(entry) ||
      typeof entry['uri'] !== 'string' ||
      typeof entry['mediaType'] !== 'string'
    ) {
      throw new HttpError(400, 'each of "files" needs "uri" and "mediaType"')
    }
    const name = entry['name']
    if (name !== undefined && typeof name !== 'string')
      throw new HttpError(400, '"name" must be a string')
    const mediaType = bareMediaType(entry['mediaType'])
    if (mediaType === undefined || !DEFAULT_UPLOAD_MEDIA_TYPES.includes(mediaType)) {
      throw new HttpError(400, `the dev tools do not take ${entry['mediaType']} files`)
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- one message's files, one at a time
    const bytes = await driver.readBlob(scope, entry['uri'])
    if (bytes === undefined)
      throw new HttpError(400, `${entry['uri']} was not uploaded to this conversation`)
    parts.push({
      kind: 'ref',
      uri: entry['uri'],
      mediaType,
      bytes: bytes.byteLength,
      hash: sha256(bytes),
      tags: ['user-content'],
      ...(name === undefined ? {} : { name }),
    })
  }
  return parts
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no encoding is set, so this yields Buffer chunks
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    throw new HttpError(400, `invalid JSON body: ${String(error)}`)
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
}

/** Serves a file under `root`, refusing anything a `..` segment would walk out of it. */
async function serveStatic(root: string, pathname: string, res: ServerResponse): Promise<boolean> {
  const relative = pathname === '/' ? '/index.html' : pathname
  const resolved = normalize(join(root, relative))
  if (!resolved.startsWith(normalize(root) + sep) && resolved !== normalize(root)) return false

  try {
    const info = await stat(resolved)
    if (!info.isFile()) return false
    const type = CONTENT_TYPES[extname(resolved)] ?? 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size })
    createReadStream(resolved).pipe(res)
    return true
  } catch {
    return false
  }
}
