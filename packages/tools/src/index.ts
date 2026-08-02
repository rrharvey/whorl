/**
 * The tool declaration: what a tool is, and how a replay matches its calls.
 *
 * Nothing here calls a tool. Tools execute in stage 4 and replay arrives in
 * stage 7. This package exists ahead of both because the declaration is
 * host-authored surface, and a tool written before these fields exist matches
 * at `positional`-or-worse until someone edits it.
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

export type { EffectfulTool, OfflineTool, ReplayableTool, ToolDeclaration } from './declaration.js'

export {
  canonicalize,
  canonicalArguments,
  canonicalArgumentsHash,
  identityArguments,
} from './canonicalize.js'

export {
  allowsTier,
  parseToolDeclaration,
  type ParseFailure,
  type ParseResult,
  type ParseSuccess,
} from './parse.js'
