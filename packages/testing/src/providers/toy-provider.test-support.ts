/**
 * A made-up provider for testing the provider kit itself.
 *
 * It speaks an invented API: a JSON request, and an answer streamed as one
 * JSON object per line. `flaws` switches on one broken behaviour at a time,
 * so each of the kit's checks can be shown to catch the fault it exists for.
 */

import { toolCallId as toToolCallId, type ToolCallId } from '@rharvey/whorl/events'
import {
  inlineText,
  type ModelProvider,
  type ModelResponse,
  type PartialResponse,
  type RenderInput,
  type StopReason,
} from '@rharvey/whorl/run'
import { addProviderOptions, AssemblyError, ModelStreamError } from '@rharvey/whorl/run/advanced'
import type { ProviderFixture, ProviderHarness } from './fixture.js'

/** One broken behaviour each. A provider with none of them passes the kit. */
export interface Flaws {
  /** Stamps the time into the request. */
  readonly clockInRequest?: boolean
  /** Reads an environment variable while rendering. */
  readonly readsEnvironment?: boolean
  /** Writes a different version on the request from the renderer's own. */
  readonly wrongRequestVersion?: boolean
  /** The adapter calls itself another provider. */
  readonly otherAdapterId?: boolean
  /** Drops the `temperature` key on the way out. */
  readonly rewritesBody?: boolean
  /** Leaves cached tokens inside `inputTokens`. */
  readonly overlappingUsage?: boolean
  /** Throws a plain error on a broken stream, losing what arrived. */
  readonly losesPartial?: boolean
  /** Sends the request again after output had streamed. */
  readonly retriesAfterOutput?: boolean
  /** Awaits each `onDelta`. */
  readonly awaitsDeltas?: boolean
  /** Ignores `retry-after` and waits its own fixed time. */
  readonly ignoresRetryAfter?: boolean
  /** Waits before it reports the retry. */
  readonly reportsRetryLate?: boolean
  /** Retries a 400. */
  readonly retriesBadRequest?: boolean
  /** Skips the output deltas for the last piece of text. */
  readonly dropsLastDelta?: boolean
  /** Drops the step's provider options without a word. */
  readonly dropsOptions?: boolean
  /** Sends every provider's options, not only its own. */
  readonly sendsAllOptions?: boolean
  /** Refuses any option, as a renderer that takes none should. */
  readonly refusesOptions?: boolean
  /** Reports a deltaCount one higher than the deltas it sent. */
  readonly miscountsDeltas?: boolean
}

export const TOY_ID = 'toy'
const VERSION = 'toy/v1@1'

interface Line {
  readonly type: 'text' | 'call' | 'args' | 'done'
  readonly text?: string
  readonly id?: string
  readonly name?: string
  readonly stop?: string
  readonly usage?: { readonly input: number; readonly output: number; readonly cached: number }
}

function addOptions(body: Record<string, unknown>, input: RenderInput, flaws: Flaws): void {
  const { providerOptions } = input.modelSettings
  if (flaws.dropsOptions === true) return
  if (flaws.sendsAllOptions === true) {
    for (const options of Object.values(providerOptions ?? {})) Object.assign(body, options)
    return
  }
  if (flaws.refusesOptions === true && providerOptions?.[TOY_ID] !== undefined) {
    throw new AssemblyError('provider-option-reserved', 'the toy takes no options')
  }
  addProviderOptions(body, TOY_ID, input.modelSettings, { model: 'use model' })
}

export function toyProvider(harness: ProviderHarness, flaws: Flaws = {}): ModelProvider {
  return {
    renderer: {
      providerId: TOY_ID,
      version: VERSION,
      render(input: RenderInput) {
        if (flaws.readsEnvironment === true) void process.env['TOY_REGION']
        const body = {
          model: input.model,
          max_tokens: input.modelSettings.maxOutputTokens,
          ...(input.modelSettings.temperature === undefined
            ? {}
            : { temperature: input.modelSettings.temperature }),
          messages: input.blocks.map((block) => ({
            role: block.role,
            text: block.parts.map((part) => ('text' in part ? part.text : '')).join(''),
          })),
          ...(input.tools.length === 0 ? {} : { tools: input.tools.map((tool) => tool.name) }),
          ...(flaws.clockInRequest === true ? { sent_at: Date.now() } : {}),
        }
        addOptions(body, input, flaws)
        return {
          providerId: TOY_ID,
          model: input.model,
          rendererVersion: flaws.wrongRequestVersion === true ? 'toy/v1@0' : VERSION,
          body: new TextEncoder().encode(JSON.stringify(body)),
          modelSettings: input.modelSettings,
        }
      },
    },
    adapter: {
      providerId: flaws.otherAdapterId === true ? 'toy-2' : TOY_ID,
      async send(request, options) {
        // The renderer above wrote this body as a JSON object.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const sent = JSON.parse(new TextDecoder().decode(request.body)) as Record<string, unknown>
        if (flaws.rewritesBody === true) delete sent['temperature']
        const payload = JSON.stringify({ ...sent, stream: true })

        for (let attempt = 1; ; attempt += 1) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- attempts run one after another
          const outcome = await attemptOnce(harness, payload, options, flaws)
          if (outcome.ok) return outcome.response
          const { partial, status, retryAfter, sawOutput } = outcome
          const retriable =
            status === undefined ||
            status === 429 ||
            status >= 500 ||
            (flaws.retriesBadRequest === true && status === 400)
          const aborted = options.signal?.aborted === true
          if (
            aborted ||
            !retriable ||
            attempt > 2 ||
            (sawOutput && flaws.retriesAfterOutput !== true)
          ) {
            if (flaws.losesPartial === true && status === undefined) throw new Error('stream broke')
            throw new ModelStreamError(
              aborted
                ? 'cancelled'
                : status === undefined
                  ? 'stream-broken'
                  : `http-${String(status)}`,
              'the toy call failed',
              partial,
              { retriable: !aborted && retriable },
            )
          }
          const asked =
            retryAfter === undefined || flaws.ignoresRetryAfter === true
              ? undefined
              : retryAfter * 1000
          const delayMs = asked ?? 100 * attempt
          const notice = {
            attempt,
            code: status === undefined ? 'stream-broken' : `http-${String(status)}`,
            message: 'retrying',
            ...(status === undefined ? {} : { status }),
            ...(asked === undefined ? {} : { retryAfterMs: asked }),
            delayMs,
          }
          if (flaws.reportsRetryLate !== true) options.onRetry?.(notice)
          // oxlint-disable-next-line eslint/no-await-in-loop -- the wait is the point
          await harness.sleep(delayMs, options.signal)
          if (flaws.reportsRetryLate === true) options.onRetry?.(notice)
          if (isAborted(options.signal)) {
            throw new ModelStreamError('cancelled', 'aborted while waiting', partial)
          }
        }
      },
    },
  }
}

type Outcome =
  | { readonly ok: true; readonly response: ModelResponse }
  | {
      readonly ok: false
      readonly partial: PartialResponse
      readonly status?: number
      readonly retryAfter?: number
      readonly sawOutput: boolean
    }

async function attemptOnce(
  harness: ProviderHarness,
  payload: string,
  options: Parameters<ModelProvider['adapter']['send']>[1],
  flaws: Flaws,
): Promise<Outcome> {
  const text: string[] = []
  const calls = new Map<string, { id: ToolCallId; name: string; json: string[] }>()
  let deltaCount = 0
  let firstTokenAt: number | undefined
  let lastTokenAt: number | undefined
  const partial = (): PartialResponse => ({
    parts: text.length === 0 ? [] : [inlineText(text.join(''), ['model-output'])],
    deltaCount: flaws.miscountsDeltas === true ? deltaCount + 1 : deltaCount,
    ...(calls.size === 0
      ? {}
      : {
          toolCalls: [...calls.values()].map((call) => ({
            toolCallId: call.id,
            name: call.name,
            arguments: inlineText(call.json.join(''), ['tool-io'], 'application/json'),
          })),
        }),
    ...(firstTokenAt === undefined ? {} : { firstTokenAt }),
    ...(lastTokenAt === undefined ? {} : { lastTokenAt }),
  })
  const report = async (delta: Parameters<NonNullable<typeof options.onDelta>>[0]) => {
    deltaCount += 1
    firstTokenAt ??= harness.now()
    lastTokenAt = harness.now()
    const returned: unknown = options.onDelta?.(delta)
    if (flaws.awaitsDeltas === true) await returned
  }

  let response: Response
  try {
    response = await harness.fetch('https://toy.example/v1/generate', {
      method: 'POST',
      body: payload,
      headers: { 'content-type': 'application/json' },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
  } catch {
    return { ok: false, partial: partial(), sawOutput: false }
  }
  if (response.status !== 200) {
    const header = response.headers.get('retry-after')
    return {
      ok: false,
      partial: partial(),
      status: response.status,
      ...(header === null ? {} : { retryAfter: Number(header) }),
      sawOutput: false,
    }
  }

  let buffered = ''
  let done: Line | undefined
  try {
    const decoder = new TextDecoder()
    for await (const chunk of response.body ?? []) {
      buffered += decoder.decode(chunk, { stream: true })
      const lines = buffered.split('\n')
      buffered = lines.pop() ?? ''
      for (const raw of lines) {
        if (raw === '') continue
        // The toy API writes one Line per row of its stream.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const line = JSON.parse(raw) as Line
        if (line.type === 'text' && line.text !== undefined) {
          text.push(line.text)
          if (!(flaws.dropsLastDelta === true && line.text.endsWith('.'))) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- deltas go out in order
            await report({ kind: 'output', text: line.text })
          }
        } else if (line.type === 'call' && line.id !== undefined && line.name !== undefined) {
          calls.set(line.id, { id: toToolCallId(line.id), name: line.name, json: [] })
        } else if (line.type === 'args' && line.id !== undefined && line.text !== undefined) {
          const call = calls.get(line.id)
          if (call === undefined) continue
          call.json.push(line.text)
          // oxlint-disable-next-line eslint/no-await-in-loop -- deltas go out in order
          await report({ kind: 'tool-arguments', text: line.text, toolCallId: call.id })
        } else if (line.type === 'done') {
          done = line
        }
      }
    }
  } catch {
    return { ok: false, partial: partial(), sawOutput: deltaCount > 0 }
  }
  if (done?.usage === undefined) return { ok: false, partial: partial(), sawOutput: deltaCount > 0 }
  const { input, output, cached } = done.usage
  return {
    ok: true,
    response: {
      ...partial(),
      stopReason: stopReason(done.stop),
      usage: {
        normalized: {
          inputTokens: flaws.overlappingUsage === true ? input : input - cached,
          outputTokens: output,
          ...(cached === 0 ? {} : { cacheReadTokens: cached }),
        },
        provider: done.usage,
      },
    },
  }
}

// A function, so the check after an await is not narrowed by the one before it.
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function stopReason(stop: string | undefined): StopReason {
  switch (stop) {
    case 'end':
      return 'end'
    case 'tool':
      return 'tool-use'
    case 'length':
      return 'max-tokens'
    default:
      return 'other'
  }
}

const ndjson = (lines: readonly Line[]) => lines.map((line) => `${JSON.stringify(line)}\n`).join('')

const TEXT_INPUT: RenderInput = {
  model: 'toy-large',
  blocks: [
    { role: 'system', parts: [{ kind: 'text', text: 'You keep notes.' }] },
    { role: 'user', parts: [{ kind: 'text', text: 'Summarize my day.' }] },
  ],
  modelSettings: { maxOutputTokens: 200, temperature: 0.5 },
  tools: [],
}

const TOOL_INPUT: RenderInput = {
  model: 'toy-large',
  blocks: [{ role: 'user', parts: [{ kind: 'text', text: 'Save a note that says milk.' }] }],
  modelSettings: { maxOutputTokens: 200 },
  tools: [{ name: 'save_note', description: 'Saves a note.', inputSchema: { type: 'object' } }],
}

/** Two fixtures in the toy's format: one streams text, one calls a tool. */
export function toyFixtures(): ProviderFixture[] {
  const render = (input: RenderInput) =>
    new TextDecoder().decode(toyProvider(noHarness).renderer.render(input).body)
  return [
    {
      name: 'text',
      input: TEXT_INPUT,
      request: render(TEXT_INPUT),
      response: {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
        body: ndjson([
          { type: 'text', text: 'You met Ana at nine, ' },
          { type: 'text', text: 'wrote the report — all of it, ' },
          { type: 'text', text: 'and bought café au lait.' },
          { type: 'done', stop: 'end', usage: { input: 40, output: 18, cached: 30 } },
        ]),
      },
      expected: {
        text: 'You met Ana at nine, wrote the report — all of it, and bought café au lait.',
        stopReason: 'end',
        usage: { inputTokens: 10, outputTokens: 18, cacheReadTokens: 30 },
      },
    },
    {
      name: 'tool-call',
      input: TOOL_INPUT,
      request: render(TOOL_INPUT),
      response: {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
        body: ndjson([
          { type: 'call', id: 'call_1', name: 'save_note' },
          { type: 'args', id: 'call_1', text: '{"text":' },
          { type: 'args', id: 'call_1', text: '"milk"}' },
          { type: 'done', stop: 'tool', usage: { input: 25, output: 9, cached: 0 } },
        ]),
      },
      expected: {
        text: '',
        toolCalls: [{ name: 'save_note', arguments: '{"text":"milk"}' }],
        stopReason: 'tool-use',
        usage: { inputTokens: 25, outputTokens: 9 },
      },
    },
  ]
}

const noHarness: ProviderHarness = {
  fetch: () => Promise.reject(new Error('rendering only')),
  sleep: () => Promise.resolve(),
  now: () => 0,
  random: () => 0,
}
