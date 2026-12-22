/**
 * The provider kit's checks, one function per rule, each throwing an error
 * that names the rule it caught broken.
 *
 * `runProviderConformance` registers them as vitest cases. They are separate
 * functions so the kit's own tests can run each one against a provider built
 * to break it, and see it fail.
 */

import { isDeepStrictEqual } from 'node:util'
import type {
  ModelDelta,
  ModelRetryNotice,
  NormalizedUsage,
  PartialResponse,
  ProviderRequest,
  Renderer,
} from '@rharvey/whorl/run'
import { AssemblyError, ModelStreamError } from '@rharvey/whorl/run/advanced'
import { joinedText, textOf, type ProviderFactory, type ProviderFixture } from './fixture.js'
import { scriptedHarness, type PlannedResponse } from './harness.js'

/** Thrown by a check. The message says which rule broke and how. */
export class ProviderConformanceError extends Error {
  override readonly name = 'ProviderConformanceError'
}

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new ProviderConformanceError(message)
}

const show = (value: unknown): string => JSON.stringify(value)
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

/** The error bodies the retry checks send, unless the caller gives its own. */
export interface ErrorBodies {
  /** The body of a 400, 429 or 503 response, as the provider would write it. */
  readonly body: (status: number) => string
  readonly headers?: Readonly<Record<string, string>>
}

export const DEFAULT_ERROR_BODIES: ErrorBodies = {
  body: (status) =>
    JSON.stringify({
      error: { type: `http_${String(status)}`, message: `status ${String(status)}` },
    }),
  headers: { 'content-type': 'application/json' },
}

function errorResponse(status: number, errors: ErrorBodies, headers = {}): PlannedResponse {
  return { status, headers: { ...errors.headers, ...headers }, body: errors.body(status) }
}

// ---------------------------------------------------------------- renderer

/** The renderer and the adapter name the same provider. */
export function checkProviderIds(factory: ProviderFactory): void {
  const { renderer, adapter } = factory(scriptedHarness([{ status: 200, body: '' }]).harness)
  assert(
    renderer.providerId === adapter.providerId,
    `the renderer says providerId "${renderer.providerId}" and the adapter says "${adapter.providerId}"; they must match, because reasoning is sent back only to the provider whose id it carries`,
  )
  assert(renderer.version !== '', 'the renderer needs a non-empty version')
}

/** The renderer writes the recorded bytes, and the request names the input it came from. */
export function checkRecordedBytes(factory: ProviderFactory, fixture: ProviderFixture): void {
  const { renderer } = factory(scriptedHarness([fixture.response]).harness)
  const request = renderer.render(fixture.input)
  const body = decode(request.body)
  assert(
    body === fixture.request,
    `the rendered body differs from the recorded one. A change to the bytes needs a new renderer version and new fixtures.\n  recorded: ${fixture.request}\n  rendered: ${body}`,
  )
  assert(
    request.rendererVersion === renderer.version,
    `the request says rendererVersion "${request.rendererVersion}" and the renderer's version is "${renderer.version}"`,
  )
  assert(
    request.providerId === renderer.providerId,
    `the request says providerId "${request.providerId}" and the renderer says "${renderer.providerId}"`,
  )
  assert(
    request.model === fixture.input.model,
    `the request names model "${request.model}" and the input asked for "${fixture.input.model}"`,
  )
  assert(
    isDeepStrictEqual(request.modelSettings, fixture.input.modelSettings),
    `the request's modelSettings ${show(request.modelSettings)} is not the input's ${show(fixture.input.modelSettings)}`,
  )
}

/**
 * The renderer reads nothing but its input: two renders under a different
 * clock, different randomness, no network and no environment give the same
 * bytes.
 */
export function checkRendererIsPure(factory: ProviderFactory, fixture: ProviderFixture): void {
  const { renderer } = factory(scriptedHarness([fixture.response]).harness)
  const first = isolatedRender(renderer, fixture, 0)
  const second = isolatedRender(renderer, fixture, 1)
  assert(
    decode(first.body) === decode(second.body),
    'two renders of the same input gave different bytes. A renderer must not read the clock or any source of randomness',
  )
}

/** The field the options check sends. No provider has one by this name. */
const PROBE = 'whorl_conformance_probe'

/**
 * The renderer adds the step's options for its own provider to the request, and
 * leaves out another provider's. A renderer that takes no options throws an
 * `AssemblyError`, because dropping one in silence would leave the developer
 * believing it was sent.
 */
export function checkProviderOptions(factory: ProviderFactory, fixture: ProviderFixture): void {
  const { renderer } = factory(scriptedHarness([fixture.response]).harness)
  const rendered = (providerId: string): string =>
    decode(
      renderer.render({
        ...fixture.input,
        modelSettings: {
          ...fixture.input.modelSettings,
          providerOptions: { [providerId]: { [PROBE]: true } },
        },
      }).body,
    )
  assert(
    rendered(`not-${renderer.providerId}`) === decode(renderer.render(fixture.input).body),
    `options for another provider changed the request. A renderer must read only providerOptions.${renderer.providerId}`,
  )
  let own: string
  try {
    own = rendered(renderer.providerId)
  } catch (error) {
    if (error instanceof AssemblyError) return
    throw error
  }
  assert(
    own.includes(PROBE),
    `the request left out an option under providerOptions.${renderer.providerId}. A renderer must send it, or throw an AssemblyError`,
  )
}

function isolatedRender(
  renderer: Renderer,
  fixture: ProviderFixture,
  seed: 0 | 1,
): ProviderRequest {
  const saved = {
    now: Date.now,
    date: globalThis.Date,
    random: Math.random,
    performanceNow: performance.now.bind(performance),
    randomUUID: crypto.randomUUID.bind(crypto),
    fetch: globalThis.fetch,
    env: process.env,
  }
  const at = seed === 0 ? 0 : 4_102_444_800_000
  const RealDate = saved.date
  // A Date that always reads the chosen instant, so a renderer that stamps
  // the time writes a different value under each seed.
  class FixedDate extends RealDate {
    constructor(...args: [] | [string | number | Date]) {
      if (args.length === 0) super(at)
      else super(args[0])
    }
    static override now(): number {
      return at
    }
  }
  const refuse = (what: string) => (): never => {
    throw new ProviderConformanceError(`the renderer ${what}. A renderer must be pure`)
  }
  try {
    // FixedDate extends Date and keeps every static, so it stands in for the constructor.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    globalThis.Date = FixedDate as DateConstructor
    Math.random = () => (seed === 0 ? 0.125 : 0.875)
    performance.now = () => at
    crypto.randomUUID = () =>
      seed === 0 ? '00000000-0000-4000-8000-000000000000' : 'ffffffff-ffff-4fff-bfff-ffffffffffff'
    globalThis.fetch = refuse('called fetch')
    process.env = new Proxy(
      {},
      {
        get: refuse('read the environment'),
        has: refuse('read the environment'),
        ownKeys: refuse('read the environment'),
      },
    )
    return renderer.render(fixture.input)
  } finally {
    process.env = saved.env
    globalThis.fetch = saved.fetch
    crypto.randomUUID = saved.randomUUID
    performance.now = saved.performanceNow
    Math.random = saved.random
    globalThis.Date = saved.date
  }
}

// ----------------------------------------------------------------- adapter

/** What one `send` did, watched from outside. */
interface Watched {
  readonly deltas: ModelDelta[]
  readonly retries: ModelRetryNotice[]
  /** The deltas of the attempt that ran last. A retry starts a new list. */
  readonly lastAttemptDeltas: () => readonly ModelDelta[]
  /** For each request, how many deltas had arrived before it started. */
  readonly attemptStarts: readonly number[]
}

function watch(script: ReturnType<typeof scriptedHarness>): Watched & {
  onDelta: (delta: ModelDelta) => void
  onRetry: (retry: ModelRetryNotice) => void
} {
  const deltas: ModelDelta[] = []
  const retries: ModelRetryNotice[] = []
  const attemptStarts: number[] = []
  let attemptStart = 0
  script.onRequest = () => {
    attemptStart = deltas.length
    attemptStarts.push(deltas.length)
  }
  return {
    deltas,
    retries,
    attemptStarts,
    lastAttemptDeltas: () => deltas.slice(attemptStart),
    onDelta: (delta) => {
      deltas.push(delta)
    },
    onRetry: (retry) => {
      retries.push(retry)
    },
  }
}

const joinDeltas = (deltas: readonly ModelDelta[], kind: ModelDelta['kind'], id?: string) =>
  deltas
    .filter((d) => d.kind === kind && (id === undefined || d.toolCallId === id))
    .map((d) => d.text)
    .join('')

/**
 * The adapter turns the recorded response into the expected answer, and its
 * deltas, timing and usage agree with that answer.
 */
export async function checkResponse(
  factory: ProviderFactory,
  fixture: ProviderFixture,
): Promise<void> {
  const script = scriptedHarness([fixture.response])
  const { renderer, adapter } = factory(script.harness)
  const request = renderer.render(fixture.input)
  const seen = watch(script)
  const response = await adapter.send(request, { onDelta: seen.onDelta, onRetry: seen.onRetry })
  const { expected } = fixture

  assert(
    script.sent.length === 1,
    `one recorded response took ${String(script.sent.length)} requests`,
  )
  checkSentBody(request.body, script.sent[0]?.body ?? new Uint8Array())

  const text = joinedText(response.parts)
  assert(text === expected.text, `the answer reads ${show(text)}, expected ${show(expected.text)}`)
  const streamed = joinDeltas(seen.deltas, 'output')
  assert(
    streamed === text,
    `the output deltas join to ${show(streamed)}, and the answer reads ${show(text)}. Every piece of output must arrive as a delta, in order`,
  )
  assert(
    response.deltaCount === seen.deltas.length,
    `deltaCount says ${String(response.deltaCount)} and onDelta was called ${String(seen.deltas.length)} times`,
  )

  const calls = response.toolCalls ?? []
  const wanted = expected.toolCalls ?? []
  assert(
    isDeepStrictEqual(
      calls.map((c) => ({ name: c.name, arguments: textOf(c.arguments) })),
      wanted,
    ),
    `the tool calls are ${show(calls.map((c) => ({ name: c.name, arguments: textOf(c.arguments) })))}, expected ${show(wanted)}`,
  )
  for (const call of calls) {
    const args = textOf(call.arguments)
    const streamedArgs = joinDeltas(seen.deltas, 'tool-arguments', call.toolCallId)
    // A call with no arguments may stream nothing and still read `{}`.
    assert(
      streamedArgs === args || (streamedArgs === '' && args === '{}'),
      `the argument deltas for ${call.name} join to ${show(streamedArgs)}, and the call's arguments are ${show(args)}`,
    )
  }
  assert(
    new Set(calls.map((c) => c.toolCallId)).size === calls.length,
    'two tool calls share one toolCallId',
  )
  for (const delta of seen.deltas) {
    assert(
      (delta.kind === 'tool-arguments') === (delta.toolCallId !== undefined),
      `a ${delta.kind} delta ${delta.toolCallId === undefined ? 'lacks' : 'carries'} a toolCallId; only tool-arguments deltas carry one`,
    )
  }

  assert(
    response.stopReason === expected.stopReason,
    `stopReason is "${response.stopReason}", expected "${expected.stopReason}"`,
  )
  checkUsageShape(response.usage.normalized)
  assert(
    isDeepStrictEqual(response.usage.normalized, expected.usage),
    `usage is ${show(response.usage.normalized)}, expected ${show(expected.usage)}`,
  )

  const reasoned = response.reasoning !== undefined
  assert(
    reasoned === (expected.reasoning === true),
    reasoned
      ? 'the response carries reasoning the fixture does not expect'
      : 'the response lost the reasoning the fixture expects',
  )
  if (response.reasoning !== undefined) {
    assert(
      response.reasoning.provider === adapter.providerId,
      `reasoning is labelled "${response.reasoning.provider}" and the adapter is "${adapter.providerId}"`,
    )
  }

  checkTiming(response, seen.deltas.length)
}

/**
 * What left over the wire holds what the renderer wrote. A JSON body may gain
 * keys the adapter adds for transport, such as a streaming switch, and must
 * keep every rendered key's value. Any other body must go out byte for byte.
 */
function checkSentBody(rendered: Uint8Array, sent: Uint8Array): void {
  const renderedText = decode(rendered)
  const sentText = decode(sent)
  const renderedJson = parseObject(renderedText)
  const sentJson = parseObject(sentText)
  if (renderedJson === undefined || sentJson === undefined) {
    assert(
      renderedText === sentText,
      'the adapter sent different bytes from the ones the renderer wrote, so the record no longer shows what the model was sent',
    )
    return
  }
  for (const [key, value] of Object.entries(renderedJson)) {
    assert(
      isDeepStrictEqual(sentJson[key], value),
      `the adapter sent "${key}" as ${show(sentJson[key])}, and the renderer wrote ${show(value)}. The record must show what the model was sent`,
    )
  }
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    // A parsed JSON object, which is exactly this record type.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return parsed as Record<string, unknown>
  } catch {
    return undefined
  }
}

/** Every count is a whole number, and the reasoning share fits inside the output. */
export function checkUsageShape(usage: NormalizedUsage): void {
  const counts: Record<string, number | undefined> = {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    reasoningTokens: usage.reasoningTokens,
  }
  for (const [name, count] of Object.entries(counts)) {
    if (count === undefined) continue
    assert(
      Number.isInteger(count) && count >= 0,
      `${name} is ${String(count)}, not a whole number of tokens`,
    )
  }
  assert(
    (usage.reasoningTokens ?? 0) <= usage.outputTokens,
    `reasoningTokens (${String(usage.reasoningTokens)}) is more than outputTokens (${String(usage.outputTokens)}), and it is a part of them`,
  )
}

function checkTiming(response: PartialResponse, deltas: number): void {
  const { firstTokenAt, lastTokenAt } = response
  if (deltas === 0) return
  assert(firstTokenAt !== undefined, 'output streamed and firstTokenAt is missing')
  assert(lastTokenAt !== undefined, 'output streamed and lastTokenAt is missing')
  assert(
    firstTokenAt <= lastTokenAt,
    `firstTokenAt (${String(firstTokenAt)}) is after lastTokenAt (${String(lastTokenAt)})`,
  )
}

/** `send` finishes even when `onDelta` never does, because the adapter does not wait on it. */
export async function checkDeltasNotAwaited(
  factory: ProviderFactory,
  fixture: ProviderFixture,
): Promise<void> {
  const script = scriptedHarness([fixture.response])
  const { renderer, adapter } = factory(script.harness)
  const request = renderer.render(fixture.input)
  // Typed as returning nothing, and returning a promise that never settles.
  // An adapter that awaits it hangs, and the timeout below says why.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point is a callback that breaks its type
  const onDelta = (() => new Promise<never>(() => undefined)) as unknown as (
    delta: ModelDelta,
  ) => void
  const timeout = new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 2_000).unref())
  const outcome = await Promise.race([adapter.send(request, { onDelta }), timeout])
  assert(
    outcome !== 'hung',
    'send waited on onDelta. Deltas are reported, never awaited, so a slow consumer cannot skew timing',
  )
}

/**
 * A stream that breaks part-way fails with a `ModelStreamError` that carries
 * what had arrived: a start of the answer's text, start of each call's
 * arguments, and a `deltaCount` that matches the deltas reported.
 */
export async function checkBrokenStream(
  factory: ProviderFactory,
  fixture: ProviderFixture,
  fraction: number,
): Promise<void> {
  const cut = Math.max(
    1,
    Math.floor(new TextEncoder().encode(fixture.response.body).length * fraction),
  )
  const script = scriptedHarness([{ ...fixture.response, breakAfter: cut }])
  const { renderer, adapter } = factory(script.harness)
  const request = renderer.render(fixture.input)
  const seen = watch(script)
  const error = await failure(
    adapter.send(request, { onDelta: seen.onDelta, onRetry: seen.onRetry }),
  )
  assert(
    error instanceof ModelStreamError,
    `a stream cut after ${String(cut)} bytes threw ${describe(error)}, not a ModelStreamError carrying what arrived`,
  )
  checkPartial(error.partial, fixture, seen.lastAttemptDeltas())
  // A retry may start over only when nothing had arrived yet. Once output has
  // reached the caller, a second answer behind it is not the same request.
  assert(
    seen.attemptStarts.every((deltasBefore, attempt) => attempt === 0 || deltasBefore === 0),
    'the adapter sent the request again after output had already streamed',
  )
  assert(
    script.sent.length === seen.retries.length + 1,
    `the adapter sent ${String(script.sent.length)} requests and reported ${String(seen.retries.length)} retries`,
  )
}

/** The partial on a failure is a true start of the answer. */
function checkPartial(
  partial: PartialResponse,
  fixture: ProviderFixture,
  deltas: readonly ModelDelta[],
): void {
  const text = joinedText(partial.parts)
  assert(
    fixture.expected.text.startsWith(text),
    `the partial text ${show(text)} is not a start of the answer ${show(fixture.expected.text)}`,
  )
  assert(
    joinDeltas(deltas, 'output') === text,
    `the partial text ${show(text)} is not what the output deltas reported (${show(joinDeltas(deltas, 'output'))})`,
  )
  assert(
    partial.deltaCount === deltas.length,
    `the partial's deltaCount is ${String(partial.deltaCount)} and onDelta was called ${String(deltas.length)} times in that attempt`,
  )
  const wanted = fixture.expected.toolCalls ?? []
  for (const call of partial.toolCalls ?? []) {
    const args = textOf(call.arguments)
    assert(
      wanted.some((w) => w.name === call.name && w.arguments.startsWith(args)),
      `the partial holds a call to ${call.name} with arguments ${show(args)}, which start no expected call`,
    )
  }
  if (partial.usage !== undefined) checkUsageShape(partial.usage.normalized)
  checkTiming(partial, deltas.length)
}

/**
 * A rate limit followed by an answer: one retry, reported before the wait,
 * waiting as long as `retry-after` asked.
 */
export async function checkRetryAfter(
  factory: ProviderFactory,
  fixture: ProviderFixture,
  errors: ErrorBodies,
): Promise<void> {
  const script = scriptedHarness([
    errorResponse(429, errors, { 'retry-after': '2' }),
    fixture.response,
  ])
  const { renderer, adapter } = factory(script.harness)
  const seen = watch(script)
  const order: string[] = []
  script.onSleep = () => order.push(`sleep after ${String(seen.retries.length)} notices`)
  const response = await adapter.send(renderer.render(fixture.input), {
    onDelta: seen.onDelta,
    onRetry: seen.onRetry,
  })
  assert(
    joinedText(response.parts) === fixture.expected.text,
    'the answer after a retry is not the recorded answer',
  )
  assert(
    script.sent.length === 2,
    `a 429 then an answer took ${String(script.sent.length)} requests, not 2`,
  )
  assert(
    seen.retries.length === 1,
    `onRetry was called ${String(seen.retries.length)} times for one retry`,
  )
  const [notice] = seen.retries
  assert(notice !== undefined, 'unreachable')
  assert(
    notice.attempt === 1,
    `the notice names attempt ${String(notice.attempt)}; the one that failed was 1`,
  )
  assert(notice.status === 429, `the notice's status is ${String(notice.status)}, expected 429`)
  assert(notice.code !== '', 'the notice needs a code')
  assert(
    notice.retryAfterMs === 2_000,
    `retry-after: 2 should read as 2000 ms, and the notice says ${String(notice.retryAfterMs)}`,
  )
  assert(
    notice.delayMs === 2_000,
    `the adapter planned to wait ${String(notice.delayMs)} ms, and the provider asked for 2000`,
  )
  assert(
    isDeepStrictEqual(script.waits, [2_000]),
    `the adapter waited ${show(script.waits)}; it should wait once, for 2000 ms, through the sleep it was given`,
  )
  assert(
    isDeepStrictEqual(order, ['sleep after 1 notices']),
    'the adapter waited before it reported the retry. onRetry comes first, so the record explains the wait',
  )
}

/** A server error with no `retry-after` is retried after a wait the adapter chooses. */
export async function checkServerErrorRetried(
  factory: ProviderFactory,
  fixture: ProviderFixture,
  errors: ErrorBodies,
): Promise<void> {
  const script = scriptedHarness([errorResponse(503, errors), fixture.response])
  const { renderer, adapter } = factory(script.harness)
  const seen = watch(script)
  await adapter.send(renderer.render(fixture.input), { onRetry: seen.onRetry })
  assert(
    script.sent.length === 2,
    `a 503 then an answer took ${String(script.sent.length)} requests, not 2`,
  )
  const [notice] = seen.retries
  assert(
    seen.retries.length === 1 && notice !== undefined,
    'a 503 was retried without an onRetry notice',
  )
  assert(notice.status === 503, `the notice's status is ${String(notice.status)}, expected 503`)
  assert(notice.delayMs > 0, 'the adapter retried a 503 without waiting')
  assert(
    isDeepStrictEqual(script.waits, [notice.delayMs]),
    `the notice says ${String(notice.delayMs)} ms and the adapter waited ${show(script.waits)}`,
  )
}

/** A bad request is not retried, and the error says another try would not help. */
export async function checkBadRequest(
  factory: ProviderFactory,
  fixture: ProviderFixture,
  errors: ErrorBodies,
): Promise<void> {
  const script = scriptedHarness([errorResponse(400, errors)])
  const { renderer, adapter } = factory(script.harness)
  const seen = watch(script)
  const error = await failure(
    adapter.send(renderer.render(fixture.input), { onRetry: seen.onRetry }),
  )
  assert(
    error instanceof ModelStreamError,
    `a 400 threw ${describe(error)}, not a ModelStreamError`,
  )
  assert(!error.retriable, 'a 400 is marked retriable')
  assert(error.code !== '', 'the error needs a code')
  assert(script.sent.length === 1, `a 400 was sent ${String(script.sent.length)} times`)
  assert(seen.retries.length === 0, 'a 400 produced a retry notice')
  assert(
    error.partial.deltaCount === 0 && error.partial.parts.length === 0,
    'a 400 carries a partial answer',
  )
}

/** A signal aborted before the call stops it with a `ModelStreamError` and no retry. */
export async function checkAbortBefore(
  factory: ProviderFactory,
  fixture: ProviderFixture,
): Promise<void> {
  const script = scriptedHarness([fixture.response])
  const { renderer, adapter } = factory(script.harness)
  const seen = watch(script)
  const controller = new AbortController()
  controller.abort()
  const error = await failure(
    adapter.send(renderer.render(fixture.input), {
      signal: controller.signal,
      onRetry: seen.onRetry,
    }),
  )
  assert(
    error instanceof ModelStreamError,
    `an aborted call threw ${describe(error)}, not a ModelStreamError`,
  )
  assert(!error.retriable, 'an aborted call is marked retriable')
  assert(seen.retries.length === 0, 'an aborted call was retried')
}

/** A signal aborted during the wait before a retry ends the call there. */
export async function checkAbortWhileWaiting(
  factory: ProviderFactory,
  fixture: ProviderFixture,
  errors: ErrorBodies,
): Promise<void> {
  const script = scriptedHarness([errorResponse(503, errors), fixture.response])
  const { renderer, adapter } = factory(script.harness)
  const controller = new AbortController()
  script.onSleep = () => {
    controller.abort()
  }
  const error = await failure(
    adapter.send(renderer.render(fixture.input), { signal: controller.signal }),
  )
  assert(error instanceof ModelStreamError, `a call aborted while waiting threw ${describe(error)}`)
  assert(!error.retriable, 'a call aborted while waiting is marked retriable')
  assert(
    script.sent.length === 1,
    `the adapter sent ${String(script.sent.length)} requests after the caller aborted`,
  )
}

/** A signal aborted part-way through the stream ends it with what had arrived. */
export async function checkAbortMidStream(
  factory: ProviderFactory,
  fixture: ProviderFixture,
): Promise<void> {
  const script = scriptedHarness([fixture.response])
  const { renderer, adapter } = factory(script.harness)
  const seen = watch(script)
  const controller = new AbortController()
  const onDelta = (delta: ModelDelta) => {
    seen.onDelta(delta)
    controller.abort()
  }
  const error = await failure(
    adapter.send(renderer.render(fixture.input), {
      signal: controller.signal,
      onDelta,
      onRetry: seen.onRetry,
    }),
  )
  assert(error instanceof ModelStreamError, `a call aborted mid-stream threw ${describe(error)}`)
  assert(!error.retriable, 'a call aborted mid-stream is marked retriable')
  assert(script.sent.length === 1, 'a call aborted mid-stream was sent again')
  checkPartial(error.partial, fixture, seen.deltas)
}

/** The fixtures between them stream text and a tool call, so every check has something to hold. */
export function checkFixtureCoverage(fixtures: readonly ProviderFixture[]): void {
  assert(
    fixtures.some((f) => f.expected.text !== '' && f.response.status === 200),
    'the fixtures need one answer that streams text',
  )
  assert(
    fixtures.some((f) => (f.expected.toolCalls?.length ?? 0) > 0),
    'the fixtures need one answer that calls a tool',
  )
  const names = fixtures.map((f) => f.name)
  assert(new Set(names).size === names.length, `two fixtures share a name: ${show(names)}`)
}

/** The fixture that streams the most output deltas, for the cases that need a stream. */
export function streamingFixture(fixtures: readonly ProviderFixture[]): ProviderFixture {
  const textual = fixtures.filter((f) => f.expected.text !== '')
  const chosen = textual.toSorted((a, b) => b.expected.text.length - a.expected.text.length)[0]
  if (chosen === undefined)
    throw new ProviderConformanceError('the fixtures need one answer that streams text')
  return chosen
}

/** Whatever `promise` rejected with, or a conformance error when it did not reject. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new ProviderConformanceError('the call succeeded, and it should have failed')
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : show(error)
}
