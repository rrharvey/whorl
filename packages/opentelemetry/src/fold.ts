/**
 * Turns one run's events into spans.
 *
 * A span opens when the event that starts the work is read and closes at the
 * event that ends it, with both times taken from the events. Closing is what
 * sends a span, so the fold only says which spans are ready to close, and the
 * reader closes them. That lets a restarted reader go back to the start of a
 * run to rebuild the spans still open, without sending the finished ones again.
 */

import {
  isSpanContextValid,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Span,
  type Tracer,
} from '@opentelemetry/api'
import type { ContentPart, DurableEvent, RunId, TraceId } from '@rharvey/whorl/events'
import { decodeEvent } from '@rharvey/whorl/events/advanced'
import type { StorageDriver, StreamId } from '@rharvey/whorl/log'
import type { AsyncStreamFold } from '@rharvey/whorl/log/advanced'
import {
  CONTEXT_ASSEMBLED,
  MODEL_REQUEST_ABANDONED,
  MODEL_REQUEST_RETRIED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type ContextAssembledPayload,
  type Failure,
  type ModelRequestRetriedPayload,
  type ModelRequestStartedPayload,
  type ModelResponseCompletedPayload,
  type ModelResponseFailedPayload,
  type ModelUsage,
  type RunStartedPayload,
  type StepStartedPayload,
  type ToolCallCompletedPayload,
  type ToolCallFailedPayload,
  type ToolCallRequestedPayload,
  type ToolCallStartedPayload,
} from '@rharvey/whorl/run'
import { ERROR_TYPE, finishReason, GEN_AI, WHORL } from './conventions.js'
import { callSpanId, otelTraceId, runSpanId, type SpanIds } from './ids.js'

/** The failure code a provider's adapter gives a request somebody stopped. */
const CANCELLED = 'cancelled'
/** What the conventions call an error with no better name. */
const OTHER_ERROR = '_OTHER'

/**
 * A finished span and when it finished. Ending it sends it.
 *
 * @internal
 */
export interface ClosedSpan {
  readonly span: Span
  /** Epoch milliseconds. */
  readonly endTime: number
}

/**
 * What the fold needs to make spans.
 *
 * @internal
 */
export interface SpanFoldOptions {
  readonly tracer: Tracer
  readonly ids: SpanIds
  readonly sample: (traceId: TraceId) => boolean
  readonly revealTags: ReadonlySet<ContentPart['tags'][number]>
  readonly revealErrorMessages: boolean
}

/** What ended a span badly. A message is absent when nothing recorded one. */
interface Failed {
  readonly code: string
  readonly message?: string
}

interface OpenSpan {
  readonly span: Span
  readonly startTime: number
}

interface OpenCall extends OpenSpan {
  retries: number
  retryWaitMs: number
}

interface OpenRun extends OpenSpan {
  /** The run's span as a parent, for the calls inside it. */
  readonly context: Context
  readonly traceId: string
  /** The attributes every span of the run repeats. */
  readonly shared: Attributes
  readonly tools: Map<string, OpenSpan>
  /** The arguments of calls asked for and not started yet. Empty unless content is revealed. */
  readonly asked: Map<string, ContentPart>
  readonly models: Set<string>
  model: OpenCall | undefined
  /** What the next request asks for, off its `context.assembled`. */
  request: Attributes
  stepIndex: number | undefined
  finish: string | undefined
  inputTokens: number
  outputTokens: number
  metered: boolean
  pauses: number
}

/**
 * Builds the fold for one run's stream.
 *
 * @internal
 */
export function createSpanFold(
  stream: StreamId,
  driver: StorageDriver,
  options: SpanFoldOptions,
): AsyncStreamFold<ClosedSpan> {
  const { tracer, ids, revealTags } = options
  let run: OpenRun | undefined

  function start(
    name: string,
    kind: SpanKind,
    at: number,
    next: { readonly traceId: string; readonly spanId: string },
    attributes: Attributes,
    parent: Context,
  ): OpenSpan {
    const span = ids.use(next, () =>
      // A `Date`, because the SDK reads a small number as time since the
      // process started.
      tracer.startSpan(name, { kind, startTime: new Date(at), attributes }, parent),
    )
    const made = span.spanContext()
    // An invalid id means the provider is switched off, which is a choice.
    if (isSpanContextValid(made) && made.spanId !== next.spanId) {
      throw new Error(
        'the tracer provider does not use the SpanIds given to createOpenTelemetryReader. Pass the same object to the provider as `idGenerator`.',
      )
    }
    return { span, startTime: at }
  }

  function startCall(
    open: OpenRun,
    event: DurableEvent,
    name: string,
    kind: SpanKind,
    attributes: Attributes,
  ): OpenSpan {
    return start(
      name,
      kind,
      event.ts,
      { traceId: open.traceId, spanId: callSpanId(event.id) },
      {
        ...open.shared,
        ...(open.stepIndex === undefined ? {} : { [WHORL.step]: open.stepIndex }),
        ...traceAttribute(event.traceId, open.traceId),
        ...attributes,
      },
      open.context,
    )
  }

  async function startRun(event: DurableEvent, payload: RunStartedPayload): Promise<void> {
    if (event.runId === undefined) return
    const { parentRunId } = event
    // A sub-run belongs in its parent's trace. The two can hold different
    // trace ids, because a request that resumes a paused run brings its own.
    const root =
      parentRunId === undefined
        ? event.traceId
        : ((await rootTraceOf(driver, stream, parentRunId)) ?? event.traceId)
    if (!options.sample(root)) return

    const traceId = otelTraceId(root)
    const shared: Attributes = {
      [GEN_AI.conversation]: event.conversationId,
      [WHORL.run]: event.runId,
      ...(payload.agent === undefined ? {} : { [GEN_AI.agent]: payload.agent }),
    }
    const opened = start(
      payload.agent === undefined ? 'invoke_agent' : `invoke_agent ${payload.agent}`,
      SpanKind.INTERNAL,
      event.ts,
      { traceId, spanId: runSpanId(stream, event.runId) },
      {
        [GEN_AI.operation]: 'invoke_agent',
        ...shared,
        [WHORL.runKind]: payload.runKind,
        [WHORL.tenant]: event.tenantId,
        [WHORL.principal]: event.principal,
        ...(parentRunId === undefined ? {} : { [WHORL.parentRun]: parentRunId }),
        ...traceAttribute(event.traceId, traceId),
      },
      parentRunId === undefined ? ROOT_CONTEXT : parentContext(traceId, parentRunId, event.ts),
    )
    run = {
      ...opened,
      context: trace.setSpan(ROOT_CONTEXT, opened.span),
      traceId,
      shared,
      tools: new Map(),
      asked: new Map(),
      models: new Set(),
      model: undefined,
      request: {},
      stepIndex: undefined,
      finish: undefined,
      inputTokens: 0,
      outputTokens: 0,
      metered: false,
      pauses: 0,
    }
  }

  /**
   * The parent run's span, as a parent for a sub-run's. The span is started
   * only for the sampler's answer and never ended, so it is never sent from
   * here. The parent's own stream sends it.
   */
  function parentContext(traceId: string, parentRunId: RunId, at: number): Context {
    const parent = start(
      'invoke_agent',
      SpanKind.INTERNAL,
      at,
      { traceId, spanId: runSpanId(stream, parentRunId) },
      { [GEN_AI.operation]: 'invoke_agent' },
      ROOT_CONTEXT,
    )
    return trace.setSpanContext(ROOT_CONTEXT, parent.span.spanContext())
  }

  function startModelCall(open: OpenRun, event: DurableEvent): void {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = event.payload as ModelRequestStartedPayload
    open.models.add(payload.model)
    open.model = {
      ...startCall(open, event, `chat ${payload.model}`, SpanKind.CLIENT, {
        [GEN_AI.operation]: 'chat',
        [GEN_AI.provider]: payload.providerId,
        [GEN_AI.requestModel]: payload.model,
        ...open.request,
      }),
      retries: 0,
      retryWaitMs: 0,
    }
  }

  function endModelCall(
    open: OpenRun,
    event: DurableEvent,
    finish: string,
    seen: Partial<ModelResponseFailedPayload>,
    failure?: Failure,
  ): readonly ClosedSpan[] {
    addUsage(open, seen.usage)
    open.finish = finish
    const call = open.model
    if (call === undefined) return []
    open.model = undefined
    const waited =
      seen.firstTokenAt === undefined ? undefined : (seen.firstTokenAt - call.startTime) / 1000
    call.span.setAttributes({
      ...usageAttributes(seen.usage),
      [GEN_AI.finishReasons]: [finish],
      ...((seen.deltaCount ?? 0) > 0 ? { [GEN_AI.stream]: true } : {}),
      ...(waited === undefined || waited < 0 ? {} : { [GEN_AI.timeToFirstChunk]: waited }),
      ...(call.retries === 0
        ? {}
        : { [WHORL.retries]: call.retries, [WHORL.retryWait]: call.retryWaitMs }),
    })
    if (failure !== undefined) markFailed(call.span, failure)
    return [closed(call, event.ts)]
  }

  function startToolCall(open: OpenRun, event: DurableEvent): void {
    if (event.toolCallId === undefined) return
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = event.payload as ToolCallStartedPayload
    const asked = open.asked.get(event.toolCallId)
    open.asked.delete(event.toolCallId)
    open.tools.set(
      event.toolCallId,
      startCall(open, event, `execute_tool ${payload.name}`, SpanKind.INTERNAL, {
        [GEN_AI.operation]: 'execute_tool',
        [GEN_AI.toolName]: payload.name,
        [GEN_AI.toolType]: 'function',
        [GEN_AI.toolCallId]: event.toolCallId,
        ...reveal(GEN_AI.toolArguments, asked),
      }),
    )
  }

  /**
   * A content attribute, when every tag on the part is on the host's list. A
   * part with no tags is treated as sensitive. Only text held in the event is
   * sent, never a file or a value stored apart from it.
   */
  function reveal(name: string, part: ContentPart | undefined): Attributes {
    if (part?.kind !== 'inline' || part.tags.length === 0) return {}
    return part.tags.every((tag) => revealTags.has(tag)) ? { [name]: part.data } : {}
  }

  /**
   * Marks a span as failed. Somebody pressing stop is not a fault, so a
   * cancelled span says so in an attribute and does not count as an error.
   *
   * The message is free text with no content tags, and it can quote content: a
   * tool's own error, or the start of a reply that was not valid JSON. So only
   * the code goes out unless the host asks for the message too.
   */
  function markFailed(span: Span, { code, message }: Failed): void {
    if (code === CANCELLED) {
      span.setAttribute(WHORL.cancelled, true)
      return
    }
    span.setAttribute(ERROR_TYPE, code)
    span.setStatus({
      code: SpanStatusCode.ERROR,
      ...(options.revealErrorMessages && message !== undefined ? { message } : {}),
    })
  }

  function endRun(open: OpenRun, at: number, failure?: Failed): readonly ClosedSpan[] {
    run = undefined
    // A call still open here never recorded an outcome, such as a client-side
    // tool nobody answered. It ends with the run, for the run's reason.
    const left = [...open.tools.values(), ...(open.model === undefined ? [] : [open.model])]
    for (const { span } of left) {
      markFailed(span, { code: failure?.code ?? OTHER_ERROR })
    }
    const [model, ...others] = open.models
    open.span.setAttributes({
      ...(model === undefined || others.length > 0 ? {} : { [GEN_AI.requestModel]: model }),
      ...(open.finish === undefined ? {} : { [GEN_AI.finishReasons]: [open.finish] }),
      ...(open.metered
        ? { [GEN_AI.inputTokens]: open.inputTokens, [GEN_AI.outputTokens]: open.outputTokens }
        : {}),
      ...(open.pauses === 0 ? {} : { [WHORL.pauses]: open.pauses }),
    })
    if (failure !== undefined) markFailed(open.span, failure)
    return [...left.map((span) => closed(span, at)), closed(open, at)]
  }

  function foldOpen(open: OpenRun, event: DurableEvent): readonly ClosedSpan[] {
    switch (event.type) {
      case STEP_STARTED:
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        open.stepIndex = (event.payload as StepStartedPayload).stepIndex
        return []

      case CONTEXT_ASSEMBLED:
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        open.request = requestAttributes(event.payload as ContextAssembledPayload)
        return []

      case MODEL_REQUEST_STARTED:
        startModelCall(open, event)
        return []

      case MODEL_REQUEST_RETRIED:
        if (open.model !== undefined) {
          open.model.retries += 1
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          open.model.retryWaitMs += (event.payload as ModelRequestRetriedPayload).delayMs
        }
        return []

      case MODEL_RESPONSE_COMPLETED: {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const payload = event.payload as ModelResponseCompletedPayload
        return endModelCall(open, event, finishReason(payload.stopReason), payload)
      }

      case MODEL_RESPONSE_FAILED: {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const payload = event.payload as ModelResponseFailedPayload
        const finish = payload.code === CANCELLED ? 'interrupted' : 'error'
        return endModelCall(open, event, finish, payload, payload)
      }

      case MODEL_REQUEST_ABANDONED:
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        return endModelCall(open, event, 'error', {}, event.payload as Failure)

      case TOOL_CALL_REQUESTED:
        if (revealTags.size > 0 && event.toolCallId !== undefined) {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          open.asked.set(event.toolCallId, (event.payload as ToolCallRequestedPayload).arguments)
        }
        return []

      case TOOL_CALL_STARTED:
        startToolCall(open, event)
        return []

      case TOOL_CALL_COMPLETED: {
        const tool = takeTool(open, event)
        if (tool === undefined) return []
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const payload = event.payload as ToolCallCompletedPayload
        tool.span.setAttributes({
          [WHORL.fulfilledBy]: payload.fulfilledBy.kind,
          ...(payload.isError ? { [WHORL.toolIsError]: true } : {}),
          ...reveal(GEN_AI.toolResult, payload.result),
        })
        return [closed(tool, event.ts)]
      }

      case TOOL_CALL_FAILED: {
        const tool = takeTool(open, event)
        if (tool === undefined) return []
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const payload = event.payload as ToolCallFailedPayload
        markFailed(tool.span, payload)
        return [closed(tool, event.ts)]
      }

      case RUN_PAUSED:
        open.pauses += 1
        return []

      case RUN_COMPLETED:
        return endRun(open, event.ts)

      case RUN_FAILED:
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        return endRun(open, event.ts, event.payload as Failure)

      case RUN_CANCELLED:
        return endRun(open, event.ts, { code: CANCELLED })

      default:
        return []
    }
  }

  return {
    // From the start, whatever the checkpoint says, to rebuild the open spans.
    fromSeq: 1,
    fold(event) {
      if (event.type === RUN_STARTED) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        return startRun(event, event.payload as RunStartedPayload).then(() => [])
      }
      return run === undefined ? [] : foldOpen(run, event)
    },
  }
}

/** Follows `parentRunId` up to the run nobody started from another, for its trace id. */
async function rootTraceOf(
  driver: StorageDriver,
  stream: StreamId,
  parentRunId: RunId,
): Promise<TraceId | undefined> {
  const seen = new Set<RunId>()
  let found: TraceId | undefined
  let next: RunId | undefined = parentRunId
  while (next !== undefined && !seen.has(next)) {
    seen.add(next)
    const { tenantId, conversationId } = stream
    // oxlint-disable-next-line eslint/no-await-in-loop -- each read names the next run
    const [first] = await driver.read({ scope: 'run', tenantId, conversationId, runId: next }, 1, 1)
    const decoded = first === undefined ? undefined : decodeEvent(first.bytes)
    if (decoded?.ok !== true) return found
    found = decoded.value.traceId
    next = decoded.value.parentRunId
  }
  return found
}

function takeTool(open: OpenRun, event: DurableEvent): OpenSpan | undefined {
  if (event.toolCallId === undefined) return undefined
  const tool = open.tools.get(event.toolCallId)
  open.tools.delete(event.toolCallId)
  return tool
}

function closed(open: OpenSpan, at: number): ClosedSpan {
  // Two machines can write one run, so a clock can run backwards inside it.
  return { span: open.span, endTime: Math.max(at, open.startTime) }
}

/** Whorl's own trace id, when the span's trace id is not the same string. */
function traceAttribute(traceId: TraceId, otel: string): Attributes {
  return traceId === otel ? {} : { [WHORL.trace]: traceId }
}

function requestAttributes(assembled: ContextAssembledPayload): Attributes {
  const { modelSettings } = assembled
  return {
    [GEN_AI.maxTokens]: modelSettings.maxOutputTokens,
    ...(modelSettings.temperature === undefined
      ? {}
      : { [GEN_AI.temperature]: modelSettings.temperature }),
    ...(modelSettings.topP === undefined ? {} : { [GEN_AI.topP]: modelSettings.topP }),
    ...(modelSettings.stopSequences === undefined
      ? {}
      : { [GEN_AI.stopSequences]: [...modelSettings.stopSequences] }),
    ...(modelSettings.effort === undefined
      ? {}
      : { [GEN_AI.reasoningLevel]: modelSettings.effort }),
    ...(assembled.replySchema === undefined ? {} : { [GEN_AI.outputType]: 'json' }),
    ...(assembled.substitutions.length === 0 ? {} : { [GEN_AI.compacted]: true }),
  }
}

/**
 * Everything the request sent. Whorl keeps the cached tokens apart, and the
 * conventions count them inside the input total.
 */
function totalInput(usage: ModelUsage): number {
  const { inputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage.normalized
  return inputTokens + cacheReadTokens + cacheWriteTokens
}

function usageAttributes(usage: ModelUsage | undefined): Attributes {
  if (usage === undefined) return {}
  const { outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = usage.normalized
  return {
    [GEN_AI.inputTokens]: totalInput(usage),
    [GEN_AI.outputTokens]: outputTokens,
    ...nonZero(GEN_AI.cacheReadTokens, cacheReadTokens),
    ...nonZero(GEN_AI.cacheWriteTokens, cacheWriteTokens),
    ...nonZero(GEN_AI.reasoningTokens, reasoningTokens),
  }
}

function nonZero(name: string, count: number | undefined): Attributes {
  return count === undefined || count === 0 ? {} : { [name]: count }
}

function addUsage(run: OpenRun, usage: ModelUsage | undefined): void {
  if (usage === undefined) return
  run.metered = true
  run.inputTokens += totalInput(usage)
  run.outputTokens += usage.normalized.outputTokens
}
