/**
 * A guardrail: the host's check on a step's final text, before the client sees
 * it or the conversation stores it.
 */

import {
  currentPath,
  foldStream,
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '@rrharvey/whorl-conversation'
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
} from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { toolRegistry, type ToolDeclaration } from '@rrharvey/whorl-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import {
  GUARDRAIL_EVALUATED,
  MODEL_OUTPUT_DELTA,
  MODEL_RESPONSE_FAILED,
  type GuardrailEvaluatedPayload,
  type ModelResponseFailedPayload,
} from './events.js'
import { fakeModel, type FakeScript } from './fake-model.js'
import { GUARDRAIL_FAILED, type Guardrail, type GuardrailInput } from './guardrail.js'
import { runTurn, type TurnRequest, type TurnResult } from './loop.js'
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
      sampling: input.sampling,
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
    sampling: { maxOutputTokens: 64 },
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
    expect(result.ok).toBe(true)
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
    if (result.ok !== true) throw new Error('the turn did not finish')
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
    expect(result.ok).toBe(true)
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
    expect(result.ok).toBe(true)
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
    expect(result).toMatchObject({ ok: false, code: GUARDRAIL_FAILED })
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
    expect(result.ok).toBe(false)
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
    expect(result.ok).toBe(true)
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
    expect(result.ok).toBe(true)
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
      ok: false,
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
