/**
 * The tool declaration: what a tool is, and — separately, and only if a host
 * asks for it — how a replay matches its calls.
 *
 * Nothing here calls a tool. Tools execute in stage 4 and replay arrives in
 * stage 7. This package exists ahead of both because the declaration is
 * host-authored surface. The eval spec is the opt-in half: a tool that never
 * registers one still replays, just at the strictest settings.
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

export type { EffectfulTool, ReadOnlyTool, ToolDeclaration, ToolResult } from './declaration.js'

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
  type ToolMeter,
  type ToolModelReply,
  type ToolModelRequest,
  type ToolModelUsage,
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

export {
  parseToolDeclaration,
  parseToolEvalSpec,
  type ParseFailure,
  type ParseResult,
  type ParseSuccess,
} from './parse.js'
