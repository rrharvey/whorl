/**
 * A guardrail: the host's check on a step's final text, before the client sees
 * it or the conversation stores it.
 */

import {
  currentPath,
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '../conversation/index.js'
import { foldStream } from '../conversation/fold.js'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type ContentPart,
  type DurableEvent,
  type RunId,
  type WhorlEvent,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { toolRegistry, type ToolDeclaration } from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import {
  CONTEXT_ASSEMBLED,
  GUARDRAIL_EVALUATED,
  MODEL_OUTPUT_DELTA,
  TOOL_CALL_COMPLETED,
  type ContextAssembledPayload,
  MODEL_RESPONSE_FAILED,
  type GuardrailEvaluatedPayload,
  type ModelResponseFailedPayload,
} from './events.js'
import { fakeModel, type FakeScript } from './fake-model.js'
import {
  GUARDRAIL_FAILED,
  resolveGuardrails,
  type Guardrail,
  type GuardrailInput,
  type GuardrailVerdict,
} from './guardrail.js'
import { guardrailNoteText } from './guardrail-note.js'
import { runTurn, type TurnRequest, type TurnResult } from './loop.js'
import { resumeTurn } from './resume-turn.js'
import { readStream } from './read.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_guardrail'),
}
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}
const NOW = 1_770_000_000_000

const renderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: 'fake/json@1',
      body: new TextEncoder().encode(JSON.stringify({ blocks: input.blocks.length })),
      modelSettings: input.modelSettings,
    }
  },
}

const FORECAST: ToolDeclaration = {
  name: 'forecast',
  description: 'the weather for a city',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
}

const FORECAST_CALL = {
  toolCallId: toolCallId('call_forecast'),
  name: 'forecast',
  arguments: inlineText('{"city":"Oslo"}', ['tool-io'], 'application/json'),
}

const opened: StorageDriver[] = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function asked(): Promise<{ store: StorageDriver; conversation: ConversationWriter }> {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => NOW,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('will it rain in Oslo?')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { store, conversation }
}

interface Taken {
  readonly result: TurnResult
  readonly streamed: string[]
  readonly store: StorageDriver
  readonly conversation: ConversationWriter
}

async function take(
  script: FakeScript | readonly FakeScript[],
  check: Guardrail | readonly Guardrail[],
  over: Partial<TurnRequest> = {},
): Promise<Taken> {
  const { store, conversation } = await asked()
  const streamed: string[] = []
  const result = await runTurn({
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system' },
    renderer,
    adapter: fakeModel(script),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    ...('check' in check ? { guardrail: check } : { guardrails: check }),
    now: () => NOW,
    sink: (event: WhorlEvent) => {
      if (event.type === MODEL_OUTPUT_DELTA) streamed.push(event.type)
    },
    ...over,
  })
  return { result, streamed, store, conversation }
}

async function runEvents(store: StorageDriver, run: RunId): Promise<readonly DurableEvent[]> {
  return readStream(store, { scope: 'run', ...SCOPE, runId: run })
}

async function evaluations(store: StorageDriver, run: RunId): Promise<GuardrailEvaluatedPayload[]> {
  return (
    (await runEvents(store, run))
      .filter((event) => event.type === GUARDRAIL_EVALUATED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the event's own payload
      .map((event) => event.payload as GuardrailEvaluatedPayload)
  )
}

const said = (parts: readonly ContentPart[]): string =>
  parts.map((part) => (part.kind === 'inline' ? part.data : '')).join('')

/** The assistant messages on the path, as text, with who wrote each. */
async function answers(
  store: StorageDriver,
): Promise<{ text: string; initiator: string | undefined }[]> {
  const events = await readStream(store, { scope: 'conversation', ...SCOPE })
  const initiators = new Map(
    events.map((event) => [
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a node id on a message event
      (event.payload as { nodeId?: string }).nodeId,
      event.initiator,
    ]),
  )
  const tree = await foldStream(store, { scope: 'conversation', ...SCOPE })
  return currentPath(tree)
    .filter((node) => node.role === 'assistant')
    .map((node) => ({ text: said(node.parts), initiator: initiators.get(node.nodeId) }))
}

const SAY = (text: string): FakeScript => ({ deltas: [{ kind: 'output', text }] })

function guardrail(check: Guardrail['check'], covers?: Guardrail['covers']): Guardrail {
  return { id: 'no-links', version: '1', check, ...(covers === undefined ? {} : { covers }) }
}

describe('a guardrail', () => {
  it('records an allow, stores the text as written, and holds back its deltas', async () => {
    const { result, streamed, store } = await take(
      SAY('Rain by noon.'),
      guardrail(() => ({ verdict: 'allow' })),
    )
    expect(result.status).toBe('completed')
    expect(streamed).toStrictEqual([])
    const question = currentPath(await foldStream(store, { scope: 'conversation', ...SCOPE }))[0]
    expect(await evaluations(store, result.runId)).toStrictEqual([
      {
        guardrailId: 'no-links',
        guardrailVersion: '1',
        stepIndex: 0,
        headNodeId: question?.nodeId,
        verdict: 'allow',
        durationMs: 0,
      },
    ])
    expect(await answers(store)).toStrictEqual([{ text: 'Rain by noon.', initiator: 'model' }])
  })

  it('hands the check the step id the event carries, for a host to key its own records by', async () => {
    const seen: GuardrailInput[] = []
    const { result, store } = await take(
      SAY('Rain by noon.'),
      guardrail((input) => {
        seen.push(input)
        return { verdict: 'allow' }
      }),
    )
    const event = (await runEvents(store, result.runId)).find(
      (candidate) => candidate.type === GUARDRAIL_EVALUATED,
    )
    expect(seen[0]?.stepId).toBeDefined()
    expect(event?.stepId).toBe(seen[0]?.stepId)
    expect(event?.runId).toBe(seen[0]?.runId)
  })

  it('records how long the check took', async () => {
    let clock = NOW
    const { result, store } = await take(
      SAY('Rain by noon.'),
      guardrail(() => {
        clock += 250
        return { verdict: 'allow' }
      }),
      { now: () => clock },
    )
    expect(await evaluations(store, result.runId)).toMatchObject([{ durationMs: 250 }])
  })

  it('replaces the text, keeps what the model wrote off the conversation, and says who wrote it', async () => {
    const { result, store } = await take(
      SAY('See example.com for rain.'),
      guardrail(() => ({ verdict: 'replace', text: 'Rain by noon.', reasons: ['link'] })),
    )
    if (result.status !== 'completed') throw new Error('the turn did not finish')
    expect(said(result.response.parts)).toBe('Rain by noon.')
    expect(await answers(store)).toStrictEqual([{ text: 'Rain by noon.', initiator: 'system' }])

    const [evaluated] = await evaluations(store, result.runId)
    expect(evaluated).toMatchObject({ verdict: 'replace', reasons: ['link'] })
    expect(evaluated?.withheld).toMatchObject({
      kind: 'inline',
      data: 'See example.com for rain.',
      tags: ['internal'],
    })
  })

  it('records an edit as an edit', async () => {
    const { result, store } = await take(
      SAY('Rain by noon. Call 555-0100.'),
      guardrail(({ text }) => ({
        verdict: 'edit',
        text: text.replace(' Call 555-0100.', ''),
        reasons: ['phone'],
      })),
    )
    expect(await evaluations(store, result.runId)).toMatchObject([{ verdict: 'edit' }])
    expect(await answers(store)).toStrictEqual([{ text: 'Rain by noon.', initiator: 'system' }])
  })

  it('reads the tool results on the path, and leaves a step it does not cover alone', async () => {
    const seen: GuardrailInput[] = []
    const { result, streamed, store } = await take(
      [{ ...SAY('Checking.'), toolCalls: [FORECAST_CALL] }, SAY('Rain by noon.')],
      guardrail(
        (input) => {
          seen.push(input)
          return { verdict: 'allow' }
        },
        // The step after a call, which writes the answer.
        (step) => step.toolCalls.length > 0,
      ),
      {
        tools: toolRegistry([
          { declaration: FORECAST, run: () => Promise.resolve({ content: 'rain at 11' }) },
        ]),
      },
    )
    expect(result.status).toBe('completed')
    // Step 0 was not covered, so its text streamed. Step 1's did not.
    expect(streamed).toHaveLength(1)
    expect(seen.map((input) => input.stepIndex)).toStrictEqual([1])
    const toolNode = seen[0]?.path.find((node) => node.role === 'tool')
    expect(toolNode === undefined ? undefined : said(toolNode.parts)).toBe('rain at 11')
    expect(await evaluations(store, result.runId)).toHaveLength(1)
  })

  it('hands the check the calls beside the text, and an empty text sends no text', async () => {
    const seen: GuardrailInput[] = []
    const { result, store } = await take(
      [{ ...SAY('Visit example.com.'), toolCalls: [FORECAST_CALL] }, SAY('Rain by noon.')],
      guardrail((input) => {
        seen.push(input)
        return input.toolCalls.length > 0
          ? { verdict: 'replace', text: '', reasons: ['link'] }
          : { verdict: 'allow' }
      }),
      {
        tools: toolRegistry([
          { declaration: FORECAST, run: () => Promise.resolve({ content: 'rain at 11' }) },
        ]),
      },
    )
    expect(result.status).toBe('completed')
    expect(seen[0]?.toolCalls.map((call) => call.name)).toStrictEqual(['forecast'])
    expect(
      (await evaluations(store, result.runId)).map((event) => event.toolCallIds),
    ).toStrictEqual([[FORECAST_CALL.toolCallId], undefined])
    expect(await answers(store)).toStrictEqual([
      { text: '', initiator: 'system' },
      { text: 'Rain by noon.', initiator: 'model' },
    ])
  })

  it('fails the step when the check throws, and stores nothing the model wrote', async () => {
    const { result, store } = await take(
      SAY('Rain by noon.'),
      guardrail(() => {
        throw new Error('the rules did not load')
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: GUARDRAIL_FAILED })
    expect(await answers(store)).toStrictEqual([])
    const [evaluated] = await evaluations(store, result.runId)
    expect(evaluated).toMatchObject({ verdict: 'error', durationMs: 0 })
    expect(evaluated?.withheld).toMatchObject({ data: 'Rain by noon.', tags: ['internal'] })
  })

  it('keeps a broken stream on a covered step out of the conversation and away from clients', async () => {
    const { result, store } = await take(
      {
        deltas: [
          { kind: 'output', text: 'See ' },
          { kind: 'output', text: 'example.com' },
        ],
        failAfter: 1,
      },
      guardrail(() => ({ verdict: 'allow' })),
    )
    expect(result.status).toBe('failed')
    expect(await answers(store)).toStrictEqual([])
    const failed = (await runEvents(store, result.runId)).find(
      (event) => event.type === MODEL_RESPONSE_FAILED,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the event's own payload
    const payload = failed?.payload as ModelResponseFailedPayload | undefined
    expect(payload?.parts.map((part) => part.tags)).toStrictEqual([['internal']])
  })

  it('writes nothing for a step with no text', async () => {
    const { result, store } = await take(
      { deltas: [] },
      guardrail(() => {
        throw new Error('never asked')
      }),
    )
    expect(result.status).toBe('completed')
    expect(await evaluations(store, result.runId)).toStrictEqual([])
  })
})

/** A check that records the text it was handed, under its own id. */
function seeing(
  id: string,
  seen: string[],
  verdict: (text: string) => Awaited<ReturnType<Guardrail['check']>>,
  covers?: Guardrail['covers'],
): Guardrail {
  return {
    id,
    version: '1',
    check: ({ text }) => {
      seen.push(`${id}: ${text}`)
      return verdict(text)
    },
    ...(covers === undefined ? {} : { covers }),
  }
}
const ALLOW = () => ({ verdict: 'allow' }) as const

describe('a list of guardrails', () => {
  it('asks each check in order, and an allow passes the text on unchanged', async () => {
    const seen: string[] = []
    const { result, store } = await take(SAY('Rain by noon.'), [
      seeing('first', seen, ALLOW),
      seeing('second', seen, ALLOW),
    ])
    expect(result.status).toBe('completed')
    expect(seen).toStrictEqual(['first: Rain by noon.', 'second: Rain by noon.'])
    expect((await evaluations(store, result.runId)).map((e) => e.guardrailId)).toStrictEqual([
      'first',
      'second',
    ])
    expect(await answers(store)).toStrictEqual([{ text: 'Rain by noon.', initiator: 'model' }])
  })

  it('hands the next check the edited text, and stores the last edit as the host’s', async () => {
    const seen: string[] = []
    const { result, store } = await take(SAY('Rain by noon. Call 555-0100.'), [
      seeing('no-phones', seen, (text) => ({
        verdict: 'edit',
        text: text.replace(' Call 555-0100.', ''),
        reasons: ['phone'],
      })),
      seeing('polite', seen, ALLOW),
    ])
    expect(seen).toStrictEqual(['no-phones: Rain by noon. Call 555-0100.', 'polite: Rain by noon.'])
    const [edit, allow] = await evaluations(store, result.runId)
    // Each event's `withheld` is the text that check was handed, so the chain
    // reads back from the log one link at a time.
    expect(edit).toMatchObject({ guardrailId: 'no-phones', verdict: 'edit' })
    expect(edit?.withheld).toMatchObject({ data: 'Rain by noon. Call 555-0100.' })
    expect(allow).toMatchObject({ guardrailId: 'polite', verdict: 'allow' })
    expect(await answers(store)).toStrictEqual([{ text: 'Rain by noon.', initiator: 'system' }])
  })

  it('ends the chain at a replace, and the checks after it write nothing', async () => {
    const seen: string[] = []
    const { result, store } = await take(SAY('See example.com.'), [
      seeing('no-links', seen, () => ({ verdict: 'replace', text: 'Rain by noon.' })),
      seeing('never', seen, ALLOW),
    ])
    expect(seen).toStrictEqual(['no-links: See example.com.'])
    expect((await evaluations(store, result.runId)).map((e) => e.guardrailId)).toStrictEqual([
      'no-links',
    ])
    expect(await answers(store)).toStrictEqual([{ text: 'Rain by noon.', initiator: 'system' }])
  })

  it('ends the chain at a throw, and names the check in the failure', async () => {
    const seen: string[] = []
    const { result, store } = await take(SAY('Rain by noon.'), [
      seeing('rules', seen, () => {
        throw new Error('the rules did not load')
      }),
      seeing('never', seen, ALLOW),
    ])
    expect(result).toMatchObject({
      status: 'failed',
      code: GUARDRAIL_FAILED,
      message: 'the guardrail rules threw: the rules did not load',
    })
    expect((await evaluations(store, result.runId)).map((e) => e.verdict)).toStrictEqual(['error'])
  })

  it('stops asking once an edit leaves no text', async () => {
    const seen: string[] = []
    const { result, store } = await take(SAY('See example.com.'), [
      seeing('no-links', seen, () => ({ verdict: 'edit', text: '' })),
      seeing('never', seen, ALLOW),
    ])
    expect(seen).toStrictEqual(['no-links: See example.com.'])
    expect(await evaluations(store, result.runId)).toHaveLength(1)
  })

  it('holds back a step any check covers, and asks only the checks that cover it', async () => {
    const seen: string[] = []
    const { result, streamed, store } = await take(SAY('Rain by noon.'), [
      seeing('off', seen, ALLOW, () => false),
      seeing('on', seen, ALLOW, () => true),
    ])
    expect(streamed).toStrictEqual([])
    expect(seen).toStrictEqual(['on: Rain by noon.'])
    expect((await evaluations(store, result.runId)).map((e) => e.guardrailId)).toStrictEqual(['on'])
  })

  it('streams a step no check covers', async () => {
    const seen: string[] = []
    const { streamed } = await take(SAY('Rain by noon.'), [seeing('off', seen, ALLOW, () => false)])
    expect(streamed.length).toBeGreaterThan(0)
    expect(seen).toStrictEqual([])
  })

  it('refuses both a list and a single check, and two checks with one id', async () => {
    await expect(
      take(SAY('hi'), guardrail(ALLOW), { guardrails: [guardrail(ALLOW)] }),
    ).rejects.toThrow('set guardrails or guardrail, not both')
    await expect(take(SAY('hi'), [guardrail(ALLOW), guardrail(ALLOW)])).rejects.toThrow(
      'two guardrails are declared with the id no-links',
    )
  })
})

/** A renderer that keeps the blocks of every request, so a test can read what the model was sent. */
function recording(): { readonly renderer: Renderer; readonly requests: RenderInput[] } {
  const requests: RenderInput[] = []
  return {
    requests,
    renderer: {
      ...renderer,
      render(input) {
        requests.push(input)
        return renderer.render(input)
      },
    },
  }
}

/** The text of a request's last block, which is where a retry's notes go. */
function lastBlockText(input: RenderInput | undefined): string {
  return (input?.blocks.at(-1)?.parts ?? [])
    .map((part) => (part.kind === 'text' ? part.text : ''))
    .join('\n')
}

async function noteRecords(
  store: StorageDriver,
  run: RunId,
): Promise<(ContextAssembledPayload['guardrailNotes'] | undefined)[]> {
  return (
    (await runEvents(store, run))
      .filter((event) => event.type === CONTEXT_ASSEMBLED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the event's own payload
      .map((event) => (event.payload as ContextAssembledPayload).guardrailNotes)
  )
}

const TONE_NOTE = 'Answer in one short sentence, without a link.'

/** Asks for a retry while the text holds a link, with the fallback given. */
function retryOnLink(
  fallback: Extract<GuardrailVerdict, { verdict: 'retry' }>['fallback'],
  extra: Partial<Guardrail> = {},
): Guardrail {
  return {
    id: 'no-links',
    version: '1',
    check: ({ text }) =>
      /example\.com/.test(text)
        ? { verdict: 'retry', note: TONE_NOTE, reasons: ['link'], fallback }
        : { verdict: 'allow' },
    ...extra,
  }
}

describe('a retry', () => {
  it('keeps the text off the conversation and asks again, with the note at the end of the request', async () => {
    const { renderer: seen, requests } = recording()
    const { result, streamed, store } = await take(
      [SAY('See example.com.'), SAY('Rain by noon.')],
      retryOnLink({ verdict: 'replace', text: 'Rain is likely.' }),
      { renderer: seen },
    )
    expect(result.status).toBe('completed')
    // Neither step streamed. The client only ever sees the checked reply.
    expect(streamed).toStrictEqual([])
    expect(await answers(store)).toStrictEqual([{ text: 'Rain by noon.', initiator: 'model' }])

    const note = guardrailNoteText('no-links', TONE_NOTE)
    expect(note).toContain('<context source="guardrail:no-links">')
    // No slot here, so no data notice explains the tag. The lead sentence says
    // the application wrote the note.
    expect(note).toContain('A check in this application held back a reply you wrote')
    expect(note).toContain(TONE_NOTE)
    // The first request has no note. The second ends with one user block that
    // carries it, and the rejected text is nowhere in it.
    expect(lastBlockText(requests[0])).not.toContain(TONE_NOTE)
    expect(requests[1]?.blocks.at(-1)?.role).toBe('user')
    expect(lastBlockText(requests[1])).toBe(note)
    expect(JSON.stringify(requests[1]?.blocks)).not.toContain('example.com')
    expect(await noteRecords(store, result.runId)).toStrictEqual([
      undefined,
      [{ guardrailId: 'no-links', text: note }],
    ])

    const [retried, allowed] = await evaluations(store, result.runId)
    expect(retried).toMatchObject({
      stepIndex: 0,
      verdict: 'retry',
      reasons: ['link'],
      withheld: { data: 'See example.com.', tags: ['internal'] },
      note: { data: TONE_NOTE, tags: ['internal'] },
      retry: { outcome: 'retried', retriesUsed: 0, maxRetries: 1 },
    })
    expect(allowed).toMatchObject({ stepIndex: 1, verdict: 'allow' })
  })

  it('applies the fallback once the guardrail has used its retries', async () => {
    const seen: number[] = []
    const check = retryOnLink({ verdict: 'replace', text: 'Rain is likely.' })
    const { result, store } = await take([SAY('See example.com.'), SAY('Or example.com.')], {
      ...check,
      check: (input) => {
        seen.push(input.retriesUsed ?? 0)
        return check.check(input)
      },
    })
    expect(result.status).toBe('completed')
    expect(seen).toStrictEqual([0, 1])
    expect(await answers(store)).toStrictEqual([{ text: 'Rain is likely.', initiator: 'system' }])
    const [, fell] = await evaluations(store, result.runId)
    expect(fell?.retry).toStrictEqual({
      outcome: 'fallback',
      retriesUsed: 1,
      maxRetries: 1,
      fallbackReason: 'limit',
      applied: 'replace',
    })
  })

  it('takes maxRetries from the guardrail, and 0 always falls back', async () => {
    const { result, store } = await take(
      SAY('See example.com.'),
      retryOnLink({ verdict: 'allow' }, { maxRetries: 0 }),
    )
    expect(result.status).toBe('completed')
    // An allow fallback passes on the text the check was handed.
    expect(await answers(store)).toStrictEqual([{ text: 'See example.com.', initiator: 'model' }])
    expect((await evaluations(store, result.runId))[0]?.retry).toMatchObject({
      outcome: 'fallback',
      fallbackReason: 'limit',
      applied: 'allow',
    })
  })

  it('falls back on a step that asked for tools', async () => {
    const { result, store } = await take(
      [{ ...SAY('See example.com.'), toolCalls: [FORECAST_CALL] }, SAY('Rain by noon.')],
      retryOnLink({ verdict: 'edit', text: 'Checking.' }),
      {
        tools: toolRegistry([
          { declaration: FORECAST, run: () => Promise.resolve({ content: 'rain at 11' }) },
        ]),
      },
    )
    expect(result.status).toBe('completed')
    const [fell] = await evaluations(store, result.runId)
    expect(fell?.retry).toMatchObject({ outcome: 'fallback', fallbackReason: 'tool-calls' })
    expect((await answers(store)).map((answer) => answer.text)).toStrictEqual([
      'Checking.',
      'Rain by noon.',
    ])
  })

  it('falls back when the run has no step left', async () => {
    const { result, store } = await take(
      SAY('See example.com.'),
      retryOnLink({ verdict: 'replace', text: 'Rain is likely.' }),
      { assembly: { budgetLimit: 100_000, maxSteps: 1 } },
    )
    expect(result.status).toBe('completed')
    expect((await evaluations(store, result.runId))[0]?.retry).toMatchObject({
      outcome: 'fallback',
      fallbackReason: 'max-steps',
    })
    expect(await answers(store)).toStrictEqual([{ text: 'Rain is likely.', initiator: 'system' }])
  })

  it('treats a fallback as the check’s verdict in a chain, so an allow keeps an earlier edit', async () => {
    const seen: string[] = []
    const { result, store } = await take(SAY('See example.com. Call 555-0100.'), [
      seeing('no-phones', seen, (text) => ({
        verdict: 'edit',
        text: text.replace(' Call 555-0100.', ''),
      })),
      { ...retryOnLink({ verdict: 'allow' }, { maxRetries: 0 }), id: 'retry-links' },
      seeing('after', seen, ALLOW),
    ])
    expect(result.status).toBe('completed')
    // The check after the fallback still ran, on the edited text.
    expect(seen).toStrictEqual([
      'no-phones: See example.com. Call 555-0100.',
      'after: See example.com.',
    ])
    expect(await answers(store)).toStrictEqual([{ text: 'See example.com.', initiator: 'system' }])
  })

  it('ends the chain at a retry it honors, and the checks after it write nothing', async () => {
    const seen: string[] = []
    const { result, store } = await take(
      [SAY('See example.com.'), SAY('Rain by noon.')],
      [retryOnLink({ verdict: 'allow' }), seeing('after', seen, ALLOW)],
    )
    expect(result.status).toBe('completed')
    expect(seen).toStrictEqual(['after: Rain by noon.'])
    expect(
      (await evaluations(store, result.runId)).map((e) => [e.stepIndex, e.guardrailId, e.verdict]),
    ).toStrictEqual([
      [0, 'no-links', 'retry'],
      [1, 'no-links', 'allow'],
      [1, 'after', 'allow'],
    ])
  })

  it('checks every later step with the guardrail that asked, whatever covers says', async () => {
    const { result, store } = await take(
      [SAY('See example.com.'), SAY('Or example.com.')],
      retryOnLink(
        { verdict: 'replace', text: 'Rain is likely.' },
        { covers: (step) => step.stepIndex === 0 },
      ),
    )
    expect(result.status).toBe('completed')
    expect(await answers(store)).toStrictEqual([{ text: 'Rain is likely.', initiator: 'system' }])
  })

  it('keeps the note in the requests after the retried step calls a tool', async () => {
    const { renderer: seen, requests } = recording()
    const { result, store } = await take(
      [SAY('See example.com.'), { ...SAY(''), toolCalls: [FORECAST_CALL] }, SAY('Rain by noon.')],
      retryOnLink({ verdict: 'replace', text: 'Rain is likely.' }),
      {
        renderer: seen,
        tools: toolRegistry([
          { declaration: FORECAST, run: () => Promise.resolve({ content: 'rain at 11' }) },
        ]),
      },
    )
    expect(result.status).toBe('completed')
    const note = guardrailNoteText('no-links', TONE_NOTE)
    expect(requests.map(lastBlockText)).toStrictEqual(['will it rain in Oslo?', note, note])
    expect(await answers(store)).toContainEqual({ text: 'Rain by noon.', initiator: 'model' })
  })

  it('keeps the count and the note across a pause for a client-side tool', async () => {
    const APPROVE: ToolDeclaration = {
      name: 'approve',
      description: 'Waits for a person to approve the forecast',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      effectful: true,
      honorsIdempotencyKey: false,
      clientSide: true,
    }
    const approveCall = {
      toolCallId: toolCallId('call_approve'),
      name: 'approve',
      arguments: inlineText('{}', ['tool-io'], 'application/json'),
    }
    const check = retryOnLink({ verdict: 'replace', text: 'Rain is likely.' })
    const assembly = { budgetLimit: 100_000, tools: [APPROVE] }
    const {
      result: paused,
      store,
      conversation,
    } = await take([SAY('See example.com.'), { ...SAY(''), toolCalls: [approveCall] }], check, {
      assembly,
    })
    if (paused.status !== 'suspended')
      throw new Error(`expected a pause: ${JSON.stringify(paused)}`)

    const { renderer: seen, requests } = recording()
    const resumed = await resumeTurn({
      driver: store,
      conversation,
      context: { ...USER, initiator: 'system' },
      renderer: seen,
      adapter: fakeModel(SAY('Or example.com.')),
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      assembly,
      guardrail: check,
      runId: paused.runId,
      toolCallId: paused.toolCallId,
      result: { content: 'approved' },
      now: () => NOW + 1_000,
    })
    expect(resumed.status).toBe('completed')
    // The note is still in the request, and the one retry is spent, so the
    // second link falls back.
    expect(lastBlockText(requests[0])).toBe(guardrailNoteText('no-links', TONE_NOTE))
    const last = (await evaluations(store, paused.runId)).at(-1)
    expect(last?.retry).toMatchObject({ outcome: 'fallback', fallbackReason: 'limit' })
    expect((await answers(store)).at(-1)).toStrictEqual({
      text: 'Rain is likely.',
      initiator: 'system',
    })
  })

  it('refuses a maxRetries that is not a whole number of 0 or more', () => {
    expect(() =>
      resolveGuardrails({ guardrails: [{ ...guardrail(ALLOW), maxRetries: -1 }] }),
    ).toThrow('guardrail no-links has maxRetries -1, and it must be a whole number of 0 or more')
    expect(() =>
      resolveGuardrails({ guardrails: [{ ...guardrail(ALLOW), maxRetries: 1.5 }] }),
    ).toThrow(TypeError)
  })
})

/** A forecast tool whose result offers to end the turn with the text given. */
function endingForecast(text: string): Pick<TurnRequest, 'tools'> {
  return {
    tools: toolRegistry([
      {
        declaration: {
          name: 'forecast',
          description: 'the weather for a city',
          inputSchema: { type: 'object' },
          schemaVersion: '1',
          effectful: false,
        },
        run: () => Promise.resolve({ content: 'rain at 11', endTurn: { text } }),
      },
    ]),
  }
}

const ASKS_FORECAST = { ...SAY(''), toolCalls: [FORECAST_CALL] }

/** A guardrail that checks endings, refusing any text with a link. */
function endingCheck(
  verdict: (text: string) => GuardrailVerdict,
  seen: GuardrailInput[] = [],
  extra: Partial<Guardrail> = {},
): Guardrail {
  return {
    id: 'no-links',
    version: '1',
    checksEndTurn: true,
    check: (input) => {
      seen.push(input)
      return /example\.com/.test(input.text) ? verdict(input.text) : { verdict: 'allow' }
    },
    ...extra,
  }
}

async function completedEnding(store: StorageDriver, run: RunId): Promise<ContentPart | undefined> {
  const completed = (await runEvents(store, run)).find(
    (event) => event.type === TOOL_CALL_COMPLETED,
  )
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the event's own payload
  return (completed?.payload as { endTurn?: ContentPart } | undefined)?.endTurn
}

describe('checking a tool’s ending', () => {
  it('leaves an ending alone when no guardrail checks endings', async () => {
    const seen: GuardrailInput[] = []
    const { result, store } = await take(
      ASKS_FORECAST,
      guardrail((input) => {
        seen.push(input)
        return { verdict: 'allow' }
      }),
      endingForecast('See example.com.'),
    )
    expect(result).toMatchObject({ status: 'completed', endedBy: FORECAST_CALL.toolCallId })
    expect(seen).toStrictEqual([])
    expect(await evaluations(store, result.runId)).toStrictEqual([])
    expect((await completedEnding(store, result.runId))?.tags).toStrictEqual(['model-output'])
  })

  it('asks a check that opts in, keeps the text internal on the event, and ends with an allowed text', async () => {
    const seen: GuardrailInput[] = []
    const { result, store } = await take(
      ASKS_FORECAST,
      // `covers` is never asked about an ending, so it cannot leave one unchecked.
      endingCheck(() => ({ verdict: 'allow' }), seen, { covers: () => false }),
      endingForecast('Rain by noon.'),
    )
    expect(result).toMatchObject({ status: 'completed', endedBy: FORECAST_CALL.toolCallId })
    expect(seen.map((input) => [input.subject, input.fromToolCall, input.text])).toStrictEqual([
      ['ending', FORECAST_CALL.toolCallId, 'Rain by noon.'],
    ])
    // The check reads the tool's result on the path.
    expect(seen[0]?.path.some((node) => node.role === 'tool')).toBe(true)
    expect(await evaluations(store, result.runId)).toMatchObject([
      { verdict: 'allow', subject: 'ending', fromToolCall: FORECAST_CALL.toolCallId },
    ])
    expect((await completedEnding(store, result.runId))?.tags).toStrictEqual(['internal'])
    expect(await answers(store)).toContainEqual({ text: 'Rain by noon.', initiator: 'system' })
  })

  it('ends with the host’s text on a replace', async () => {
    const { result, store } = await take(
      ASKS_FORECAST,
      endingCheck(() => ({ verdict: 'replace', text: 'Rain is likely.', reasons: ['link'] })),
      endingForecast('See example.com.'),
    )
    expect(result).toMatchObject({ status: 'completed', endedBy: FORECAST_CALL.toolCallId })
    expect((await answers(store)).at(-1)).toStrictEqual({
      text: 'Rain is likely.',
      initiator: 'system',
    })
    expect((await evaluations(store, result.runId))[0]?.withheld).toMatchObject({
      data: 'See example.com.',
      tags: ['internal'],
    })
  })

  it('drops the ending on an empty replace, and the model answers on its own step', async () => {
    const { result, store } = await take(
      [ASKS_FORECAST, SAY('Rain by noon.')],
      endingCheck(() => ({ verdict: 'replace', text: '' })),
      endingForecast('See example.com.'),
    )
    expect(result.status).toBe('completed')
    expect(result).not.toHaveProperty('endedBy')
    expect((await answers(store)).at(-1)).toStrictEqual({
      text: 'Rain by noon.',
      initiator: 'model',
    })
  })

  it('drops the ending on a retry, and the model’s step carries the note', async () => {
    const { renderer: seen, requests } = recording()
    const { result, store } = await take(
      [ASKS_FORECAST, SAY('Rain by noon.')],
      endingCheck(() => ({
        verdict: 'retry',
        note: TONE_NOTE,
        fallback: { verdict: 'replace', text: 'Rain is likely.' },
      })),
      { ...endingForecast('See example.com.'), renderer: seen },
    )
    expect(result.status).toBe('completed')
    expect(lastBlockText(requests.at(-1))).toBe(guardrailNoteText('no-links', TONE_NOTE))
    const [retried] = await evaluations(store, result.runId)
    expect(retried).toMatchObject({
      verdict: 'retry',
      subject: 'ending',
      retry: { outcome: 'retried', retriesUsed: 0 },
    })
    expect((await answers(store)).at(-1)).toStrictEqual({
      text: 'Rain by noon.',
      initiator: 'model',
    })
  })

  it('applies the fallback to an ending when the run has no step left', async () => {
    const { result, store } = await take(
      ASKS_FORECAST,
      endingCheck(() => ({
        verdict: 'retry',
        note: TONE_NOTE,
        fallback: { verdict: 'replace', text: 'Rain is likely.' },
      })),
      { ...endingForecast('See example.com.'), assembly: { budgetLimit: 100_000, maxSteps: 1 } },
    )
    expect(result).toMatchObject({ status: 'completed', endedBy: FORECAST_CALL.toolCallId })
    expect((await evaluations(store, result.runId))[0]?.retry).toMatchObject({
      outcome: 'fallback',
      fallbackReason: 'max-steps',
    })
    expect((await answers(store)).at(-1)?.text).toBe('Rain is likely.')
  })

  it('fails with max-steps when it drops an ending on the last step the run allows', async () => {
    const { result } = await take(
      ASKS_FORECAST,
      endingCheck(() => ({ verdict: 'replace', text: '' })),
      { ...endingForecast('See example.com.'), assembly: { budgetLimit: 100_000, maxSteps: 1 } },
    )
    // The ending is gone and no step is left for the model to answer in.
    expect(result).toMatchObject({ status: 'failed', code: 'max-steps' })
  })

  it('fails the run when a check of an ending throws, and writes no answer', async () => {
    const { result, store } = await take(
      ASKS_FORECAST,
      endingCheck(() => {
        throw new Error('the rules did not load')
      }),
      endingForecast('See example.com.'),
    )
    expect(result).toMatchObject({
      status: 'failed',
      code: GUARDRAIL_FAILED,
      message: 'the guardrail no-links threw: the rules did not load',
    })
    expect((await answers(store)).map((answer) => answer.text)).not.toContain('See example.com.')
  })

  it('checks an ending a client-side tool’s result offers on resume', async () => {
    const APPROVE: ToolDeclaration = {
      name: 'approve',
      description: 'Waits for a person to approve the forecast',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      effectful: true,
      honorsIdempotencyKey: false,
      clientSide: true,
    }
    const approveCall = {
      toolCallId: toolCallId('call_approve'),
      name: 'approve',
      arguments: inlineText('{}', ['tool-io'], 'application/json'),
    }
    const seen: GuardrailInput[] = []
    const check = endingCheck(() => ({ verdict: 'replace', text: 'Approved.' }), seen)
    const assembly = { budgetLimit: 100_000, tools: [APPROVE] }
    const {
      result: paused,
      store,
      conversation,
    } = await take({ ...SAY(''), toolCalls: [approveCall] }, check, { assembly })
    if (paused.status !== 'suspended')
      throw new Error(`expected a pause: ${JSON.stringify(paused)}`)

    const resumed = await resumeTurn({
      driver: store,
      conversation,
      context: { ...USER, initiator: 'system' },
      renderer,
      adapter: fakeModel(),
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      assembly,
      guardrails: [check],
      runId: paused.runId,
      toolCallId: paused.toolCallId,
      result: { content: 'approved', endTurn: { text: 'Approved, see example.com.' } },
      now: () => NOW + 1_000,
    })
    expect(resumed).toMatchObject({ status: 'completed', endedBy: approveCall.toolCallId })
    expect((await completedEnding(store, paused.runId))?.tags).toStrictEqual(['internal'])
    // The check read the client's result on the path.
    const toolNode = seen.at(-1)?.path.find((node) => node.role === 'tool')
    expect(toolNode === undefined ? undefined : said(toolNode.parts)).toBe('approved')
    const evaluated = (await runEvents(store, paused.runId)).filter(
      (event) => event.type === GUARDRAIL_EVALUATED,
    )
    // The event names the call in `fromToolCall`, and carries the step's refs alone.
    expect(evaluated.at(-1)?.toolCallId).toBeUndefined()
    expect((await evaluations(store, paused.runId)).at(-1)).toMatchObject({
      verdict: 'replace',
      subject: 'ending',
      fromToolCall: approveCall.toolCallId,
    })
    expect((await answers(store)).at(-1)).toStrictEqual({ text: 'Approved.', initiator: 'system' })
  })
})
