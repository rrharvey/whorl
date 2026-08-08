/**
 * The tool declaration — host-authored, and the thing that has to exist before
 * the first tool does.
 *
 * The framework can match, report, and diff tools it has never heard of, but
 * only because the tool says how. That is why these fields are declared rather
 * than coded per host.
 *
 * This is the field the eval design ranks hardest to retrofit. Every tool
 * written before these fields exist matches at `positional`-or-worse forever,
 * until a person edits it. Nothing reads any of this yet. Tools do not execute
 * until stage 4 and replay does not exist until stage 7.
 */

import type { EffectfulMissPolicy, MissPolicy, OfflineMissPolicy } from './matching.js'

interface ToolDeclarationBase {
  /** Stable across versions. Renaming a tool orphans every fixture naming it. */
  readonly name: string

  /**
   * The arguments that *are* the call: `path` for a file read, `query` for a
   * search.
   *
   * Two calls agreeing on these are the same call, whatever else differs. Empty
   * means the tool declines identity matching and falls back a tier.
   */
  readonly identityFields: readonly string[]

  /**
   * Arguments stripped before the exact-tier hash: `pageSize`, `requestId`, a
   * caller-supplied timestamp.
   *
   * Without this, one incidental difference drops a call to a weaker tier for
   * no reason a person would recognize.
   */
  readonly incidentalFields: readonly string[]

  /**
   * Whether "the next unconsumed call to this tool" may answer.
   *
   * Opt-in, never a silent default. It is right for idempotent reads in a loop
   * and wrong nearly everywhere else, and the failure is quiet: the wrong
   * fixture answers and the run continues.
   */
  readonly allowPositionalMatch: boolean

  /**
   * How long a suspended call may wait before it expires.
   *
   * Reserved. Nothing reads it, because the suspension timeout has not settled
   * whether the timeout is global, per-tool, or host-configured. The field is
   * here so that answer never has to be retrofitted onto declarations hosts
   * already wrote.
   */
  readonly suspensionTimeoutMs?: number

  /** What a simulating sub-run should know about this tool. Ignored otherwise. */
  readonly simulateHint?: string
}

/**
 * A tool that changes the world: sends mail, moves money, writes a file.
 *
 * Two consequences, both enforced below. It never executes live under the
 * replay shim, and its intent is written durably before it runs.
 */
export interface EffectfulTool extends ToolDeclarationBase {
  readonly effectful: true

  /**
   * Whether retrying with the same `idempotencyKey` is safe.
   *
   * This is what resume does with a dangling intent record. Where the tool
   * honors the key, resume retries. Where it does not, resume surfaces an
   * unknown outcome and stops guessing.
   */
  readonly honorsIdempotencyKey: boolean

  /** Meaningless on an effectful tool, so the type refuses it. */
  readonly safeToReplayLive?: never

  readonly defaultMissPolicy: EffectfulMissPolicy
}

/**
 * A read-only tool whose source may drift between recording and replay: a
 * search index, a document store.
 *
 * The drift is the point. Holding the input constant is impossible here, so an
 * experiment may opt into running it live and accept that comparisons are no
 * longer apples to apples.
 */
export interface ReplayableTool extends ToolDeclarationBase {
  readonly effectful: false
  readonly safeToReplayLive: true
  readonly defaultMissPolicy: MissPolicy
}

/** A read-only tool that may not run during replay. The common case. */
export interface OfflineTool extends ToolDeclarationBase {
  readonly effectful: false
  readonly safeToReplayLive: false
  readonly defaultMissPolicy: OfflineMissPolicy
}

/**
 * Three variants rather than one interface with optional fields, so two rules
 * from the eval design are compile errors instead of review comments:
 * an effectful tool may only `fail` or `simulate`, and only a tool claiming
 * `safeToReplayLive` may go `live`.
 */
export type ToolDeclaration = EffectfulTool | ReplayableTool | OfflineTool
