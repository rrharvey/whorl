import {
  SpanKind,
  SpanStatusCode,
  type Attributes,
  type SpanContext,
  type TracerProvider as ApiTracerProvider,
} from '@opentelemetry/api'
import * as sdk3 from '@opentelemetry/sdk-trace'
import * as sdk2 from '@opentelemetry/sdk-trace-2'
import { defineAgent, startConversation, tool } from '@rharvey/whorl'
import {
  conversationId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  type RunId,
  type RunScopedEvent,
} from '@rharvey/whorl/events'
import { encodeEvent, eventId } from '@rharvey/whorl/events/advanced'
import { StreamHub, type StorageDriver, type StreamId } from '@rharvey/whorl/log'
import { MemoryDriver } from '@rharvey/whorl/memory'
import { inlineText } from '@rharvey/whorl/run'
import { scriptedModel, type ScriptedModel } from '@rharvey/whorl/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOpenTelemetryReader, SpanIds, type OpenTelemetryReaderConfig } from './index.js'

const TENANT = tenantId('acme')
const CONVERSATION = conversationId('conv_1')
const SCOPE = { tenantId: TENANT, conversationId: CONVERSATION }
const CALLER_TRACE = '4bf92f3577b34da6a3ce929d0e0e4736'
const START = 1_770_000_000_000

/** The parts of a sent span the tests read, which both SDK versions share. */
interface SentSpan {
  readonly name: string
  readonly kind: SpanKind
  spanContext(): SpanContext
  readonly parentSpanContext?: SpanContext
  readonly startTime: readonly [number, number]
  readonly endTime: readonly [number, number]
  readonly status: { readonly code: SpanStatusCode; readonly message?: string }
  readonly attributes: Attributes
  readonly instrumentationScope: { readonly name: string; readonly schemaUrl?: string }
}

interface Sdk {
  readonly ids: SpanIds
  readonly provider: ApiTracerProvider
  sent(): readonly SentSpan[]
}

function version3(options: { sampler?: sdk3.Sampler; ids?: SpanIds } = {}): Sdk {
  const ids = new SpanIds()
  const exporter = new sdk3.InMemorySpanExporter()
  const provider = new sdk3.TracerProvider({
    idGenerator: options.ids ?? ids,
    spanProcessors: [new sdk3.SimpleSpanProcessor({ exporter })],
    ...(options.sampler === undefined ? {} : { sampler: options.sampler }),
  })
  return { ids, provider, sent: () => exporter.getFinishedSpans() }
}

function version2(): Sdk {
  const ids = new SpanIds()
  const exporter = new sdk2.InMemorySpanExporter()
  const provider = new sdk2.TracerProvider({
    idGenerator: ids,
    spanProcessors: [new sdk2.SimpleSpanProcessor({ exporter })],
  })
  return { ids, provider, sent: () => exporter.getFinishedSpans() }
}

const open: Array<() => Promise<void>> = []

afterEach(async () => {
  // Newest first, so a reader stops before the hub under it, and the hub before its driver.
  for (const close of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- that ordering is the point
    await close()
  }
  open.length = 0
})

function memory(): MemoryDriver {
  const driver = new MemoryDriver()
  open.push(() => driver.close())
  return driver
}

function reader(
  driver: StorageDriver,
  sdk: Sdk,
  options: Partial<OpenTelemetryReaderConfig> = {},
): ReturnType<typeof createOpenTelemetryReader> {
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push(() => hub.close())
  const created = createOpenTelemetryReader({
    driver,
    hub,
    tracerProvider: sdk.provider,
    ids: sdk.ids,
    discoveryIntervalMs: 5,
    now: () => START + 60_000,
    ...options,
  })
  open.push(() => created.stop())
  return created
}

function named(sdk: Sdk, name: string): SentSpan {
  const found = sdk.sent().filter((span) => span.name === name)
  expect(found, `one span named ${name}`).toHaveLength(1)
  const [span] = found
  if (span === undefined) throw new Error(`no span named ${name}`)
  return span
}

function millis([seconds, nanos]: readonly [number, number]): number {
  return seconds * 1000 + nanos / 1_000_000
}

function runStream(id: RunId): StreamId {
  return { scope: 'run', ...SCOPE, runId: id }
}

type Step = readonly [
  type: string,
  payload: unknown,
  refs?: { readonly toolCallId?: string; readonly at?: number },
]

/** Writes a run's events by hand, 100ms apart, carrying on from what the stream holds. */
async function write(
  driver: StorageDriver,
  run: string,
  steps: readonly Step[],
  options: { readonly trace?: string; readonly parent?: string } = {},
): Promise<void> {
  const stream = runStream(runId(run))
  const held = await driver.read(stream, 1, 1000)
  const { handle } = await driver.open(stream)
  await handle.append(
    steps.map(([type, payload, refs], index) => {
      const seq = held.length + index + 1
      const event: RunScopedEvent = {
        id: eventId(`evt_${run}_${seq}`),
        type,
        ev: 1,
        v: 1,
        ...SCOPE,
        seq,
        ts: refs?.at ?? START + seq * 100,
        traceId: traceId(options.trace ?? CALLER_TRACE),
        initiator: 'model',
        principal: principalId('usr_1'),
        runId: runId(run),
        ...(options.parent === undefined ? {} : { parentRunId: runId(options.parent) }),
        ...(refs?.toolCallId === undefined ? {} : { toolCallId: toolCallId(refs.toolCallId) }),
        durability: 'durable',
        payload,
      }
      return { seq, bytes: encodeEvent(event) }
    }),
  )
  await handle.close()
}

const STARTED: Step = ['run.started', { runKind: 'conversation', agent: 'notes' }]
const ASKED: Step = [
  'model.request.started',
  { providerId: 'anthropic', model: 'claude-test', renderedBytes: 10 },
]
const ANSWERED: Step = [
  'model.response.completed',
  {
    stopReason: 'end',
    deltaCount: 2,
    firstTokenAt: START + 250,
    usage: {
      normalized: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 0 },
      provider: {},
    },
  },
]
const COMPLETED: Step = ['run.completed', { stepCount: 1 }]

const weather = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city'],
    additionalProperties: false,
  },
  run: () => ({ content: 'Sunny, 24 degrees.' }),
})

function forecaster(): ScriptedModel {
  return scriptedModel([
    { calls: [{ name: 'get_forecast', arguments: { city: 'Lisbon' } }] },
    { text: 'Sunny in Lisbon.' },
  ])
}

const agent = defineAgent({
  name: 'weather',
  model: 'scripted-1',
  systemPrompt: 'You answer questions about the weather.',
  tools: [weather],
})

describe.each([
  ['3.x', version3],
  ['2.x', version2],
])('a real turn, sent through the %s SDK', (_version, sdkOf) => {
  it('sends the run, both model calls and the tool call as one trace', async () => {
    const driver = memory()
    const sdk = sdkOf()
    const spans = reader(driver, sdk, { now: Date.now })
    const chat = await startConversation(agent, forecaster(), { driver, tenant: 'acme' })
    await spans.followConversation({ tenantId: TENANT, conversationId: chat.conversationId })

    const reply = await chat.send('Is it raining in Lisbon?')
    expect(reply.text).toBe('Sunny in Lisbon.')
    await vi.waitFor(() => expect(sdk.sent()).toHaveLength(4))
    await chat.close()

    const run = named(sdk, 'invoke_agent weather')
    const call = named(sdk, 'execute_tool get_forecast')
    const models = sdk.sent().filter((span) => span.name === 'chat scripted-1')
    expect(models).toHaveLength(2)

    expect(run.parentSpanContext).toBeUndefined()
    expect(run.kind).toBe(SpanKind.INTERNAL)
    expect(run.attributes).toMatchObject({
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': 'weather',
      'gen_ai.conversation.id': chat.conversationId,
      'gen_ai.request.model': 'scripted-1',
      'gen_ai.response.finish_reasons': ['stop'],
      'whorl.run.id': reply.runId,
      'whorl.tenant.id': 'acme',
    })
    expect(run.instrumentationScope).toMatchObject({
      name: '@rharvey/whorl-opentelemetry',
      schemaUrl: 'https://opentelemetry.io/schemas/semconv-genai-dev/0.1.0-dev',
    })
    for (const span of [call, ...models]) {
      expect(span.spanContext().traceId).toBe(run.spanContext().traceId)
      expect(span.parentSpanContext?.spanId).toBe(run.spanContext().spanId)
      expect(span.status.code).toBe(SpanStatusCode.UNSET)
    }
    expect(models.map((span) => span.kind)).toStrictEqual([SpanKind.CLIENT, SpanKind.CLIENT])
    expect(models.map((span) => span.attributes['whorl.step.index'])).toStrictEqual([0, 1])
    expect(call.attributes).toMatchObject({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'get_forecast',
      'whorl.tool.fulfilled_by': 'tool',
    })
  })

  it('sends none of what was said unless the host lists the tag', async () => {
    const said = /Lisbon|Sunny|weather\.|forecast for/
    const run = async (options: Partial<OpenTelemetryReaderConfig>): Promise<Sdk> => {
      const driver = memory()
      const sdk = sdkOf()
      const spans = reader(driver, sdk, { now: Date.now, ...options })
      const chat = await startConversation(agent, forecaster(), { driver, tenant: 'acme' })
      await chat.send('Is it raining in Lisbon?')
      await chat.close()
      await spans.followConversation({ tenantId: TENANT, conversationId: chat.conversationId })
      return sdk
    }

    const closed = await run({})
    expect(closed.sent()).toHaveLength(4)
    for (const span of closed.sent()) {
      expect(JSON.stringify([span.name, span.attributes, span.status])).not.toMatch(said)
    }

    const revealed = await run({ revealTags: new Set(['tool-io']) })
    expect(named(revealed, 'execute_tool get_forecast').attributes).toMatchObject({
      'gen_ai.tool.call.arguments': '{"city":"Lisbon"}',
      'gen_ai.tool.call.result': 'Sunny, 24 degrees.',
    })
  })
})

const taggedResult = (name: string, tags: Parameters<typeof inlineText>[1]): readonly Step[] => [
  ['tool.call.started', { name }, { toolCallId: name }],
  [
    'tool.call.completed',
    { name, result: inlineText('42', tags), isError: false, fulfilledBy: { kind: 'tool' } },
    { toolCallId: name },
  ],
]

describe('what a span says', () => {
  it('takes its times, its tokens and its first-token wait from the log', async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', [STARTED, ASKED, ANSWERED, COMPLETED])
    await reader(driver, sdk).follow(runStream(runId('run_1')))

    const model = named(sdk, 'chat claude-test')
    expect(millis(model.startTime)).toBe(START + 200)
    expect(millis(model.endTime)).toBe(START + 300)
    expect(model.attributes).toMatchObject({
      'gen_ai.provider.name': 'anthropic',
      // The conventions count cached tokens inside the input total.
      'gen_ai.usage.input_tokens': 110,
      'gen_ai.usage.cache_read.input_tokens': 100,
      'gen_ai.usage.output_tokens': 5,
      'gen_ai.response.time_to_first_chunk': 0.05,
      'gen_ai.request.stream': true,
    })
    expect(model.attributes).not.toHaveProperty('gen_ai.usage.cache_write.input_tokens')

    const run = named(sdk, 'invoke_agent notes')
    expect(millis(run.startTime)).toBe(START + 100)
    expect(millis(run.endTime)).toBe(START + 400)
    expect(run.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 110,
      'gen_ai.usage.output_tokens': 5,
    })
  })

  it('carries the request settings and the retries of a model call', async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', [
      STARTED,
      [
        'context.assembled',
        {
          modelSettings: {
            maxOutputTokens: 64,
            temperature: 0,
            stopSequences: ['END'],
            effort: 'low',
          },
          replySchema: { type: 'object' },
          substitutions: [{}],
        },
      ],
      ASKED,
      ['model.request.retried', { attempt: 1, code: 'overloaded', message: 'busy', delayMs: 40 }],
      ['model.request.retried', { attempt: 2, code: 'overloaded', message: 'busy', delayMs: 80 }],
      ANSWERED,
      COMPLETED,
    ])
    await reader(driver, sdk).follow(runStream(runId('run_1')))

    expect(named(sdk, 'chat claude-test').attributes).toMatchObject({
      'gen_ai.request.max_tokens': 64,
      'gen_ai.request.temperature': 0,
      'gen_ai.request.stop_sequences': ['END'],
      'gen_ai.request.reasoning.level': 'low',
      'gen_ai.output.type': 'json',
      'gen_ai.conversation.compacted': true,
      'whorl.model.retries': 2,
      'whorl.model.retry_wait_ms': 120,
    })
  })

  const FAILURE = { code: 'reply-invalid', message: 'not JSON: "Dear Sam" is not valid' }
  const FAILED: readonly Step[] = [
    STARTED,
    ASKED,
    ['model.response.failed', { ...FAILURE, parts: [], deltaCount: 0 }],
    ['run.failed', FAILURE],
  ]

  it('marks a failure with its code, and keeps back a message that may quote content', async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', FAILED)
    await reader(driver, sdk).follow(runStream(runId('run_1')))

    for (const span of sdk.sent()) {
      expect(span.attributes['error.type']).toBe('reply-invalid')
      expect(span.attributes['gen_ai.response.finish_reasons']).toStrictEqual(['error'])
      expect(span.status).toStrictEqual({ code: SpanStatusCode.ERROR })
    }
    expect(sdk.sent()).toHaveLength(2)
  })

  it('sends the message when the host asks for it', async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', FAILED)
    await reader(driver, sdk, { revealErrorMessages: true }).follow(runStream(runId('run_1')))

    expect(named(sdk, 'invoke_agent notes').status.message).toBe(FAILURE.message)
  })

  it('does not count a cancelled turn as an error', async () => {
    const driver = memory()
    const sdk = version3()
    const stopped = { code: 'cancelled', message: 'aborted' }
    await write(driver, 'run_1', [
      STARTED,
      ASKED,
      ['model.response.failed', { ...stopped, parts: [], deltaCount: 1 }],
      ['run.failed', stopped],
    ])
    await reader(driver, sdk).follow(runStream(runId('run_1')))

    for (const span of sdk.sent()) {
      expect(span.status.code).toBe(SpanStatusCode.UNSET)
      expect(span.attributes).not.toHaveProperty('error.type')
      expect(span.attributes['whorl.cancelled']).toBe(true)
      expect(span.attributes['gen_ai.response.finish_reasons']).toStrictEqual(['interrupted'])
    }
  })

  it('ends a call nobody answered when its run ends', async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', [
      STARTED,
      ['tool.call.started', { name: 'pick_date' }, { toolCallId: 'call_1' }],
      ['run.paused', { stepIndex: 0, head: 'node_1' }],
      ['run.failed', { code: 'expired', message: 'waited too long' }],
    ])
    await reader(driver, sdk).follow(runStream(runId('run_1')))

    const call = named(sdk, 'execute_tool pick_date')
    expect(call.attributes['error.type']).toBe('expired')
    expect(millis(call.endTime)).toBe(START + 400)
    expect(named(sdk, 'invoke_agent notes').attributes['whorl.run.pauses']).toBe(1)
  })

  it('reveals a part only when every one of its tags is listed', async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', [
      STARTED,
      ...taggedResult('listed', ['tool-io']),
      ...taggedResult('stricter', ['tool-io', 'internal']),
      ...taggedResult('untagged', []),
      COMPLETED,
    ])
    await reader(driver, sdk, { revealTags: new Set(['tool-io']) }).follow(
      runStream(runId('run_1')),
    )

    const shown = (name: string): unknown =>
      named(sdk, `execute_tool ${name}`).attributes['gen_ai.tool.call.result']
    expect(shown('listed')).toBe('42')
    expect(shown('stricter')).toBeUndefined()
    expect(shown('untagged')).toBeUndefined()
  })
})

describe('traces', () => {
  it("joins the caller's trace when the trace id came from a traceparent header", async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', [STARTED, COMPLETED])
    await reader(driver, sdk).follow(runStream(runId('run_1')))

    const run = named(sdk, 'invoke_agent notes')
    expect(run.spanContext().traceId).toBe(CALLER_TRACE)
    expect(run.attributes).not.toHaveProperty('whorl.trace.id')
  })

  it("keeps Whorl's own trace id as an attribute when it had to be hashed", async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', [STARTED, COMPLETED], { trace: 'trace_01J' })
    await reader(driver, sdk).follow(runStream(runId('run_1')))

    const run = named(sdk, 'invoke_agent notes')
    expect(run.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/)
    expect(run.attributes['whorl.trace.id']).toBe('trace_01J')
  })

  // A request that resumes a paused run brings its own trace id, and a sub-run
  // started after it carries that one. Its parent's span is in the first trace.
  it("puts a sub-run under its parent, in the parent's trace", async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'child', [STARTED, ASKED, ANSWERED, COMPLETED], {
      trace: 'trace_later',
      parent: 'parent',
    })
    await write(driver, 'parent', [['run.started', { runKind: 'conversation' }], COMPLETED])
    const spans = reader(driver, sdk)
    // The child first: it names a parent this reader has not read.
    await spans.follow(runStream(runId('child')))
    expect(sdk.sent()).toHaveLength(2)
    await spans.follow(runStream(runId('parent')))

    const parent = named(sdk, 'invoke_agent')
    const child = named(sdk, 'invoke_agent notes')
    expect(child.spanContext().traceId).toBe(CALLER_TRACE)
    expect(child.parentSpanContext?.spanId).toBe(parent.spanContext().spanId)
    expect(named(sdk, 'chat claude-test').spanContext().traceId).toBe(CALLER_TRACE)
  })

  it('drops the whole trace, sub-runs included, when the sampler says no', async () => {
    const driver = memory()
    await write(driver, 'parent', [STARTED, ASKED, ANSWERED, COMPLETED])
    await write(driver, 'child', [STARTED, ASKED, ANSWERED, COMPLETED], {
      trace: 'trace_later',
      parent: 'parent',
    })
    for (const { sdk, options } of [
      { sdk: version3(), options: { sample: (id: string) => id !== CALLER_TRACE } },
      { sdk: version3({ sampler: new sdk3.TraceIdRatioBasedSampler(0) }), options: {} },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const spans = reader(driver, sdk, { ...options, reader: `r${open.length}` })
      // oxlint-disable-next-line eslint/no-await-in-loop
      await spans.followConversation(SCOPE)
      expect(sdk.sent()).toStrictEqual([])
    }
  })

  it('leaves every other span of the provider its random ids', () => {
    const sdk = version3()
    const tracer = sdk.provider.getTracer('app')
    const [one, two] = [tracer.startSpan('one'), tracer.startSpan('two')]
    expect(one.spanContext().spanId).toMatch(/^[0-9a-f]{16}$/)
    expect(one.spanContext().spanId).not.toBe(two.spanContext().spanId)
    expect(one.spanContext().traceId).not.toBe(two.spanContext().traceId)
  })
})

describe('restarts and mistakes', () => {
  it('carries on after a restart without sending a span twice', async () => {
    const driver = memory()
    const before = version3()
    await write(driver, 'run_1', [STARTED, ASKED, ANSWERED])
    const first = reader(driver, before)
    await first.follow(runStream(runId('run_1')))
    await first.stop()
    expect(before.sent().map((span) => span.name)).toStrictEqual(['chat claude-test'])

    // Written while no reader was up.
    await write(driver, 'run_1', [COMPLETED])
    const after = version3()
    await reader(driver, after).follow(runStream(runId('run_1')))

    expect(after.sent().map((span) => span.name)).toStrictEqual(['invoke_agent notes'])
    const run = named(after, 'invoke_agent notes')
    expect(millis(run.startTime)).toBe(START + 100)
    expect(run.attributes['gen_ai.usage.output_tokens']).toBe(5)
    // The span the first process sent already names this one as its parent.
    expect(named(before, 'chat claude-test').parentSpanContext?.spanId).toBe(
      run.spanContext().spanId,
    )
  })

  it('does not send a run that ended before the age limit', async () => {
    const driver = memory()
    const sdk = version3()
    await write(driver, 'run_1', [STARTED, COMPLETED])
    const late = { now: () => START + 3 * 60 * 60 * 1000 }
    await reader(driver, sdk, late).follow(runStream(runId('run_1')))
    expect(sdk.sent()).toStrictEqual([])

    await reader(driver, sdk, {
      ...late,
      reader: 'backfill',
      maxAgeMs: Number.POSITIVE_INFINITY,
    }).follow(runStream(runId('run_1')))
    expect(sdk.sent()).toHaveLength(1)
  })

  it('says so when the provider was not given the ids', async () => {
    const driver = memory()
    const onError = vi.fn<(error: unknown) => void>()
    await write(driver, 'run_1', [STARTED, COMPLETED])
    const spans = reader(driver, version3({ ids: new SpanIds() }), { onError })

    await expect(spans.follow(runStream(runId('run_1')))).rejects.toThrow('idGenerator')
    expect(onError).toHaveBeenCalledOnce()
    // Nothing was sent, so nothing is marked as read.
    expect(await driver.loadCheckpoint('opentelemetry', runStream(runId('run_1')))).toBe(0)
  })

  it('reports a processor that throws and keeps reading', async () => {
    const driver = memory()
    const onError = vi.fn<(error: unknown) => void>(() => {
      throw new Error('the callback is broken too')
    })
    const ids = new SpanIds()
    const provider = new sdk3.TracerProvider({
      idGenerator: ids,
      spanProcessors: [
        {
          onStart() {},
          onEnd() {
            throw new Error('broken')
          },
          forceFlush: () => Promise.resolve(),
          shutdown: () => Promise.resolve(),
        },
      ],
    })
    await write(driver, 'run_1', [STARTED, ASKED, ANSWERED, COMPLETED])
    await reader(driver, { ids, provider, sent: () => [] }, { onError }).follow(
      runStream(runId('run_1')),
    )

    expect(onError).toHaveBeenCalledTimes(2)
    expect(await driver.loadCheckpoint('opentelemetry', runStream(runId('run_1')))).toBe(4)
  })
})
