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
  MISS_POLICIES,
  type MissPolicy,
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
  type EffectfulEvalSpec,
  type OfflineEvalSpec,
  type ReadOnlyEvalSpec,
  type ReplayableEvalSpec,
  type ToolEvalSpec,
} from './eval.js'

export {
  toolRegistry,
  type ApprovalRule,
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

export { idempotencyKey, suspensionTimeoutMs, type IdempotencyInput } from './idempotency.js'

export {
  parseToolDeclaration,
  type ParseFailure,
  type ParseResult,
  type ParseSuccess,
} from './parse.js'
