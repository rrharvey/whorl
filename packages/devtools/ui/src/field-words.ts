/**
 * Plain words for the names of recorded fields.
 *
 * A row of facts reads in these words, and the hover keeps the field's own
 * name, so a developer can still search the code or the log for it. The Events
 * view and every payload shown as JSON keep the recorded names, because they
 * show the record itself.
 */

export const FIELD_WORDS = {
  // A model call.
  stopReason: 'why it stopped',
  deltaCount: 'pieces it arrived in',
  durationMs: 'took',
  headNodeId: 'last message read',
  toolCallIds: 'tool calls beside it',
  inputTokens: 'new input',
  cacheReadTokens: 'input read from cache',
  cacheWriteTokens: 'input written to cache',
  outputTokens: 'output',
  reasoningTokens: 'reasoning, part of output',
  priceSheetVersion: 'price list version',
  renderedBytes: 'request size',
  renderedHash: 'recorded hash',
  // What a request was built with.
  model: 'model',
  modelSettings: 'model settings',
  providerId: 'provider',
  toolChoice: 'tool choice',
  replySchema: 'reply format',
  assemblyPolicy: 'context policy',
  rendererVersion: 'request writer version',
  budgetEstimatorVersion: 'token estimator version',
  systemPromptVersion: 'system prompt version',
  includeDate: 'tells the model the date',
  dataNotice: 'warns that tool results are data',
  slotBlockPosition: 'where slots go',
  contextIntegrity: 'context integrity',
  cacheBreakpoint: 'cached up to',
  reducerVersion: 'conversation reader version',
  resolverVersions: 'slot resolver versions',
  memberRendererVersions: 'slot writer versions',
  toolSchemaVersions: 'tool versions',
  slotOrderingVersions: 'slot order versions',
  proposalHookVersions: 'hook versions',
  placementPolicy: 'slot placement',
  restatementSteps: 'steps between repeats',
  includeInterrupted: 'keeps cut-off messages',
  rngSeed: 'random seed',
  skill: 'skill',
  skills: 'skills',
  substitutions: 'summaries used',
  assembledAt: 'built at',
  deviations: 'left out or changed',
  // A run.
  runId: 'run id',
  parentRunId: 'started by run',
  runKind: 'kind of run',
  agent: 'agent',
  initiator: 'started by',
  principal: 'on behalf of',
  traceId: 'trace id',
  endedBy: 'ended by tool call',
  firstTokenAt: 'first token at',
  lastTokenAt: 'last token at',
  usage: 'tokens',
  stepCount: 'steps',
  modelCalls: 'model calls',
  toolCalls: 'tool calls',
  waitingFor: 'waiting for',
  // A tool call.
  effectful: 'changes something',
  isError: 'answered with an error',
  timeoutMs: 'would wait up to',
  waitedMs: 'waited',
  decidedBy: 'allowed by',
  fulfilledBy: 'answer came from',
  toolCallId: 'call id',
  name: 'tool',
  idempotencyKey: 'repeat-safe key',
  honorsIdempotencyKey: 'safe to repeat',
  candidateIds: 'ids offered to the model',
  // A message.
  nodeId: 'message id',
  parentNodeId: 'follows message',
  role: 'role',
  ts: 'written at',
  interrupted: 'cut off',
  fromToolCall: 'written by tool call',
  // An outside call.
  costUsd: 'cost your code gave',
  modelUsage: 'model',
  stepIndex: 'step',
} as const satisfies Readonly<Record<string, string>>

export type FieldName = keyof typeof FIELD_WORDS

const SETTINGS = 'modelSettings.'
const PROVIDER_OPTIONS = `${SETTINGS}providerOptions.`

function isFieldName(name: string): name is FieldName {
  return Object.hasOwn(FIELD_WORDS, name)
}

/**
 * The words for a recorded field, by its name. A name with no words of its
 * own, such as a setting only one provider has, is split at its capitals, so
 * `maxOutputTokens` reads "max output tokens".
 */
export function fieldWords(name: string): string {
  if (name.startsWith(PROVIDER_OPTIONS)) return `options for ${name.slice(PROVIDER_OPTIONS.length)}`
  if (name.startsWith(SETTINGS)) return fieldWords(name.slice(SETTINGS.length))
  return isFieldName(name)
    ? FIELD_WORDS[name]
    : name.replaceAll(/([a-z0-9])([A-Z])/g, (_all, before: string, after: string) => {
        return `${before} ${after.toLowerCase()}`
      })
}
