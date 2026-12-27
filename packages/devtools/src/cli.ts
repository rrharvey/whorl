/**
 * `whorl`: the same library the server calls, driven from a shell.
 *
 * JSON on stdout and nothing else — prettiness belongs to the web UI, and a
 * program is the primary reader here. Every listing carries the ids the next
 * command takes, so a review is a pipeline: `whorl runs list <conv> | jq
 * '.runs[] | select(.outcome == "failed") | .runId'`. Exit codes follow
 * `grep`'s convention: 0
 * means the command ran and the answer is clean, 1 means it ran and the
 * answer is not clean (only `verify` and `compare` have an answer to be
 * unclean about), 2 means the command could not run at all.
 *
 * `runCli` takes no renderer or adapter of its own — the framework ships no
 * provider, so the bare `whorl` bin can list, trace, cost, and score, but
 * `verify` and `replay` need a `host` a caller injects. An application that
 * wants those wired up writes its own few-line bin importing `runCli` and
 * passing its own `HostOptions`, the same way it would give `createHttpHost`
 * a renderer. A host whose log is not a SQLite file passes `openDriver` in the
 * same bin, and every command then reads that log instead.
 */

import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { openConversation } from '@rharvey/whorl/conversation'
import type { HostRecorder, PriceSheet } from '@rharvey/whorl/metrics'
import type { AnyScorer } from '@rharvey/whorl/eval'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import type { Renderer } from '@rharvey/whorl/run'
import { conversationId, principalId, runId as toRunId, traceId, ulid } from '@rharvey/whorl/events'
import { conversationExists, setArchived } from './archive.js'
import {
  conversationTree,
  parseMarkFilter,
  parseLimit,
  parseTime,
  searchConversations,
} from './conversations.js'
import { loadConfig } from './config-file.js'
import { conversationCost, runCost } from './cost.js'
import { stepRequest, verifyRun } from './context.js'
import { openDriver, resolveDatabasePath } from './db.js'
import { healthReport } from './health.js'
import {
  agentOf,
  agentOfRun,
  agentToRun,
  rebuildOptions,
  servedAgents,
  type RebuildSources,
  type RecordedAgent,
  type ServedAgents,
} from './agents.js'
import type { AgentsHostOptions, HostOptions } from './host.js'
import {
  hostRecordErasers,
  hostRecordsFrom,
  runHostRecords,
  type HostRecordsProvider,
} from './host-records.js'
import {
  destroyWhenReady,
  markForDeletion,
  readersSeen,
  retryDeletions,
  type DeletionSettings,
} from './deletion.js'
import { compareRuns, editPrompt, runReplay } from './replay.js'
import { conversationReport, runReport } from './report.js'
import { listRuns, runTrace, suspendedCall } from './runs.js'
import { scoreRun } from './score.js'
import { configuredHost, type ServeConfig } from './serve-config.js'
import { runSlots } from './slots.js'
import { listTenants, resolveTenant } from './tenant.js'

/**
 * What the `whorl` CLI needs from outside: how to open the log, and the host's
 * config. Tests pass their own.
 *
 * @stable
 */
export interface CliDeps {
  /**
   * Opens the log the commands read, in place of the SQLite file at `path`.
   * A test passes an in-memory store. A host whose log lives elsewhere, such as
   * Postgres, opens its own driver here and may ignore `path`. It may answer
   * with a promise, because opening a database over the network is
   * asynchronous, and devtools takes no dependency on any database's client.
   */
  readonly openDriver?: (path: string) => StorageDriver | Promise<StorageDriver>
  /** Enables `verify` and `replay`. Without it, both exit 2 with a plain explanation. */
  readonly host?: HostOptions | AgentsHostOptions
  /**
   * Enables `verify` without `host`, for a bin that should check contexts and
   * never write. When both are given, this one wins.
   */
  readonly renderer?: Renderer
  /**
   * More renderers for `request` and `verify`. Each step is rebuilt by the one
   * whose version it recorded.
   */
  readonly renderers?: readonly Renderer[]
  /** The host's own records of a run's work, printed by `runs trace` beside its entries. */
  readonly hostRecords?: HostRecordsProvider
  /**
   * The recorder the host's tools write to. When it has no store and the
   * database is SQLite, the commands bind the SQLite store and read its rows.
   * `hostRecords` wins when both are given.
   */
  readonly hostRecorder?: HostRecorder
  readonly prices?: PriceSheet
  readonly scorers?: readonly AnyScorer[]
  /**
   * The readers a delete waits for, by checkpoint name. Omit it and a delete
   * waits for every reader that has saved a place on any stream in the
   * database. An empty list waits for none.
   */
  readonly readers?: readonly string[]
}

/**
 * What a CLI command produced: its exit code and the text for standard output.
 *
 * @stable
 */
export interface CliResult {
  readonly exitCode: number
  readonly stdout: string
}

/** What a command runs with: the caller's deps, and the agents the config or the caller serves. */
interface CommandDeps extends CliDeps {
  readonly served?: ServedAgents
}

/** Rebuilding needs an agent's own slots, so it uses the agents the caller passed and no others. */
function rebuildSources(deps: CliDeps): RebuildSources {
  return {
    served: deps.host === undefined ? undefined : servedAgents(deps.host),
    ...(deps.renderer === undefined ? {} : { renderer: deps.renderer }),
    ...(deps.renderers === undefined ? {} : { renderers: deps.renderers }),
  }
}

class UsageError extends Error {}

interface ParsedArgs {
  readonly command: string
  readonly sub?: string
  readonly positionals: readonly string[]
  readonly flags: ReadonlyMap<string, string>
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const [command, maybeSub, ...rest] = argv
  if (command === undefined) throw new UsageError('no command given')
  const hasSub = COMMANDS_WITH_SUBCOMMAND.has(command)
  const sub = hasSub ? maybeSub : undefined
  const remainder = hasSub ? rest : maybeSub === undefined ? [] : [maybeSub, ...rest]

  const positionals: string[] = []
  const flags = new Map<string, string>()
  for (let i = 0; i < remainder.length; i += 1) {
    const token = remainder[i]
    if (token === undefined) continue
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      if (eq >= 0) {
        flags.set(token.slice(2, eq), token.slice(eq + 1))
        continue
      }
      const value = remainder[i + 1]
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`--${token.slice(2)} needs a value`)
      }
      flags.set(token.slice(2), value)
      i += 1
      continue
    }
    positionals.push(token)
  }
  return { command, ...(sub === undefined ? {} : { sub }), positionals, flags }
}

const COMMANDS_WITH_SUBCOMMAND = new Set(['conversations', 'runs'])

function requirePositional(args: ParsedArgs, index: number, name: string): string {
  const value = args.positionals[index]
  if (value === undefined) throw new UsageError(`missing argument: ${name}`)
  return value
}

function requireFlag(args: ParsedArgs, name: string): string {
  const value = args.flags.get(name)
  if (value === undefined) throw new UsageError(`missing --${name}`)
  return value
}

/**
 * Runs one `whorl` command and returns its exit code and output. The command
 * line binary calls this, and so can a test or a host.
 *
 * @stable
 */
export async function runCli(argv: readonly string[], deps: CliDeps = {}): Promise<CliResult> {
  let args: ParsedArgs
  try {
    args = parseArgs(argv)
  } catch (error) {
    return fail(error)
  }

  // `--config` reads the same file `whorl-dev --config` reads. The CLI takes
  // its price sheet, its host-records provider, its recorder and its database
  // path. Its
  // `hostOptions` stay unused, so `verify` and `replay` still need a bin that
  // passes a host. Anything the embedding bin passed in `deps` wins.
  const configFlag = args.flags.get('config')
  let config: ServeConfig = {}
  if (configFlag !== undefined) {
    if (!existsSync(resolve(process.cwd(), configFlag))) {
      return fail(new Error(`no config at ${configFlag}`))
    }
    try {
      config = await loadConfig(configFlag)
    } catch (error) {
      return fail(error)
    }
  }
  const configDir =
    configFlag === undefined ? undefined : dirname(resolve(process.cwd(), configFlag))
  const host = deps.host ?? configuredHost(config)
  let served: ServedAgents | undefined
  try {
    served =
      host === undefined
        ? undefined
        : servedAgents({ ...host, secretHashKey: unusedSecretHashKey() })
  } catch (error) {
    return fail(error)
  }
  const withConfig: CommandDeps = {
    ...deps,
    // Which agent a conversation belongs to can depend on the agents served,
    // so the list agrees with `whorl-dev` when both read one config.
    ...(served === undefined ? {} : { served }),
    ...(deps.prices === undefined && config.prices !== undefined ? { prices: config.prices } : {}),
    ...(deps.hostRecords === undefined && config.hostRecords !== undefined
      ? { hostRecords: config.hostRecords }
      : {}),
    ...(deps.hostRecorder === undefined && config.hostRecorder !== undefined
      ? { hostRecorder: config.hostRecorder }
      : {}),
    ...(deps.readers === undefined && config.readers !== undefined
      ? { readers: config.readers }
      : {}),
  }

  // `--db` wins over the config's `db`, which resolves against the config
  // file's own directory, the same way `whorl-dev` resolves it.
  const dbFlag = args.flags.get('db')
  const dbPath =
    dbFlag === undefined && config.db !== undefined && configDir !== undefined
      ? resolve(configDir, config.db)
      : resolveDatabasePath(dbFlag === undefined ? {} : { path: dbFlag })

  // `SqliteDriver` creates a missing file rather than refusing it — right for
  // a host starting fresh, wrong for a typo'd `--db` that would otherwise
  // silently open an empty database and report "no tenants" with nothing
  // pointing at why. Checked only for the real driver: a caller supplying
  // `deps.openDriver` (tests, an in-process store) owns what "exists" means.
  if (deps.openDriver === undefined && dbPath !== ':memory:' && !existsSync(dbPath)) {
    return fail(new Error(`no such database: ${dbPath}`))
  }
  let driver: StorageDriver
  try {
    driver = deps.openDriver ? await deps.openDriver(dbPath) : openDriver({ path: dbPath })
  } catch (error) {
    // A database that cannot be reached is a command that could not run, and
    // says so on stdout like every other one.
    return fail(error)
  }

  // A recorder is bound to the database only when a command asks for records.
  // Binding creates the recorder's table, and a command such as `tenants`
  // should leave the file as it found it.
  const recorded: HostRecordsProvider | undefined =
    withConfig.hostRecords ??
    (withConfig.hostRecorder === undefined
      ? undefined
      : (scope, runIds) =>
          hostRecordsFrom(withConfig, driver)?.(scope, runIds) ?? Promise.resolve([]))

  try {
    return await dispatch(driver, args, {
      ...withConfig,
      ...(recorded === undefined ? {} : { hostRecords: recorded }),
    })
  } catch (error) {
    return fail(error)
  } finally {
    await driver.close()
  }
}

/**
 * The readers and erasers a delete uses. With no readers named it waits for
 * every reader that has saved a place in the database.
 */
async function deletionSettings(deps: CliDeps, driver: StorageDriver): Promise<DeletionSettings> {
  // Gives a recorder made without a store its SQLite store, so its erase
  // reaches the rows `whorl-dev` wrote.
  hostRecordsFrom(deps, driver)
  return {
    readers: deps.readers ?? (await readersSeen(driver)),
    erasers: hostRecordErasers(deps),
  }
}

/** Who the CLI writes as when a command names no `--principal`. */
const CLI_PRINCIPAL = 'devtools'

/**
 * A key for a writer that writes no content. The key hashes a secret the
 * writer drops from a message, and archiving writes no message, so it is never
 * used. A fresh one stands in, so the bare `whorl` bin needs no host to archive.
 */
function unusedSecretHashKey(): { readonly id: string; readonly key: Uint8Array } {
  return { id: 'whorl-cli-unused', key: new Uint8Array(randomBytes(32)) }
}

function fail(error: unknown): CliResult {
  const message = error instanceof Error ? error.message : String(error)
  return { exitCode: 2, stdout: `${JSON.stringify({ error: message })}\n` }
}

function ok(body: unknown): CliResult {
  return { exitCode: 0, stdout: `${JSON.stringify(body, undefined, 2)}\n` }
}

async function scopeFrom(
  driver: StorageDriver,
  args: ParsedArgs,
  conversation: string,
): Promise<ConversationScope> {
  const tenant = await resolveTenant(driver, args.flags.get('tenant'))
  return { tenantId: tenant, conversationId: conversationId(conversation) }
}

async function dispatch(
  driver: StorageDriver,
  args: ParsedArgs,
  deps: CommandDeps,
): Promise<CliResult> {
  if (args.command === 'tenants') {
    return ok({ tenants: await listTenants(driver) })
  }

  if (args.command === 'conversations') {
    if (args.sub === 'list') {
      const tenant = await resolveTenant(driver, args.flags.get('tenant'))
      const archived = args.flags.get('archived')
      const deleted = args.flags.get('deleted')
      const principal = args.flags.get('principal')
      const search = args.flags.get('search')
      const since = args.flags.get('since')
      const agent = args.flags.get('agent')
      const limit = args.flags.get('limit')
      return ok(
        await searchConversations(driver, tenant, {
          ...(archived === undefined ? {} : { archived: parseMarkFilter(archived, '--archived') }),
          ...(deleted === undefined ? {} : { deleted: parseMarkFilter(deleted, '--deleted') }),
          ...(principal === undefined ? {} : { principal }),
          ...(search === undefined ? {} : { search }),
          ...(since === undefined ? {} : { since: parseTime(since, '--since') }),
          ...(agent === undefined ? {} : { agent }),
          ...(deps.served === undefined
            ? {}
            : { agentOf: (recorded: RecordedAgent) => agentOf(deps.served, recorded) }),
          ...(limit === undefined ? {} : { limit: parseLimit(limit, '--limit') }),
        }),
      )
    }
    if (args.sub === 'show') {
      const id = requirePositional(args, 0, 'conversationId')
      return ok(await conversationTree(driver, await scopeFrom(driver, args, id)))
    }
    if (args.sub === 'cost') {
      const id = requirePositional(args, 0, 'conversationId')
      const scope = await scopeFrom(driver, args, id)
      const costOptions = deps.prices === undefined ? {} : { prices: deps.prices }
      return ok(await conversationCost(driver, scope, costOptions))
    }
    if (args.sub === 'report') {
      const id = requirePositional(args, 0, 'conversationId')
      const scope = await scopeFrom(driver, args, id)
      return ok(
        await conversationReport(driver, scope, {
          ...(deps.prices === undefined ? {} : { prices: deps.prices }),
          ...(deps.hostRecords === undefined ? {} : { hostRecords: deps.hostRecords }),
        }),
      )
    }
    if (args.sub === 'archive' || args.sub === 'unarchive') {
      const id = requirePositional(args, 0, 'conversationId')
      const scope = await scopeFrom(driver, args, id)
      if (!(await conversationExists(driver, scope))) {
        throw new Error(`no conversation ${id} in tenant ${scope.tenantId}`)
      }
      const principal = principalId(args.flags.get('principal') ?? CLI_PRINCIPAL)
      const conversation = await openConversation(driver, scope, {
        secretHashKey: unusedSecretHashKey(),
        principal,
      })
      try {
        const outcome = await setArchived(
          conversation,
          { traceId: traceId(`trace_${ulid()}`), initiator: 'user', principal },
          args.sub === 'archive',
        )
        if (!outcome.ok) throw new Error(`conversation ${id} was deleted and takes no more writes`)
        return ok(outcome)
      } finally {
        await conversation.close()
      }
    }
    if (args.sub === 'delete') {
      const settings = await deletionSettings(deps, driver)
      const id = requirePositional(args, 0, 'conversationId')
      const scope = await scopeFrom(driver, args, id)
      if (!(await conversationExists(driver, scope))) {
        throw new Error(`no conversation ${id} in tenant ${scope.tenantId}`)
      }
      const principal = principalId(args.flags.get('principal') ?? CLI_PRINCIPAL)
      const conversation = await openConversation(driver, scope, {
        secretHashKey: unusedSecretHashKey(),
        principal,
      })
      try {
        await markForDeletion(conversation, {
          traceId: traceId(`trace_${ulid()}`),
          initiator: 'user',
          principal,
        })
      } finally {
        await conversation.close()
      }
      const outcome = await destroyWhenReady(driver, scope, settings)
      // 1 when the conversation is marked and still waits on a reader, the
      // same "ran, and the answer is not clean" as `verify`.
      return {
        exitCode: outcome.destroyed ? 0 : 1,
        stdout: `${JSON.stringify(outcome, undefined, 2)}\n`,
      }
    }
    if (args.sub === 'destroy') {
      const settings = await deletionSettings(deps, driver)
      const tenant = await resolveTenant(driver, args.flags.get('tenant'))
      const retried = await retryDeletions(driver, tenant, settings)
      const waiting = retried.some((retry) => !retry.outcome.destroyed)
      return {
        exitCode: waiting ? 1 : 0,
        stdout: `${JSON.stringify({ conversations: retried }, undefined, 2)}\n`,
      }
    }
    throw new UsageError(`unknown "conversations" subcommand: ${args.sub ?? '(none)'}`)
  }

  if (args.command === 'runs') {
    if (args.sub === 'list') {
      const id = requirePositional(args, 0, 'conversationId')
      const scope = await scopeFrom(driver, args, id)
      return ok({ runs: await listRuns(driver, scope) })
    }
    if (args.sub === 'trace') {
      const runId = requirePositional(args, 0, 'runId')
      const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
      const [trace, hostRecords] = await Promise.all([
        runTrace(driver, scope, toRunId(runId)),
        runHostRecords(driver, scope, toRunId(runId), deps.hostRecords),
      ])
      // `--step` keeps one step's events and `--tool-call` one call's, so a
      // reader who wants one model call or one tool call does not page through
      // the run. The counts above the entries still describe the whole run.
      const stepFlag = args.flags.get('step')
      const step = stepFlag === undefined ? undefined : Number(stepFlag)
      if (step !== undefined && (!Number.isInteger(step) || step < 0)) {
        throw new UsageError('--step must be a step index, counting from 0')
      }
      const toolCall = args.flags.get('tool-call')
      const entries = trace.entries.filter(
        (entry) =>
          (step === undefined || entry.stepIndex === step) &&
          (toolCall === undefined || entry.toolCallId === toolCall),
      )
      return ok({ ...trace, entries, hostRecords })
    }
    if (args.sub === 'cost') {
      const runId = requirePositional(args, 0, 'runId')
      const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
      const costOptions = deps.prices === undefined ? {} : { prices: deps.prices }
      return ok(await runCost(driver, scope, toRunId(runId), costOptions))
    }
    if (args.sub === 'report') {
      const runId = requirePositional(args, 0, 'runId')
      const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
      const answer = await runReport(driver, scope, toRunId(runId), {
        ...(deps.prices === undefined ? {} : { prices: deps.prices }),
        ...(deps.hostRecords === undefined ? {} : { hostRecords: deps.hostRecords }),
      })
      if (answer === undefined)
        throw new Error(`no run ${runId} in conversation ${scope.conversationId}`)
      return ok(answer)
    }
    if (args.sub === 'score') {
      const runId = requirePositional(args, 0, 'runId')
      const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
      const scoreOptions = deps.scorers === undefined ? {} : { scorers: deps.scorers }
      const scores = await scoreRun(driver, scope, toRunId(runId), scoreOptions)
      return ok({ scores })
    }
    if (args.sub === 'slots') {
      const runId = requirePositional(args, 0, 'runId')
      const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
      const agent =
        deps.host === undefined
          ? undefined
          : await agentOfRun(driver, servedAgents(deps.host), scope, toRunId(runId))
      return ok(await runSlots(driver, scope, toRunId(runId), agent?.slots))
    }
    if (args.sub === 'suspended') {
      const runId = requirePositional(args, 0, 'runId')
      const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
      const call = await suspendedCall(driver, scope, toRunId(runId))
      // Exit 1 for "waiting" rather than 0 for "ran cleanly": a review script
      // gating on "is anything stuck" wants that in the exit code, the same
      // as `verify`'s diverged/clean split.
      return {
        exitCode: call === undefined ? 0 : 1,
        stdout: `${JSON.stringify({ call: call ?? null }, undefined, 2)}\n`,
      }
    }
    if (args.sub === 'request') {
      const runId = requirePositional(args, 0, 'runId')
      const step = Number(requireFlag(args, 'step'))
      if (!Number.isInteger(step) || step < 0) {
        throw new UsageError('--step must be a step index, counting from 0')
      }
      const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
      const rebuild = await rebuildOptions(driver, scope, toRunId(runId), rebuildSources(deps))
      if (rebuild === undefined) {
        return {
          exitCode: 2,
          stdout: `${JSON.stringify({ error: 'no renderer configured — embed runCli() with a `renderer` or `host` to use request' })}\n`,
        }
      }
      const result = await stepRequest(driver, scope, toRunId(runId), step, rebuild)
      // The same split as `verify`: 0 when the rebuild is what was sent, 1
      // when it is not, 2 when nothing could be rebuilt.
      const exitCode = result.status === 'match' ? 0 : result.status === 'mismatch' ? 1 : 2
      return { exitCode, stdout: `${JSON.stringify(result, undefined, 2)}\n` }
    }
    if (args.sub === 'verify') {
      const runId = requirePositional(args, 0, 'runId')
      const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
      const rebuild = await rebuildOptions(driver, scope, toRunId(runId), rebuildSources(deps))
      if (rebuild === undefined) {
        return {
          exitCode: 2,
          stdout: `${JSON.stringify({ error: 'no renderer configured — embed runCli() with a `renderer` or `host` to use verify' })}\n`,
        }
      }
      const result = await verifyRun(driver, scope, toRunId(runId), rebuild)
      // clean -> 0 (ran, and the record checks out); diverged -> 1 (ran, and
      // it doesn't); incomplete -> 2 (didn't fully check, so neither answer
      // is warranted) — see `VerificationStatus`.
      const exitCode = result.status === 'clean' ? 0 : result.status === 'diverged' ? 1 : 2
      return { exitCode, stdout: `${JSON.stringify(result, undefined, 2)}\n` }
    }
    throw new UsageError(`unknown "runs" subcommand: ${args.sub ?? '(none)'}`)
  }

  if (args.command === 'health') {
    const scope = await scopeFrom(driver, args, requireFlag(args, 'conversation'))
    const diagnosticsFile = args.flags.get('diagnostics-file')
    return ok(
      await healthReport(driver, scope, {
        ...(diagnosticsFile === undefined ? {} : { diagnosticsFile }),
        ...(deps.readers === undefined ? {} : { readers: deps.readers }),
        // A command run by hand can afford to read the whole tenant.
        markedForDeletion: true,
      }),
    )
  }

  if (args.command === 'replay') {
    if (deps.host === undefined) {
      return {
        exitCode: 2,
        stdout: `${JSON.stringify({ error: 'no host configured — embed runCli() with a `host` to use replay' })}\n`,
      }
    }
    const runId = requirePositional(args, 0, 'runId')
    const source = {
      scope: await scopeFrom(driver, args, requireFlag(args, 'conversation')),
      runId: toRunId(runId),
    }
    const found = await agentToRun(driver, servedAgents(deps.host), source.scope, source.runId)
    if ('error' in found) throw new Error(found.error)
    const host = found.agent
    const intoConversation = requireFlag(args, 'into')
    const into: ConversationScope = {
      tenantId: source.scope.tenantId,
      conversationId: conversationId(intoConversation),
    }
    const context = {
      traceId: traceId(`trace_${ulid()}`),
      initiator: 'user' as const,
      principal: principalId(requireFlag(args, 'principal')),
    }
    const promptText = args.flags.get('prompt-text')
    const promptVersion = args.flags.get('prompt-version')
    const result =
      promptText !== undefined
        ? await editPrompt(driver, host, source, into, context, {
            text: promptText,
            ...(promptVersion === undefined ? {} : { version: promptVersion }),
          })
        : await runReplay(driver, host, { source, into, context })
    return ok(result)
  }

  if (args.command === 'compare') {
    const tenant = await resolveTenant(driver, args.flags.get('tenant'))
    const replay = {
      scope: {
        tenantId: tenant,
        conversationId: conversationId(requireFlag(args, 'replay-conversation')),
      },
      runId: toRunId(requireFlag(args, 'replay-run')),
    }
    const source = {
      scope: {
        tenantId: tenant,
        conversationId: conversationId(requireFlag(args, 'source-conversation')),
      },
      runId: toRunId(requireFlag(args, 'source-run')),
    }
    const taint = await compareRuns(driver, replay, source)
    return { exitCode: taint.tainted ? 1 : 0, stdout: `${JSON.stringify(taint, undefined, 2)}\n` }
  }

  throw new UsageError(`unknown command: ${args.command}`)
}
