/**
 * A scripted model for testing an agent without an API key.
 *
 * `scriptedModel` returns a renderer and an adapter that stand in for a real
 * provider. The renderer writes each request as plain JSON, and the adapter
 * answers each step from a script: fixed text, tool calls, or a function that
 * reads the request and decides.
 *
 * ```ts
 * import { scriptedModel } from './testing.js'
 *
 * const model = scriptedModel([
 *   { calls: [{ name: 'get_forecast', arguments: { city: 'Lisbon' } }] },
 *   { text: 'Sunny in Lisbon.' },
 * ])
 * ```
 *
 * @packageDocumentation
 */

import { toolCallId } from '../events/index.js'
import { inlineText } from './content.js'
import { fakeModel, type FakeModel, type FakeScript } from './fake-model.js'
import type { ModelAdapter, ModelResponse, SendOptions } from './model.js'
import type {
  BlockRole,
  ProviderRequest,
  RenderedMedia,
  RenderedPart,
  RenderInput,
  Renderer,
} from './render.js'

/**
 * The provider id the scripted renderer and adapter both carry.
 *
 * @stable
 */
export const SCRIPTED_PROVIDER_ID = 'scripted'

/**
 * The scripted renderer's version, recorded on every request it renders.
 */
const SCRIPTED_RENDERER_VERSION = 'scripted/json@1'

/**
 * One block of a scripted request, as the script sees it.
 *
 * @stable
 */
export interface ScriptedMessage {
  readonly role: BlockRole
  /**
   * The block's parts as one string. Text and slot content appear as they are,
   * a tool call as `name(arguments)`, and a tool result as its content.
   */
  readonly text: string
}

/**
 * What a script function is told about the request it answers.
 *
 * @stable
 */
export interface ScriptedRequest {
  /** Which call this is in the model's life, counting from 0. */
  readonly call: number
  readonly model: string
  /** Every block of the request, in order. The last one is usually what to answer. */
  readonly messages: readonly ScriptedMessage[]
  /** The names of the tools the request offers. */
  readonly tools: readonly string[]
}

/**
 * A tool call a script asks for.
 *
 * @stable
 */
export interface ScriptedCall {
  readonly name: string
  /** Sent to the tool as JSON. */
  readonly arguments: Readonly<Record<string, unknown>>
}

/**
 * One answer from the scripted model.
 *
 * @stable
 */
export interface ScriptedAnswer {
  /** The reply text. Defaults to `hi there` when the answer asks for no calls. */
  readonly text?: string
  /** Tool calls to ask for. An answer with calls makes the run take another step. */
  readonly calls?: readonly ScriptedCall[]
}

/**
 * One step of a script: a fixed answer, or a function that reads the request and answers.
 *
 * @stable
 */
export type ScriptStep = ScriptedAnswer | ((request: ScriptedRequest) => ScriptedAnswer)

/**
 * A renderer and an adapter that answer from a script, plus every request sent.
 *
 * @stable
 */
export interface ScriptedModel {
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  /** Every request the adapter was sent, in order, as the script saw it. */
  readonly requests: readonly ScriptedRequest[]
}

/** A file as a short marker naming its type, name and size, since the script reads text. */
function mediaText(part: RenderedMedia): string {
  return `[${part.mediaType}${part.name === undefined ? '' : ` ${part.name}`}, ${part.bytes} bytes]`
}

function partText(part: RenderedPart): string {
  switch (part.kind) {
    case 'text':
    case 'data':
      return part.text
    case 'tool-call':
      return `${part.name}(${part.arguments})`
    case 'tool-result':
      return part.content + (part.media ?? []).map(mediaText).join('')
    case 'media':
      return mediaText(part)
    default:
      return ''
  }
}

const scriptedRenderer: Renderer = {
  providerId: SCRIPTED_PROVIDER_ID,
  version: SCRIPTED_RENDERER_VERSION,
  render(input: RenderInput): ProviderRequest {
    const messages: ScriptedMessage[] = input.blocks.map((block) => ({
      role: block.role,
      text: block.parts.map(partText).join(''),
    }))
    const tools = input.tools.map((offered) => offered.name)
    return {
      providerId: SCRIPTED_PROVIDER_ID,
      model: input.model,
      rendererVersion: SCRIPTED_RENDERER_VERSION,
      body: new TextEncoder().encode(JSON.stringify({ model: input.model, messages, tools })),
      modelSettings: input.modelSettings,
    }
  },
}

function readRequest(request: ProviderRequest, call: number): ScriptedRequest {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the scripted renderer wrote these bytes
  const body = JSON.parse(new TextDecoder().decode(request.body)) as {
    readonly messages?: readonly ScriptedMessage[]
    readonly tools?: readonly string[]
  }
  return { call, model: request.model, messages: body.messages ?? [], tools: body.tools ?? [] }
}

function toFakeScript(answer: ScriptedAnswer, call: number): FakeScript {
  const calls = answer.calls ?? []
  const text = answer.text ?? (calls.length === 0 ? 'hi there' : '')
  return {
    deltas: text === '' ? [] : [{ kind: 'output', text }],
    ...(calls.length === 0
      ? {}
      : {
          toolCalls: calls.map((each, index) => ({
            toolCallId: toolCallId(`call_${call}_${index}`),
            name: each.name,
            arguments: inlineText(JSON.stringify(each.arguments), ['tool-io'], 'application/json'),
          })),
        }),
  }
}

/**
 * A model that answers from a script, for tests and examples that need no API
 * key.
 *
 * Pass one step to answer every call the same way, or a list to answer call 0
 * with the first step, call 1 with the second, and so on. The last step
 * repeats once the list runs out. A step that is a function reads the request
 * and answers it, which suits a model that has to react to what the user said.
 *
 * The renderer and the adapter only work together: the adapter reads the JSON
 * the renderer writes.
 *
 * @stable
 */
export function scriptedModel(script: ScriptStep | readonly ScriptStep[] = {}): ScriptedModel {
  const steps: readonly ScriptStep[] = Array.isArray(script) ? script : [script]
  const requests: ScriptedRequest[] = []
  const adapter: ModelAdapter = {
    providerId: SCRIPTED_PROVIDER_ID,
    send(request: ProviderRequest, options: SendOptions): Promise<ModelResponse> {
      const call = requests.length
      const seen = readRequest(request, call)
      requests.push(seen)
      const step = steps[Math.min(call, steps.length - 1)] ?? {}
      const answer = typeof step === 'function' ? step(seen) : step
      const once: FakeModel = fakeModel(toFakeScript(answer, call))
      return once.send(request, options)
    },
  }
  return { renderer: scriptedRenderer, adapter, requests }
}
