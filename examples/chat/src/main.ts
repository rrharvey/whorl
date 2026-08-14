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
  currentPath,
  openConversation,
  pathTo,
  type CommandContext,
  type ConversationWriter,
  type SecretHashKey,
} from '@rharvey/whorl-conversation'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  ulid,
  type DurableEvent,
  type RunId,
} from '@rharvey/whorl-events'
import { StreamHub, type ConversationScope, type StorageDriver } from '@rharvey/whorl-log'
import {
  createMetricsProjection,
  MemoryMetricsStore,
  staticPriceSheet,
} from '@rharvey/whorl-metrics'
import {
  DEFAULT_POLICY,
  inlineText,
  isStated,
  MODEL_OUTPUT_DELTA,
  readStream,
  renderedHash,
  resolveConfig,
  runTurn,
  type AssemblyConfig,
  type ContextAssembledPayload,
  type ModelAdapter,
  type Restated,
} from '@rharvey/whorl-run'
import { toolRegistry, type ToolHandler } from '@rharvey/whorl-tools'
import { SqliteDriver } from '@rharvey/whorl-sqlite'

const DATABASE = process.env['WHORL_DB'] ?? 'data/chat.db'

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

const HELP = `
  /log     the run stream from the last turn, and its context.assembled
  /verify  rebuild that turn's payload from the record and check the hash
  /cost    what the metrics projection says this conversation has spent
  /tree    the path from the root to the head
  /help    this
  /quit    leave
`

async function main(): Promise<void> {
  const store = new SqliteDriver({ path: DATABASE })
  const io = createInterface({ input: stdin, output: stdout })
  const hub = new StreamHub(store)
  // The projection is a reader of the log like any other. It is not wired into
  // the turn — nothing below hands it anything, it follows the conversation and
  // finds every run's stream on its own.
  const meterRows = new MemoryMetricsStore()
  // The rows live in memory and the log lives in a file, so this claims to save
  // its own checkpoint and saves none. Every start then folds the conversation
  // from the beginning and `/cost` covers all of it. Keeping a durable
  // checkpoint against rows that vanish would do the opposite: the second start
  // would fold nothing, because the checkpoint says it has all been read.
  const meter = createMetricsProjection({
    driver: store,
    hub,
    store: { append: (batch) => meterRows.append(batch), savesCheckpoint: true },
    prices: PRICES,
  })

  try {
    const conversation = await openConversation(store, SCOPE, {
      principal: PRINCIPAL,
      secretHashKey: secretHashKey(),
    })
    const adapter = anthropicAdapter({ apiKey: apiKey() })
    await meter.followConversation(SCOPE)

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
        showCost(meterRows)
        continue
      }

      // oxlint-disable-next-line eslint/no-await-in-loop
      lastRun = await turn(store, conversation, adapter, line)
      // oxlint-disable-next-line eslint/no-await-in-loop
      await showTurnCost(meterRows, lastRun)
    }
  } finally {
    io.close()
    // The hub's reads have to settle before the driver under them closes.
    await meter.stop()
    await hub.close()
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
async function showTurnCost(rows: MemoryMetricsStore, runId: RunId | undefined): Promise<void> {
  if (runId === undefined) return
  // The run is over, so its stream has stopped moving and the fold is only a
  // poll behind. A projection is a reader, not a step in the turn — waiting for
  // it is this example wanting to print something, never the run needing it.
  await until(() => rows.totals({ runId }).runs > 0)

  const totals = rows.totals({ runId })
  if (totals.modelCalls === 0) return
  const call = rows.records().find((row) => row.kind === 'model-call' && row.runId === runId)
  const ttft = call?.kind === 'model-call' ? call.ttftMs : undefined
  console.log(
    `  metered: ${totals.inputTokens} in · ${totals.outputTokens} out` +
      (ttft === undefined ? '' : ` · ${ttft}ms to first token`) +
      ` · ${money(totals.cost)}`,
  )
}

/** Polls until `ready`, giving up after a second rather than holding the prompt. */
async function until(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000
  while (!ready() && Date.now() < deadline) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one poll at a time is the point
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** Everything this conversation has spent, sub-agent runs included. */
function showCost(rows: MemoryMetricsStore): void {
  const totals = rows.totals({ conversationId: SCOPE.conversationId })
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

function money(cost: ReturnType<MemoryMetricsStore['totals']>['cost']): string {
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

  const result = await runTurn({
    driver: store,
    conversation,
    // `causedBy` is the question. Everything the run writes threads back to it.
    context: { ...context, initiator: 'system', causedBy: asked.eventId },
    renderer: anthropicRenderer,
    adapter,
    model: DEFAULT_MODEL,
    sampling: { maxOutputTokens: 1024, effort: 'low' },
    assembly: ASSEMBLY,
    tools: TOOLS,
    // Deltas are transient. They never reach the log, which is why printing
    // them here is the only place they exist.
    sink: (event) => {
      if (event.type === MODEL_OUTPUT_DELTA) stdout.write(event.payload.text)
    },
  })

  stdout.write('\n')

  if (result.ok === 'suspended') {
    console.log(`\n  suspended, waiting on ${result.toolCallId}`)
    return result.runId
  }
  if (!result.ok) {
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
function resolveRestated<T>(
  events: readonly DurableEvent[],
  field: Restated<T> | undefined,
  read: (recipe: ContextAssembledPayload) => Restated<T> | undefined,
): T | undefined | 'unavailable' {
  if (field === undefined) return undefined
  if (isStated(field)) return field.value

  const carrier = events.find((event) => event.seq === field.seq)
  const stated =
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    carrier === undefined ? undefined : read(carrier.payload as ContextAssembledPayload)
  if (stated === undefined || !isStated(stated) || stated.hash !== field.hash) {
    return 'unavailable'
  }
  return stated.value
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
    if (assembled.v !== 3) {
      console.log(
        `  step ${stepIndex}  recorded as context.assembled v${assembled.v}; this build rebuilds v3`,
      )
      continue
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled.payload as ContextAssembledPayload
    const line = rebuild(events, conversation, recipe, stepIndex)
    console.log(`  step ${stepIndex}  ${line}`)
  }
}

/** One step, rebuilt and compared. Returns the line to print about it. */
function rebuild(
  events: readonly DurableEvent[],
  conversation: ConversationWriter,
  recipe: ContextAssembledPayload,
  stepIndex: number,
): string {
  const prompt = resolveRestated(events, recipe.systemPrompt, (step) => step.systemPrompt)
  const tools = resolveRestated(events, recipe.tools, (step) => step.tools)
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
      sampling: recipe.sampling,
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
    sampling: recipe.sampling,
    tools: tools ?? [],
  })
  const hash = renderedHash(rebuilt.body)
  const how = [shape('prompt', recipe.systemPrompt), shape('tools', recipe.tools)]
    .filter((part): part is string => part !== undefined)
    .join(' · ')
  return hash === recipe.renderedHash
    ? `match · ${rebuilt.body.byteLength} bytes${how === '' ? '' : ` · ${how}`}`
    : `MISMATCH\n           recorded ${recipe.renderedHash}\n           rebuilt  ${hash}`
}

/** `prompt in full`, `tools by pointer` — how each restated field was recorded. */
function shape(name: string, field: Restated<unknown> | undefined): string | undefined {
  if (field === undefined) return undefined
  return isStated(field) ? `${name} in full` : `${name} by pointer`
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
