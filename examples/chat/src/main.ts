/**
 * A chat you can step through.
 *
 * This is the smallest thing that uses the whole stack: a SQLite file, a
 * conversation tree, the default assembly policy, the Anthropic renderer and
 * adapter, and one `runTurn` per message you type. Nothing here is framework
 * code — it is what a host writes.
 *
 * The point is the `/log` command. Chatting proves the turn works; reading the
 * run stream afterwards is how you see what it recorded, which is the part the
 * design is actually about.
 *
 * The database is a real file and the conversation id is stable, so quitting
 * and starting again resumes where you left off. That is the tree being a fold
 * over the log rather than something held in memory.
 */

/* oxlint-disable eslint/no-console -- it is a terminal program */

import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { anthropicAdapter, anthropicRenderer, DEFAULT_MODEL } from '@rharvey/whorl-anthropic'
import {
  AUDIT_FILTER_VERSION,
  createAuditProjection,
  type AuditContentRef,
  type AuditDetails,
} from '@rharvey/whorl/audit'
import {
  currentPath,
  openConversation,
  pathTo,
  type CommandContext,
  type ConversationWriter,
  type SecretHashKey,
} from '@rharvey/whorl/conversation'
import {
  classifyWriteFault,
  createDiagnosticsReader,
  deltaSink,
  findStalledRuns,
  JsonlDiagnosticSink,
  readJsonlTail,
  tee,
  watchReaderLag,
  type DiagnosticRecord,
} from '@rharvey/whorl/diagnostics'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  ulid,
  type DurableEvent,
  type RunId,
} from '@rharvey/whorl/events'
import { StreamHub, type ConversationScope, type StorageDriver } from '@rharvey/whorl/log'
import { createMetricsProjection, staticPriceSheet } from '@rharvey/whorl/metrics'
import {
  CONTEXT_ASSEMBLED,
  DEFAULT_POLICY,
  inlineText,
  hasValue,
  isStated,
  readStatement,
  MODEL_OUTPUT_DELTA,
  readStream,
  recoverRuns,
  renderedHash,
  RUN_EVENT_VERSIONS,
  resolveConfig,
  runTurn,
  type AssemblyConfig,
  type ContextAssembledPayload,
  type ModelAdapter,
  type Restated,
} from '@rharvey/whorl/run'
import { toolRegistry, type ToolHandler } from '@rharvey/whorl/tools'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { SqliteAuditStore, SqliteMetricsStore } from '@rharvey/whorl/sqlite-stores'

const DATABASE = process.env['WHORL_DB'] ?? 'data/chat.db'

/**
 * Diagnostics goes to a file rather than into the database, which is the one
 * place this example's three readers deliberately differ.
 *
 * Audit and metrics keep records somebody will ask about later, so their rows
 * go in the same file as the log and each writes its position beside them.
 * Diagnostics keeps nothing that has to survive — so it writes lines to a file
 * that rotates, and it saves no position at all. The reference driver is
 * `node:sqlite`, which is synchronous, so a table would also mean disk latency
 * inside a model call.
 */
const DIAGNOSTICS_FILE = process.env['WHORL_DIAGNOSTICS'] ?? 'data/diagnostics.jsonl'

const SCOPE: ConversationScope = {
  tenantId: tenantId('local'),
  conversationId: conversationId(process.env['WHORL_CONVERSATION'] ?? 'conv_chat'),
}

/** A host-issued pseudonym. A real one would come from your auth layer. */
const PRINCIPAL = principalId('usr_local')

/**
 * **Made-up rates.** They are here so the example can print a dollar figure, and
 * they are not maintained and not anybody's real prices. The framework ships no
 * prices at all, on purpose — a table inside it would be wrong within a quarter,
 * and wrong where being wrong costs money. A real host puts its own contract's
 * numbers here, and every row metrics writes is stamped with the sheet's version
 * so an old number always explains itself.
 */
const PRICES = staticPriceSheet({
  version: 'example@1',
  prices: {
    [`anthropic/${DEFAULT_MODEL}`]: {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
      cacheWritePerMillion: 3.75,
    },
  },
})

const SYSTEM_PROMPT = {
  text: 'You are a concise assistant. Two or three sentences unless asked for more.',
  version: 'chat@1',
}

/**
 * What the turn is sent with. `/verify` does not read it.
 *
 * Everything here that changes the rendered bytes is recorded on
 * `context.assembled`, so a rebuild reads it back off the log instead of
 * trusting this constant to still hold what the turn was sent with. That is
 * what lets a host template its prompt per turn without losing the ability to
 * rebuild.
 */
const ASSEMBLY: AssemblyConfig = {
  budgetLimit: 200_000,
  systemPrompt: SYSTEM_PROMPT,
}

/**
 * One tool, so the loop has a reason to take a second step.
 *
 * It is read-only and not `effectful`: it reads a clock and changes nothing, so
 * it needs no intent barrier and no idempotency key. It registers no eval spec
 * either, which is the ordinary case — a replay would match it on every
 * argument and fail on a miss. Ask "what time is it in Tokyo" and watch `/log`
 * — the run stream grows a `tool.call.requested`, a `tool.call.started`, a
 * `tool.call.completed`, and a second `step.started`.
 */
const CLOCK: ToolHandler = {
  declaration: {
    name: 'current_time',
    description: 'The current time in a given IANA time zone, such as Asia/Tokyo.',
    inputSchema: {
      type: 'object',
      properties: { timeZone: { type: 'string', description: 'An IANA time zone name' } },
      required: ['timeZone'],
    },
    schemaVersion: '1',
    effectful: false,
  },
  run(args) {
    const zone = typeof args['timeZone'] === 'string' ? args['timeZone'] : 'UTC'
    try {
      // `sv-SE` because it formats as `2026-08-08 08:13:00`. The obvious choice,
      // `en-GB`, gives `08/08/2026` — and a model handed `08/09/2026` reads it
      // as September if it happens to be thinking in American. Unambiguous
      // output is a tool's job, not something to hope the model gets right.
      return { content: `${new Date().toLocaleString('sv-SE', { timeZone: zone })} (${zone})` }
    } catch {
      // A result, not a throw. The tool ran and the answer is "no such zone",
      // which is something the model can act on.
      return { content: `unknown time zone: ${zone}`, isError: true }
    }
  },
}

const TOOLS = toolRegistry([CLOCK])

/**
 * The Anthropic SDK reads `ANTHROPIC_API_KEY` on its own. `CLAUDE_API_KEY` is
 * accepted too, because that is what people tend to already have in a `.env`.
 */
function apiKey(): string {
  const key = process.env['ANTHROPIC_API_KEY'] ?? process.env['CLAUDE_API_KEY']
  if (key === undefined || key === '') {
    throw new Error(
      'no API key: set ANTHROPIC_API_KEY or CLAUDE_API_KEY, or put one in .env and run `pnpm chat`',
    )
  }
  return key
}

/**
 * The key that hashes a dropped secret, as 32 or more bytes of hex.
 *
 * Read from the environment and not generated at startup, because the hash it
 * produces is written into permanent events: a key that changed every boot
 * would leave yesterday's records impossible to check. It also must not live in
 * the database file, since that is the thing it protects.
 *
 * Hex rather than a passphrase so a short one cannot slip through looking fine.
 */
function secretHashKey(): SecretHashKey {
  const advice = 'set WHORL_SECRET_HASH_KEY to 32 bytes of hex, e.g. `openssl rand -hex 32`'
  const hex = process.env['WHORL_SECRET_HASH_KEY']
  if (hex === undefined || hex === '') throw new Error(`no secret hash key: ${advice}`)
  // `Buffer.from` stops at the first pair that is not hex, so a passphrase
  // lands here as something far too short rather than as an error of its own.
  const key = Buffer.from(hex, 'hex')
  if (key.length < 32) throw new Error(`secret hash key is only ${key.length} bytes: ${advice}`)
  return { id: 'k1', key }
}

/** How much of the trail `/audit` prints. The table itself has no ceiling. */
const TRAIL_LINES = 20

const HELP = `
  /log     the run stream from the last turn, and its context.assembled
  /verify  rebuild that turn's payload from the record and check the hash
  /cost    what the metrics projection says this conversation has spent
  /audit   what the audit projection kept, and on whose authority
  /diag    the last diagnostics records, and how far the two readers are behind
  /stalled runs whose stream ends on a model call that never came back
  /tree    the path from the root to the head
  /help    this
  /quit    leave
`

async function main(): Promise<void> {
  const store = new SqliteDriver({ path: DATABASE })
  const io = createInterface({ input: stdin, output: stdout })
  const hub = new StreamHub(store)
  // Two readers of the log, and neither is wired into the turn — nothing below
  // hands them anything. Each follows the conversation, finds every run's stream
  // on its own, and keeps its own place under its own name.
  //
  // Both put their rows in the same file as the log, so one path holds this
  // example's whole state. That is what lets the checkpoints be real: each store
  // writes its rows and its position in one transaction, and a restart picks up
  // where it stopped instead of folding the conversation from the beginning.
  const meterRows = new SqliteMetricsStore(store)
  const meter = createMetricsProjection({ driver: store, hub, store: meterRows, prices: PRICES })
  const trailRows = new SqliteAuditStore(store)
  const trail = createAuditProjection({ driver: store, hub, store: trailRows })
  // The third reader, and the one that is not a projection. It has no store and
  // saves no checkpoint, which is exactly why it must never be named in a
  // deletion register: a registered reader with no checkpoint counts as 0 and
  // holds every destruction forever. This example wires no deletion, so the
  // rule is only written down here — the lag watch below is what would show it.
  const diagnosticsFile = new JsonlDiagnosticSink({
    path: DIAGNOSTICS_FILE,
    onError: (error) => console.error(`  diagnostics could not write: ${String(error)}`),
  })
  const diagnostics = createDiagnosticsReader({ driver: store, hub, sink: diagnosticsFile })
  // Nothing calls `readerLag` on its own, so a stalled reader holds deletions
  // with nobody told. This is the thing that tells someone. Only the two
  // projections are asked about, because they are the two a gate would wait for.
  const lag = watchReaderLag({
    driver: store,
    sink: diagnosticsFile,
    readers: ['audit', 'metrics'],
    streams: [{ scope: 'conversation', ...SCOPE }],
    threshold: 50,
  })

  try {
    const conversation = await openConversation(store, SCOPE, {
      principal: PRINCIPAL,
      secretHashKey: secretHashKey(),
    })
    // This process just took the conversation's writer, so no turn of its own
    // is running yet. A run still open was left by a chat that died part-way.
    // Ending it closes any request it left out, so `/cost` counts what that
    // request may have cost, and gives each unfinished tool call a result.
    const recovered = await recoverRuns({
      driver: store,
      conversation,
      context: { traceId: traceId(`trace_${ulid()}`), initiator: 'system', principal: PRINCIPAL },
    })
    if (recovered.length > 0) {
      console.log(`  ended ${recovered.length} run(s) a previous session left unfinished`)
    }
    const adapter = anthropicAdapter({ apiKey: apiKey() })
    await meter.followConversation(SCOPE)
    await trail.followConversation(SCOPE)
    await diagnostics.followConversation(SCOPE)

    console.log(`\n  ${DATABASE} · ${SCOPE.conversationId} · ${DEFAULT_MODEL}`)
    console.log(`  ${currentPath(conversation.tree).length} messages already here. /help for more.`)

    let lastRun: RunId | undefined

    for (;;) {
      // A REPL is sequential by definition, so this is the one place the
      // await-in-loop rule is wrong.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const line = (await io.question('\nyou> ').catch(() => '/quit')).trim()

      if (line === '') continue
      if (line === '/quit') break
      if (line === '/help') {
        console.log(HELP)
        continue
      }
      if (line === '/tree') {
        showTree(conversation)
        continue
      }
      if (line === '/log') {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await showLog(store, lastRun)
        continue
      }
      if (line === '/verify') {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await verify(store, conversation, lastRun)
        continue
      }
      if (line === '/cost') {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await showCost(meterRows)
        continue
      }
      if (line === '/audit') {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await showTrail(trailRows)
        continue
      }
      if (line === '/diag') {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await showDiagnostics(diagnosticsFile, lag)
        continue
      }
      if (line === '/stalled') {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await showStalled(store)
        continue
      }

      // oxlint-disable-next-line eslint/no-await-in-loop
      lastRun = await turn(store, conversation, adapter, diagnosticsFile, line)
      // oxlint-disable-next-line eslint/no-await-in-loop
      await showTurnCost(meterRows, lastRun)
    }
  } finally {
    io.close()
    // The hub's reads have to settle before the driver under them closes.
    lag.stop()
    await meter.stop()
    await trail.stop()
    await diagnostics.stop()
    await hub.close()
    // After the reader, so records still buffered reach the file.
    await diagnosticsFile.close()
    await store.close()
  }
}

/**
 * What the projection says the last turn cost.
 *
 * Deliberately read back out of the store rather than off `runTurn`'s return
 * value. If the two ever disagree, the projection is wrong and this is where it
 * shows — the same reason `/verify` rebuilds a payload instead of trusting one.
 */
async function showTurnCost(rows: SqliteMetricsStore, runId: RunId | undefined): Promise<void> {
  if (runId === undefined) return
  // Named with the conversation and not only the run. The rows are a table on
  // disk rather than a Map, and the conversation is the column the index is on,
  // so a run on its own would read every row this meter has ever written.
  const scope = { conversationId: SCOPE.conversationId, runId }
  // The run is over, so its stream has stopped moving and the fold is only a
  // poll behind. A projection is a reader, not a step in the turn — waiting for
  // it is this example wanting to print something, never the run needing it.
  await until(async () => (await rows.totals(scope)).runs > 0)

  const totals = await rows.totals(scope)
  if (totals.modelCalls === 0) return
  const call = (await rows.records(scope)).find((row) => row.kind === 'model-call')
  const ttft = call?.kind === 'model-call' ? call.ttftMs : undefined
  console.log(
    `  metered: ${totals.inputTokens} in · ${totals.outputTokens} out` +
      (ttft === undefined ? '' : ` · ${ttft}ms to first token`) +
      ` · ${money(totals.cost)}`,
  )
}

/** Polls until `ready`, giving up after a second rather than holding the prompt. */
async function until(ready: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 1000
  // oxlint-disable-next-line eslint/no-await-in-loop -- one poll at a time is the point
  while (!(await ready()) && Date.now() < deadline) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one poll at a time is the point
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** Everything this conversation has spent, sub-agent runs included. */
async function showCost(rows: SqliteMetricsStore): Promise<void> {
  const totals = await rows.totals({ conversationId: SCOPE.conversationId })
  console.log(
    `\n  ${totals.runs} runs · ${totals.modelCalls} model calls · ${totals.toolCalls} tool calls`,
  )
  console.log(
    `  ${totals.inputTokens} in · ${totals.outputTokens} out · ` +
      `${totals.cacheReadTokens} cache read · ${totals.cacheWriteTokens} cache write`,
  )
  console.log(`  ${money(totals.cost)}`)
  if (totals.unpriced > 0) {
    // A total that quietly dropped what it could not price would be worse than
    // no total at all.
    console.log(`  ${totals.unpriced} calls could not be priced, so this is not the whole bill`)
  }
}

/**
 * Everything the audit projection kept for this conversation.
 *
 * Reads the store, not the log. That is the whole point of a trail: it is a
 * separate copy, written under a filter version that says what was in scope
 * when it was written, and it is meant to still be here after the conversation
 * it describes is gone.
 */
/**
 * Runs a turn, and reports a write that could not happen.
 *
 * Three of the framework's faults arrive as a thrown error rather than through
 * a callback: a write rejected because this writer's epoch was superseded, a
 * write to a conversation that was destroyed, and a flush that failed and left
 * the writer refusing everything after it. None of them can become a log event
 * — the first two are storage facts the envelope deliberately excludes, and the
 * third is a writer that cannot write — so the only place they can be reported
 * is wherever the host catches them. Here, that is this function.
 *
 * The error is rethrown. Diagnostics is a place to say what happened, never a
 * place to make a failure look like it did not.
 */
async function reportingWriteFaults<T>(
  diagnostics: JsonlDiagnosticSink,
  trace: CommandContext['traceId'],
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    diagnostics.emit({
      kind: 'fault',
      at: Date.now(),
      severity: 'error',
      traceId: trace,
      detail: classifyWriteFault(error),
      error,
    })
    throw error
  }
}

/** How much of the diagnostics file `/diag` prints. */
const DIAGNOSTICS_LINES = 15

/**
 * The third reader's output, read back off disk.
 *
 * Read from the file rather than from a buffer in memory, for the same reason
 * `/cost` reads the store rather than `runTurn`'s return value: if what was
 * written and what was meant ever disagree, this is where it shows.
 */
async function showDiagnostics(
  sink: JsonlDiagnosticSink,
  lag: { sweep: () => Promise<void> },
): Promise<void> {
  // Records sit in memory until a batch fills or the timer fires, so a flush is
  // what makes the last few visible. A destination that had to be flushed to be
  // correct would be the wrong shape; this is only so the command shows them.
  await sink.flush()
  // On demand rather than on its interval, so the numbers are from just now.
  await lag.sweep()
  await sink.flush()

  const records = await readJsonlTail(DIAGNOSTICS_FILE, DIAGNOSTICS_LINES)
  console.log(`\n  ${DIAGNOSTICS_FILE} · no checkpoint, no store, never in a deletion register`)
  if (sink.dropped > 0) console.log(`  ${sink.dropped} records dropped — the buffer filled`)
  if (records.length === 0) {
    console.log('  say something first — a turn is what produces records')
    return
  }
  console.log(`  the last ${records.length}, oldest first:`)
  for (const record of records) console.log(`  ${describeDiagnostic(record)}`)
}

function describeDiagnostic(record: DiagnosticRecord): string {
  const mark = record.severity === 'error' ? '!!' : record.severity === 'warn' ? ' !' : '  '
  switch (record.kind) {
    case 'trace': {
      const where = record.runId === undefined ? 'conversation' : String(record.runId)
      const content =
        record.content.length === 0
          ? ''
          : `  ${record.content.map((part) => `${part.mediaType} ${part.bytes}b`).join(', ')}`
      const failure = record.failure === undefined ? '' : `  ${record.failure.code}`
      return `${mark} ${where} ${String(record.seq).padStart(2)}  ${record.type.padEnd(24)}${failure}${content}`
    }
    case 'delta':
      return `${mark} delta ${record.deltaIndex} · ${record.length} chars`
    case 'fault':
      return `${mark} fault ${record.detail.kind} · ${JSON.stringify(record.detail)}`
    default:
      // A measurement, and anything a newer build of the package adds. The file
      // is read by a person, so an unknown kind should still show up.
      return `${mark} ${JSON.stringify(record)}`
  }
}

/**
 * The question metrics refused to answer.
 *
 * A run stream ending on `model.request.started` left a span that never closed,
 * and nothing in the log tells a process that died from a run waiting on a
 * client-side tool. Metrics emits nothing rather than inventing spend, and the
 * case surfaces here — as a question asked when someone asks it, holding
 * nothing in between.
 */
async function showStalled(store: StorageDriver): Promise<void> {
  const stalled = await findStalledRuns({ driver: store, scope: SCOPE })
  if (stalled.length === 0) {
    console.log('\n  no run is waiting on a model call that never came back')
    return
  }
  console.log(`\n  ${stalled.length} stalled:`)
  for (const run of stalled) {
    const age = Math.round((Date.now() - run.lastTs) / 1000)
    console.log(
      `  ${run.stream.scope === 'run' ? run.stream.runId : ''}  ${run.lastType}  ${age}s ago`,
    )
  }
}

async function showTrail(rows: SqliteAuditStore): Promise<void> {
  // Counted before it is read. This table is the one meant to outlive the
  // conversation, so it only grows — printing all of it would be fine today and
  // a screenful per turn after a few hundred of them.
  const total = await rows.count({ conversationId: SCOPE.conversationId })
  const records = await rows.records({ conversationId: SCOPE.conversationId, limit: TRAIL_LINES })

  // Off the records, not off this build. A record says which filter version let
  // it through, and a trail written before the scope widened will say something
  // this build does not — which is the entire reason the version is on there.
  const written = [...new Set(records.map((record) => record.auditFilterVersion))]
    .toSorted((a, b) => a - b)
    .map((version) => `v${version}`)
    .join(', ')

  console.log(`\n  ${total} records · this build filters at v${AUDIT_FILTER_VERSION}`)
  if (total === 0) {
    console.log('  ask it the time somewhere — tool calls are what the default filter keeps')
    return
  }
  if (total > TRAIL_LINES) {
    console.log(`  the first ${TRAIL_LINES} of them, oldest first:`)
  }

  for (const record of records) {
    const where = record.runId === undefined ? 'conversation' : String(record.runId)
    console.log(
      `  ${where} ${String(record.seq).padStart(2)}  ${record.type.padEnd(21)}` +
        `  ${record.initiator}/${record.principal}  ${describe(record.details)}`,
    )
  }
  console.log(`\n  written under filter ${written}`)
  console.log('  no arguments and no results above — only proof that they were what they were')
}

/** One line about what an audit record's payload reader pulled out, if there was one. */
function describe(details: AuditDetails | undefined): string {
  if (details === undefined) return 'no payload reader for this type yet'
  switch (details.kind) {
    case 'tool.call.requested':
      return `${details.name}  args ${proof(details.arguments)}`
    case 'tool.call.authorized':
      return `decided by ${details.decidedBy}`
    case 'tool.call.denied':
      return `denied: ${details.code}`
    case 'tool.call.started':
      return (
        `${details.name}  ${details.effectful ? 'effectful' : 'read-only'}` +
        `  key ${details.idempotencyKey}`
      )
    case 'tool.call.completed':
      return (
        `${details.name}  ${details.durationMs}ms  ${details.isError ? 'said no' : 'ok'}` +
        `  by ${details.fulfilledBy}  result ${proof(details.result)}`
      )
    case 'tool.call.failed':
      return `${details.name}  ${details.durationMs}ms  failed: ${details.code}`
    case 'tool.call.expired':
      return `${details.name}  waited ${details.waitedMs}ms of ${details.timeoutMs}ms`
    case 'conversation.deletion.marked':
      return `deletion asked for: ${details.reason}`
  }
  // Every kind this build knows is above. A newer producer can write one it does
  // not, and the record is still worth showing — the envelope is most of what
  // audit is for, and the details are the part that needed a reader.
  return 'a kind this build has no line for'
}

/** What a record keeps in place of content: enough to prove what it was, none of it. */
function proof(ref: AuditContentRef): string {
  return `${ref.bytes}b ${ref.mediaType} ${ref.hash.slice(0, 16)}… [${ref.tags.join(' ')}]`
}

function money(cost: Awaited<ReturnType<SqliteMetricsStore['totals']>>['cost']): string {
  if (cost === undefined) return 'nothing priced'
  return `${cost.amount.toFixed(6)} ${cost.currency} · sheet ${cost.priceSheetVersions.join(', ')}`
}

/**
 * One message in, one answer out.
 *
 * Two writes, on two streams. The user's message goes on the conversation
 * stream through the writer we already hold; `runTurn` borrows that same writer
 * rather than opening its own, because opening a second handle would fence this
 * one.
 */
async function turn(
  store: StorageDriver,
  conversation: ConversationWriter,
  adapter: ModelAdapter,
  diagnostics: JsonlDiagnosticSink,
  text: string,
): Promise<RunId | undefined> {
  const context: CommandContext = {
    traceId: traceId(`trace_${ulid()}`),
    initiator: 'user',
    principal: PRINCIPAL,
  }

  const asked = await conversation.appendMessage({
    ...context,
    expectedHeadNodeId: conversation.head,
    role: 'user',
    parts: [inlineText(text)],
  })
  if (!asked.ok) {
    console.error(`  the message did not land: ${asked.reason}`)
    return undefined
  }

  const startedAt = Date.now()
  stdout.write('\nclaude> ')

  const result = await reportingWriteFaults(diagnostics, context.traceId, () =>
    runTurn({
      driver: store,
      conversation,
      // `causedBy` is the question. Everything the run writes threads back to it.
      context: { ...context, initiator: 'system', causedBy: asked.eventId },
      renderer: anthropicRenderer,
      adapter,
      model: DEFAULT_MODEL,
      modelSettings: { maxOutputTokens: 1024, effort: 'low' },
      assembly: ASSEMBLY,
      tools: TOOLS,
      // Deltas are transient. They never reach the log, so this callback is the
      // only place they exist — which is why diagnostics has to be here rather
      // than reading the log like the other two readers.
      //
      // `runTurn` takes one sink, so the tee is how two things watch. It also
      // catches a sink that throws: the run writer swallows one on purpose, and
      // before the tee that meant nobody ever heard about it.
      sink: tee(
        [
          (event) => {
            if (event.type === MODEL_OUTPUT_DELTA) stdout.write(event.payload.text)
          },
          deltaSink({ sink: diagnostics }),
        ],
        { diagnostics },
      ),
    }),
  )

  stdout.write('\n')

  if (result.status === 'suspended') {
    console.log(`\n  suspended, waiting on ${result.toolCallId}`)
    return result.runId
  }
  if (result.status === 'failed') {
    console.error(`\n  ${result.code}: ${result.message}`)
    return result.runId
  }

  const { normalized } = result.response.usage
  const elapsed = Date.now() - startedAt
  console.log(
    `\n  ${normalized.inputTokens} in · ${normalized.outputTokens} out · ` +
      `${result.response.deltaCount} deltas · ${elapsed}ms · ${result.runId}`,
  )
  return result.runId
}

/** What the last turn actually wrote, in order. */
async function showLog(store: StorageDriver, runId: RunId | undefined): Promise<void> {
  if (runId === undefined) {
    console.log('  no turn yet')
    return
  }

  const events = await readStream(store, { scope: 'run', ...SCOPE, runId })
  console.log('')
  for (const event of events) {
    console.log(`  ${String(event.seq).padStart(2)}  ${event.type}`)
  }

  const assembled = events.find((event) => event.type === 'context.assembled')
  if (assembled === undefined) return
  console.log('\n  context.assembled:')
  console.log(
    JSON.stringify(assembled.payload, undefined, 2)
      .split('\n')
      .map((line) => `    ${line}`)
      .join('\n'),
  )
}

/**
 * The recorded value of one restated field.
 *
 * A record either states the value in full or points back at the step that
 * did. Following the pointer is the one join the taxonomy allows during
 * reconstruction — one hop, and no further — and the hash on the pointer has
 * to match the hash on the statement it names, or the honest answer is
 * `unavailable` rather than a guess. `undefined` means the record carries no
 * such field, which is different from a hop this stream cannot follow.
 */
async function resolveRestated<T>(
  store: StorageDriver,
  events: readonly DurableEvent[],
  field: Restated<T> | undefined,
  read: (recipe: ContextAssembledPayload) => Restated<T> | undefined,
): Promise<T | undefined | 'unavailable'> {
  if (field === undefined) return undefined
  // A full statement, whether it carries the value or names a blob holding it.
  // `readStatement` fetches in the second case; a blob that is gone reads the
  // same as a hop this stream cannot follow, because it is the same answer.
  if (isStated(field)) return (await readStatement(store, SCOPE, field)) ?? 'unavailable'

  const carrier = events.find((event) => event.seq === field.seq)
  const stated =
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    carrier === undefined ? undefined : read(carrier.payload as ContextAssembledPayload)
  if (stated === undefined || !isStated(stated) || stated.hash !== field.hash) {
    return 'unavailable'
  }
  return (await readStatement(store, SCOPE, stated)) ?? 'unavailable'
}

/**
 * Rebuild every step of the last turn from the record, and check the hashes.
 *
 * This is the claim the design rests on: the log did not store the bytes, but
 * it stored enough to produce them again. `replay` runs no estimator — it
 * applies the deviations that were recorded — and the renderer is the same one
 * the live turn used. A match means the recorded hash covers the exact payload
 * the model saw.
 *
 * Every step, not just the first. A turn with a tool call has two, and the
 * second is the interesting one: it carries the call and its result, and its
 * `context.assembled` points back at the first for the prompt text rather than
 * restating it.
 *
 * A mismatch is worth more than an error would be. It says the record and the
 * code have drifted apart, which is the thing that would otherwise go unnoticed.
 */
async function verify(
  store: StorageDriver,
  conversation: ConversationWriter,
  runId: RunId | undefined,
): Promise<void> {
  if (runId === undefined) {
    console.log('  no turn yet')
    return
  }

  const events = await readStream(store, { scope: 'run', ...SCOPE, runId })
  const steps = events.filter((event) => event.type === 'context.assembled')
  if (steps.length === 0) {
    console.log('  that run assembled nothing')
    return
  }

  console.log('')
  for (const [stepIndex, assembled] of steps.entries()) {
    // Older records have an older shape, and pretending to rebuild them would
    // report a mismatch that is really a schema difference.
    const rebuilds = RUN_EVENT_VERSIONS[CONTEXT_ASSEMBLED]
    if (assembled.v !== rebuilds) {
      console.log(
        `  step ${stepIndex}  recorded as context.assembled v${assembled.v}; this build rebuilds v${rebuilds}`,
      )
      continue
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled.payload as ContextAssembledPayload
    // Sequential: each step may fetch a blob, and the printing is in order.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const line = await rebuild(store, events, conversation, recipe, stepIndex)
    console.log(`  step ${stepIndex}  ${line}`)
  }
}

/** One step, rebuilt and compared. Returns the line to print about it. */
async function rebuild(
  store: StorageDriver,
  events: readonly DurableEvent[],
  conversation: ConversationWriter,
  recipe: ContextAssembledPayload,
  stepIndex: number,
): Promise<string> {
  const prompt = await resolveRestated(store, events, recipe.systemPrompt, (s) => s.systemPrompt)
  const tools = await resolveRestated(store, events, recipe.tools, (step) => step.tools)
  if (prompt === 'unavailable' || tools === 'unavailable') {
    return 'the record points back at a full statement this stream does not hold'
  }

  // Every input that changes the bytes comes off the record — the tools
  // included, so the rebuild no longer needs this host's registry, or any
  // registry. `budgetLimit` does not: `replay` runs no estimator, so it cannot
  // reach the payload.
  const blocks = DEFAULT_POLICY.replay(
    {
      path: pathTo(conversation.tree, recipe.headNodeId),
      model: recipe.model,
      providerId: recipe.providerId,
      modelSettings: recipe.modelSettings,
      assembledAt: recipe.assembledAt,
      stepIndex,
      // This example declares no slots, so there is nothing recorded to
      // re-resolve — a real host with slots would need its resolvers here.
      slots: [],
      substitutions: recipe.substitutions,
    },
    resolveConfig({
      budgetLimit: ASSEMBLY.budgetLimit,
      ...(prompt === undefined
        ? {}
        : { systemPrompt: { text: prompt, version: recipe.systemPromptVersion ?? '' } }),
      includeDate: recipe.includeDate,
      includeInterrupted: recipe.includeInterrupted,
      restatementSteps: recipe.restatementSteps,
      placementPolicy: recipe.placementPolicy,
    }),
    recipe.deviations,
  )

  const rebuilt = anthropicRenderer.render({
    model: recipe.model,
    blocks,
    modelSettings: recipe.modelSettings,
    tools: tools ?? [],
    // Off the record like the rest. Absent on a step that set none, and on
    // every record written before the field existed.
    ...(recipe.toolChoice === undefined ? {} : { toolChoice: recipe.toolChoice }),
  })
  const hash = renderedHash(rebuilt.body)
  const how = [shape('prompt', recipe.systemPrompt), shape('tools', recipe.tools)]
    .filter((part): part is string => part !== undefined)
    .join(' · ')
  return hash === recipe.renderedHash
    ? `match · ${rebuilt.body.byteLength} bytes${how === '' ? '' : ` · ${how}`}`
    : `MISMATCH\n           recorded ${recipe.renderedHash}\n           rebuilt  ${hash}`
}

/** `prompt in full`, `tools by pointer`, `slots in a blob` — how each field was recorded. */
function shape(name: string, field: Restated<unknown> | undefined): string | undefined {
  if (field === undefined) return undefined
  if (hasValue(field)) return `${name} in full`
  return isStated(field) ? `${name} in a blob` : `${name} by pointer`
}

/** The path the next turn will assemble from. Abandoned branches are not on it. */
function showTree(conversation: ConversationWriter): void {
  const path = currentPath(conversation.tree)
  console.log('')
  for (const node of path) {
    const said = node.parts
      .map((part) => (part.kind === 'inline' ? part.data : `<${part.kind}>`))
      .join('')
    const flat = said.replaceAll('\n', ' ')
    const shown = flat.length > 68 ? `${flat.slice(0, 67)}…` : flat
    console.log(`  ${node.role.padEnd(9)} ${shown}`)
  }
}

await main()
