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
} from '@rharvey/whorl-conversation'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  ulid,
  type RunId,
} from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'
import {
  DEFAULT_POLICY,
  inlineText,
  MODEL_OUTPUT_DELTA,
  readStream,
  renderedHash,
  resolveConfig,
  runTurn,
  type AssemblyConfig,
  type ContextAssembledPayload,
  type ModelAdapter,
} from '@rharvey/whorl-run'
import { SqliteDriver } from '@rharvey/whorl-sqlite'

const DATABASE = process.env['WHORL_DB'] ?? 'data/chat.db'

const SCOPE: ConversationScope = {
  tenantId: tenantId('local'),
  conversationId: conversationId(process.env['WHORL_CONVERSATION'] ?? 'conv_chat'),
}

/** A host-issued pseudonym. A real one would come from your auth layer. */
const PRINCIPAL = principalId('usr_local')

const SYSTEM_PROMPT = {
  text: 'You are a concise assistant. Two or three sentences unless asked for more.',
  version: 'chat@1',
}

/**
 * One constant, used by both the turn and `/verify`.
 *
 * It has to be. Assembly config is not in the record, so a rebuild trusts the
 * host to hand back the same values it used at send time. Holding it in one
 * place is how this example keeps that promise; a host that templates its
 * system prompt per turn has to work harder.
 */
const ASSEMBLY: AssemblyConfig = {
  budgetLimit: 200_000,
  systemPrompt: SYSTEM_PROMPT,
}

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

const HELP = `
  /log     the run stream from the last turn, and its context.assembled
  /verify  rebuild that turn's payload from the record and check the hash
  /tree    the path from the root to the head
  /help    this
  /quit    leave
`

async function main(): Promise<void> {
  const store = new SqliteDriver({ path: DATABASE })
  const io = createInterface({ input: stdin, output: stdout })

  try {
    const conversation = await openConversation(store, SCOPE, { principal: PRINCIPAL })
    const adapter = anthropicAdapter({ apiKey: apiKey() })

    console.log(`\n  ${DATABASE} · ${SCOPE.conversationId} · ${DEFAULT_MODEL}`)
    console.log(`  ${currentPath(conversation.tree).length} messages already here. /help for more.`)

    let lastRun: RunId | undefined

    for (;;) {
      // A REPL is sequential by definition, so this is the one place the
      // await-in-loop rule is wrong.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const line = (await io.question('\nyou> ')).trim()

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

      // oxlint-disable-next-line eslint/no-await-in-loop
      lastRun = await turn(store, conversation, adapter, line)
    }
  } finally {
    io.close()
    await store.close()
  }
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
    // Deltas are transient. They never reach the log, which is why printing
    // them here is the only place they exist.
    sink: (event) => {
      if (event.type === MODEL_OUTPUT_DELTA) stdout.write(event.payload.text)
    },
  })

  stdout.write('\n')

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
 * Rebuild the last turn's payload from the record, and check the hash.
 *
 * This is the claim the design rests on: the log did not store the bytes, but
 * it stored enough to produce them again. `replay` runs no estimator — it
 * applies the deviations that were recorded — and the renderer is the same one
 * the live turn used. A match means the recorded hash covers the exact payload
 * the model saw.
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
  const assembled = events.find((event) => event.type === 'context.assembled')
  if (assembled === undefined) {
    console.log('  that run assembled nothing')
    return
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const recipe = assembled.payload as ContextAssembledPayload

  // Everything here comes off the record, except the config. That asymmetry is
  // real and worth seeing: the prompt text is not in the log, so the rebuild
  // trusts `ASSEMBLY` to still hold what the turn was sent with.
  const blocks = DEFAULT_POLICY.replay(
    {
      path: pathTo(conversation.tree, recipe.headNodeId),
      model: recipe.model,
      providerId: recipe.providerId,
      sampling: recipe.sampling,
      assembledAt: recipe.assembledAt,
    },
    resolveConfig(ASSEMBLY),
    recipe.deviations,
  )

  const rebuilt = anthropicRenderer.render({
    model: recipe.model,
    blocks,
    sampling: recipe.sampling,
  })
  const hash = renderedHash(rebuilt.body)

  console.log('')
  console.log(`  recorded  ${recipe.renderedHash}`)
  console.log(`  rebuilt   ${hash}  (${rebuilt.body.byteLength} bytes)`)
  console.log(
    hash === recipe.renderedHash
      ? '\n  match — this is the exact payload the model was sent'
      : '\n  MISMATCH — the record and the renderer have drifted apart',
  )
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
