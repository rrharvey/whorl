/**
 * The names a span uses, from the OpenTelemetry GenAI semantic conventions,
 * plus Whorl's own names for facts the conventions have no word for.
 */

import type { StopReason } from '@rharvey/whorl/run'

/**
 * The version of the OpenTelemetry GenAI semantic conventions the spans
 * follow. OpenTelemetry still marks these conventions as in development, so
 * attribute names may change with a later version.
 *
 * @stable
 */
export const GENAI_CONVENTIONS_VERSION = '0.1.0'

/**
 * The schema URL every span carries, which names that version.
 *
 * @internal
 */
export const GENAI_SCHEMA_URL = `https://opentelemetry.io/schemas/semconv-genai-dev/${GENAI_CONVENTIONS_VERSION}-dev`

/**
 * Attribute names from the GenAI conventions.
 *
 * @internal
 */
export const GEN_AI = {
  operation: 'gen_ai.operation.name',
  provider: 'gen_ai.provider.name',
  agent: 'gen_ai.agent.name',
  conversation: 'gen_ai.conversation.id',
  compacted: 'gen_ai.conversation.compacted',
  outputType: 'gen_ai.output.type',
  requestModel: 'gen_ai.request.model',
  maxTokens: 'gen_ai.request.max_tokens',
  temperature: 'gen_ai.request.temperature',
  topP: 'gen_ai.request.top_p',
  stopSequences: 'gen_ai.request.stop_sequences',
  reasoningLevel: 'gen_ai.request.reasoning.level',
  stream: 'gen_ai.request.stream',
  finishReasons: 'gen_ai.response.finish_reasons',
  timeToFirstChunk: 'gen_ai.response.time_to_first_chunk',
  inputTokens: 'gen_ai.usage.input_tokens',
  outputTokens: 'gen_ai.usage.output_tokens',
  cacheReadTokens: 'gen_ai.usage.cache_read.input_tokens',
  cacheWriteTokens: 'gen_ai.usage.cache_write.input_tokens',
  reasoningTokens: 'gen_ai.usage.reasoning.output_tokens',
  toolName: 'gen_ai.tool.name',
  toolType: 'gen_ai.tool.type',
  toolCallId: 'gen_ai.tool.call.id',
  toolArguments: 'gen_ai.tool.call.arguments',
  toolResult: 'gen_ai.tool.call.result',
} as const

/**
 * The attribute that names what kind of error ended an operation.
 *
 * @internal
 */
export const ERROR_TYPE = 'error.type'

/**
 * Whorl's own attribute names.
 *
 * @internal
 */
export const WHORL = {
  tenant: 'whorl.tenant.id',
  principal: 'whorl.principal.id',
  trace: 'whorl.trace.id',
  run: 'whorl.run.id',
  parentRun: 'whorl.run.parent_id',
  runKind: 'whorl.run.kind',
  pauses: 'whorl.run.pauses',
  step: 'whorl.step.index',
  cancelled: 'whorl.cancelled',
  retries: 'whorl.model.retries',
  retryWait: 'whorl.model.retry_wait_ms',
  toolIsError: 'whorl.tool.is_error',
  fulfilledBy: 'whorl.tool.fulfilled_by',
} as const

const FINISH_REASONS: Readonly<Record<StopReason, string>> = {
  end: 'stop',
  'stop-sequence': 'stop',
  'max-tokens': 'length',
  'tool-use': 'tool_call',
  refusal: 'content_filter',
  other: 'other',
}

/**
 * The conventions' word for why the model stopped. A reason a newer Whorl
 * wrote, which this build does not know, passes through as it is.
 *
 * @internal
 */
export function finishReason(reason: StopReason): string {
  return FINISH_REASONS[reason] ?? reason
}
