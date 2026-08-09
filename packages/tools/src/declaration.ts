/**
 * The tool declaration — host-authored, and the thing that has to exist before
 * the first tool does.
 *
 * The framework can match, report, and diff tools it has never heard of, but
 * only because the tool says how. That is why these fields are declared rather
 * than coded per host.
 *
 * The matching fields are what the eval design ranks hardest to retrofit. Every
 * tool written before they exist matches at `positional`-or-worse forever,
 * until a person edits it. Nothing reads them yet — replay arrives in stage 7.
 * `name`, `description`, and `inputSchema` are read now, on every request.
 */

import type { EffectfulMissPolicy, MissPolicy, OfflineMissPolicy } from './matching.js'

interface ToolDeclarationBase {
  /** Stable across versions. Renaming a tool orphans every fixture naming it. */
  readonly name: string

  /** What the model reads to decide whether to call this. Goes out in the request. */
  readonly description: string

  /**
   * JSON Schema for the arguments, handed to the provider unchanged.
   *
   * Opaque here. The framework never validates against it — that is the
   * provider's job and then the tool's — but it does hash it, because it goes
   * into the payload and so into `renderedHash`.
   */
  readonly inputSchema: Readonly<Record<string, unknown>>

  /**
   * Which version of {@link description} and {@link inputSchema} this is.
   *
   * Lands on `context.assembled` as part of `toolSchemaVersions`, as
   * `name@schemaVersion`. Bump it whenever either field changes, for the same
   * reason `rendererVersion` bumps: both move bytes the hash covers.
   */
  readonly schemaVersion: string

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
   * The most specific of three layers, resolved by `suspensionTimeoutMs` in
   * `idempotency.ts`: this, then the host's `defaultSuspensionTimeoutMs`, then
   * the framework's constant. There is always an answer, because a timeout that
   * could be absent is a suspension that could hang forever.
   *
   * The resolution is built; nothing suspends yet, so nothing calls it. That is
   * the pass-2 half of stage 4.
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
