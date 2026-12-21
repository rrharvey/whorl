/**
 * Recorded exchanges with a model provider, and how to make them.
 *
 * A fixture holds one request and the provider's answer to it, as bytes. The
 * provider kit plays the answer back through a stand-in `fetch`, so a provider
 * is checked with no key, no network and no SDK of the kit's own.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ContentPart } from '@rharvey/whorl/events'
import type {
  ModelProvider,
  ModelResponse,
  NormalizedUsage,
  RenderInput,
  StopReason,
} from '@rharvey/whorl/run'

/**
 * What the kit hands a provider in place of the network, the clock and the
 * timer.
 *
 * A provider factory builds its adapter with these. Every official SDK takes a
 * custom `fetch`, so an adapter built on one usually passes `fetch` to its
 * client and `sleep`, `now` and `random` to its retry loop.
 *
 * @stable
 */
export interface ProviderHarness {
  /** Plays back recorded responses. Pass it to the HTTP client the adapter uses. */
  readonly fetch: typeof globalThis.fetch
  /** Resolves at once and records the wait. Use it for every wait between attempts. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  /** A clock that moves forward one millisecond on each read. */
  readonly now: () => number
  /** Always 0, so a backoff with jitter waits a known time. */
  readonly random: () => number
}

/**
 * Builds a provider whose adapter talks through the harness. The kit calls it
 * once per case, so no state leaks from one case into the next.
 *
 * @stable
 */
export type ProviderFactory = (harness: ProviderHarness) => ModelProvider

/**
 * An HTTP response as the provider sent it.
 *
 * @stable
 */
export interface RecordedResponse {
  readonly status: number
  /** Only the headers the adapter needs, usually just `content-type`. */
  readonly headers?: Readonly<Record<string, string>>
  /** The whole body, as text. A streamed answer is the stream's text, start to end. */
  readonly body: string
}

/**
 * A tool call the response should come to.
 *
 * @stable
 */
export interface ExpectedToolCall {
  readonly name: string
  /** The arguments as JSON text, exactly as the model wrote them. */
  readonly arguments: string
}

/**
 * What the adapter should make of a recorded response.
 *
 * @stable
 */
export interface ExpectedResponse {
  /** The answer's text, every output part joined. Empty when the model only called tools. */
  readonly text: string
  readonly toolCalls?: readonly ExpectedToolCall[]
  readonly stopReason: StopReason
  readonly usage: NormalizedUsage
  /** Whether the response carries reasoning to send back on the next step. */
  readonly reasoning?: boolean
}

/**
 * One recorded request and answer.
 *
 * @stable
 */
export interface ProviderFixture {
  /** Names the case in the test output. Unique within a provider's fixtures. */
  readonly name: string
  /** What the renderer is given. */
  readonly input: RenderInput
  /** The exact request body the renderer must write, as text. */
  readonly request: string
  /** The provider's answer to that request. */
  readonly response: RecordedResponse
  readonly expected: ExpectedResponse
}

/**
 * Reads every `*.json` file in a folder as a fixture, sorted by file name.
 *
 * @stable
 */
export function readProviderFixtures(directory: string | URL): readonly ProviderFixture[] {
  const folder = typeof directory === 'string' ? directory : directory.pathname
  return readdirSync(folder)
    .filter((file) => file.endsWith('.json'))
    .toSorted()
    .map((file) => {
      const parsed: unknown = JSON.parse(readFileSync(join(folder, file), 'utf8'))
      return asFixture(parsed, file)
    })
}

/**
 * Writes a fixture as indented JSON with a trailing newline, the form
 * {@link readProviderFixtures} reads back.
 *
 * @stable
 */
export function writeProviderFixture(directory: string | URL, fixture: ProviderFixture): string {
  const folder = typeof directory === 'string' ? directory : directory.pathname
  const path = join(folder, `${fixture.name}.json`)
  writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`)
  return path
}

/**
 * Sends one real request and returns it as a fixture.
 *
 * The factory gets a harness whose `fetch` is the real one, wrapped to keep a
 * copy of the response. What the fixture expects is what the adapter made of
 * that response, so read a new fixture before committing it: the kit can only
 * hold an adapter to what the fixture says.
 *
 * Only `content-type` is kept from the response headers, so request ids and
 * account details stay out of the file.
 *
 * @stable
 */
export async function recordProviderFixture(
  factory: ProviderFactory,
  name: string,
  input: RenderInput,
): Promise<ProviderFixture> {
  let recorded: Promise<RecordedResponse> | undefined
  const recordingFetch: typeof globalThis.fetch = async (url, init) => {
    const response = await globalThis.fetch(url, init)
    const copy = response.clone()
    const contentType = response.headers.get('content-type')
    recorded = copy.text().then((body) => ({
      status: response.status,
      ...(contentType === null ? {} : { headers: { 'content-type': contentType } }),
      body,
    }))
    return response
  }
  const provider = factory({
    fetch: recordingFetch,
    sleep: async (ms) => {
      await new Promise((resolve) => setTimeout(resolve, ms))
    },
    now: Date.now,
    random: Math.random,
  })
  const request = provider.renderer.render(input)
  const response = await provider.adapter.send(request, {})
  if (recorded === undefined) throw new Error(`${name}: the adapter never called fetch`)
  return {
    name,
    input,
    request: new TextDecoder().decode(request.body),
    response: await recorded,
    expected: expectedOf(response),
  }
}

/**
 * What a finished response came to, in the fixture's terms.
 *
 * @internal
 */
export function expectedOf(response: ModelResponse): ExpectedResponse {
  const calls = response.toolCalls ?? []
  return {
    text: joinedText(response.parts),
    ...(calls.length === 0
      ? {}
      : {
          toolCalls: calls.map((call) => ({
            name: call.name,
            arguments: textOf(call.arguments),
          })),
        }),
    stopReason: response.stopReason,
    usage: response.usage.normalized,
    ...(response.reasoning === undefined ? {} : { reasoning: true }),
  }
}

/**
 * Every part's text, joined. An adapter returns inline parts, so a stored one is a fault.
 *
 * @internal
 */
export function joinedText(parts: readonly ContentPart[]): string {
  return parts.map(textOf).join('')
}

/**
 * One part's text. Throws on a part that is not inline.
 *
 * @internal
 */
export function textOf(part: ContentPart): string {
  if (part.kind !== 'inline') {
    throw new Error(`an adapter returns inline content, and this part is ${part.kind}`)
  }
  return part.data
}

/** A light check of a file's shape, so a typo names the file instead of failing deep in a case. */
function asFixture(value: unknown, file: string): ProviderFixture {
  const record = typeof value === 'object' && value !== null ? value : {}
  for (const key of ['name', 'input', 'request', 'response', 'expected']) {
    if (!(key in record)) throw new Error(`${file}: a provider fixture needs "${key}"`)
  }
  // The keys are there. The kit's cases check what is inside them.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return record as ProviderFixture
}
