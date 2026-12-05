/**
 * Tools: what a tool is, how a host's handler runs a call, and, only if a host
 * asks for it, how a replay matches its calls.
 *
 * The eval spec is the opt-in half. A tool that never registers one still
 * replays, at the strictest settings.
 *
 * @packageDocumentation
 */

export {
  MATCH_TIERS,
  type MatchTier,
  isMatchTier,
  MISS_POLICIES,
  type MissPolicy,
  isMissPolicy,
  type EffectfulMissPolicy,
  type OfflineMissPolicy,
} from './matching.js'

export type {
  EffectfulTool,
  ReadOnlyTool,
  ToolDeclaration,
  ToolResult,
  ToolSlotMember,
  ToolSlotWrite,
} from './declaration.js'

export {
  allowsTier,
  defaultEvalSpec,
  type EffectfulEvalSpec,
  type OfflineEvalSpec,
  type ReadOnlyEvalSpec,
  type ReplayableEvalSpec,
  type ToolEvalSpec,
} from './eval.js'

export {
  NO_TOOLS,
  parseArguments,
  ToolError,
  toolRegistry,
  type ArgumentsResult,
  type EffectfulToolHandler,
  type ReadOnlyToolHandler,
  type ToolArguments,
  type ToolContext,
  type ToolHandler,
  type ToolPathCall,
  type ToolPathMessage,
  type ToolRegistry,
  type ToolScope,
} from './execute.js'

export {
  FRAMEWORK_SUSPENSION_TIMEOUT_MS,
  idempotencyKey,
  suspensionTimeoutMs,
  type IdempotencyInput,
} from './idempotency.js'

export {
  canonicalize,
  canonicalArguments,
  canonicalArgumentsHash,
  identityArguments,
} from './canonicalize.js'

export { strictSchemaIssues } from './strict.js'

export {
  parseToolDeclaration,
  parseToolEvalSpec,
  type ParseFailure,
  type ParseResult,
  type ParseSuccess,
} from './parse.js'
