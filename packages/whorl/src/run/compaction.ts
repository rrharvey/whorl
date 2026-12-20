/**
 * Compaction, both sides. The consumer side finds which substitutions are
 * still active on a path — `context.compacted` is run-scoped only (see
 * `events.ts`), so a later run has no run-local way to know a compaction
 * happened, and it has to be discovered across the conversation's run
 * streams, which is what `StorageDriver.listStreams` exists for. The
 * producer side, `compactRange`, is the mechanism a host's pre-assembly hook
 * calls to actually trigger one: it drives a whole child turn through
 * `runTurn` — normal `model.*` events, metered usage, evented failures, all
 * for free — against a policy that slices the path down to the requested
 * range and asks the model to summarize it. The framework provides this
 * mechanism; a hook's own heuristic decides when and what range, which is
 * the same "framework owns shape, host owns policy" split assembly policy
 * and resolvers already use.
 */

import {
  currentPath,
  pathTo,
  type ConversationTree,
  type MessageNode,
} from '../conversation/index.js'
import {
  nodeId,
  type DurableEvent,
  type NodeId,
  type RunId,
  type ToolCallId,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { NO_TOOLS } from '../tools/execute.js'
import { CONTEXT_COMPACTED, type Substitution } from './events.js'
import { DEFAULT_POLICY } from './default.js'
import { NO_HOOKS } from './hook.js'
import { runTurn, type TurnRequest } from './loop.js'
import type { AssemblyInput, AssemblyPolicy, Decision, ResolvedConfig } from './policy.js'
import { readStream } from './read.js'
import type { Block } from './render.js'
import type { RunWriter } from './writer.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** Reads one substitution back off a record that came from JSON. `undefined` if it doesn't look like one. */
function readSubstitution(value: unknown): Substitution | undefined {
  if (!isRecord(value)) return undefined
  const { fromNodeId, toNodeId, summaryNodeId } = value
  if (
    !isNonEmptyString(fromNodeId) ||
    !isNonEmptyString(toNodeId) ||
    !isNonEmptyString(summaryNodeId)
  ) {
    return undefined
  }
  return {
    fromNodeId: nodeId(fromNodeId),
    toNodeId: nodeId(toNodeId),
    summaryNodeId: nodeId(summaryNodeId),
  }
}

/** Every substitution named on one `context.compacted` event, or none if it isn't one, or is malformed. */
function readSubstitutions(event: DurableEvent): readonly Substitution[] {
  if (event.type !== CONTEXT_COMPACTED) return []
  const payload = event.payload
  if (!isRecord(payload) || !Array.isArray(payload['substitutions'])) return []
  const substitutions: Substitution[] = []
  for (const raw of payload['substitutions']) {
    const substitution = readSubstitution(raw)
    if (substitution !== undefined) substitutions.push(substitution)
  }
  return substitutions
}

/**
 * Every substitution still active at `viewpoint`: read from every
 * `context.compacted` event on every run stream this conversation has ever
 * opened, kept only where `toNodeId` is still on the path to `viewpoint`.
 *
 * `toNodeId` is the only thing checked, unlike a slot operation's `anchor`.
 * A substitution range needs no anchor field: the summary node it produces
 * is always positioned structurally after the range it replaces, so a
 * range's `toNodeId` being on the path already implies the whole range —
 * `fromNodeId` included — is too. `selectByPath`'s ordering machinery isn't
 * needed for the same reason: a substitution is either wholly live or wholly
 * abandoned, never partially ordered against another one.
 *
 * This re-reads every run stream on every step, mirroring `resolveTurnSlots`'s
 * existing no-cache approach. That is cheap enough because compactions are
 * rare next to steps.
 *
 * @internal
 */
export async function resolveActiveSubstitutions(
  driver: StorageDriver,
  scope: ConversationScope,
  tree: ConversationTree,
  viewpoint: NodeId | undefined,
): Promise<readonly Substitution[]> {
  const streams = await driver.listStreams(scope)
  const runStreams = streams.filter((stream) => stream.scope === 'run')
  const onPath = new Set(pathTo(tree, viewpoint).map((node) => node.nodeId))

  const substitutions: Substitution[] = []
  for (const stream of runStreams) {
    // One run stream at a time: `readStream` pages internally, and a
    // conversation's run count is small enough that this isn't the cost
    // driver — see the note above about revisiting this if that changes.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const events = await readStream(driver, stream)
    for (const event of events) substitutions.push(...readSubstitutions(event))
  }
  return substitutions.filter((substitution) => onPath.has(substitution.toNodeId))
}

/**
 * Which messages to summarize, and what to ask the summarizing model.
 *
 * @stable
 */
export interface CompactionRangeRequest {
  readonly fromNodeId: NodeId
  /** Must be an ancestor-or-self of the current head at call time. */
  readonly toNodeId: NodeId
  /** What to ask the summarizing model to do. Rendered as the child turn's leading block. */
  readonly instructions: string
}

/**
 * Whether a compaction wrote its summary, and the summary's node and run when it did.
 *
 * @stable
 */
export type CompactionOutcome =
  | { readonly ok: true; readonly summaryNodeId: NodeId; readonly childRunId: RunId }
  | { readonly ok: false; readonly code: string; readonly message: string }

const SUMMARIZATION_POLICY_ID = 'whorl/compaction'
const SUMMARIZATION_POLICY_VERSION = 1

function instructionsBlock(instructions: string): Block {
  return { role: 'system', parts: [{ kind: 'text', text: instructions }] }
}

/**
 * A small path-slicing adapter over `DEFAULT_POLICY` — the whole "framework
 * owns shape" side of compaction. `fromIndex`/`toIndex` are indices into
 * whatever path the child turn's own steps see, fixed once by `compactRange`
 * before the child starts (the conversation can't move under it: nothing
 * else writes to it until the child's own final `appendMessage`).
 *
 * Delegating to `DEFAULT_POLICY` rather than hand-building a recipe keeps
 * every other field — the tool/slot bookkeeping, the restated fields, the
 * hashes — complete and honest; only `assemblyPolicyId`/`Version` and the
 * leading instructions block are this policy's own.
 *
 * `input.substitutions` is passed through unchanged, not cleared: a
 * substitution already active over part of this same range (a compaction of
 * part of an earlier compaction) is exactly as
 * relevant to the child's own rendering as it is to the parent's.
 */
function summarizationPolicy(
  request: CompactionRangeRequest,
  fromIndex: number,
  toIndex: number,
): AssemblyPolicy {
  const sliced = (input: AssemblyInput): AssemblyInput => ({
    ...input,
    path: input.path.slice(fromIndex, toIndex + 1),
  })
  return {
    id: SUMMARIZATION_POLICY_ID,
    version: SUMMARIZATION_POLICY_VERSION,
    decide(input: AssemblyInput, config: ResolvedConfig): Decision {
      const decision = DEFAULT_POLICY.decide(sliced(input), config)
      return {
        ...decision,
        blocks: [instructionsBlock(request.instructions), ...decision.blocks],
        recipe: {
          ...decision.recipe,
          assemblyPolicyId: SUMMARIZATION_POLICY_ID,
          assemblyPolicyVersion: SUMMARIZATION_POLICY_VERSION,
        },
      }
    },
    replay(input, config, deviations) {
      return [
        instructionsBlock(request.instructions),
        ...DEFAULT_POLICY.replay(sliced(input), config, deviations),
      ]
    },
  }
}

/**
 * Refuses a range that would leave a `tool` result stranded with no call to
 * pair it to. A range whose `toNodeId` lands between an assistant node's
 * tool call and that call's answer would compact the call away into the
 * summary while leaving the answer on the path uncompacted — a result block
 * with nothing before it, which every provider refuses. A call this range
 * never answers at all (its result, if any, sits *before* `fromNodeId` or
 * simply doesn't exist) is fine: that's the ordinary unpaired-call case
 * `DEFAULT_POLICY` already handles.
 */
function checkBalancedRange(
  path: readonly MessageNode[],
  fromIndex: number,
  toIndex: number,
): { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string } {
  const resultIndexByCall = new Map<ToolCallId, number>()
  path.forEach((node, index) => {
    if (node.role === 'tool' && node.toolCallId !== undefined) {
      resultIndexByCall.set(node.toolCallId, index)
    }
  })
  for (let i = fromIndex; i <= toIndex; i += 1) {
    const node = path[i]
    for (const call of node?.toolCalls ?? []) {
      const resultIndex = resultIndexByCall.get(call.toolCallId)
      if (resultIndex !== undefined && resultIndex > toIndex) {
        return {
          ok: false,
          code: 'unbalanced-range',
          message: `toNodeId splits tool call ${call.toolCallId} from its result, which sits outside the requested range`,
        }
      }
    }
  }
  return { ok: true }
}

/**
 * Triggers compaction of `[request.fromNodeId..request.toNodeId]`: drives a
 * whole child turn — a real sub-run, `run.started` with `parentRunId` set —
 * through `runTurn`, asking the model to summarize the range, then appends
 * the summary and records the substitution.
 *
 * The child **borrows** `turn.conversation`, the same writer the parent
 * already has — never a second handle, which would take over from the parent (see
 * the note at the top of `writer.ts`). Because compaction only ever runs
 * from inside a pre-assembly hook, before the current step's context has
 * been sent, the conversation's head genuinely is at-or-past `toNodeId`, so
 * the summary is appended at the current head through the child's own
 * ordinary `appendMessage`, becoming the new head. Nothing here needs to
 * know that: `runTurn` does it as it always does, one plain model turn with
 * no tools offered.
 *
 * On success, writes `context.compacted` on `parentRun`'s own stream —
 * naming the *child's* `runId`, since that's where the summary's own audit
 * trail (`model.*`, usage, `message.appended`) actually lives — and flushes
 * it through. The flush is deliberate, unlike the rest of what a run stages:
 * a compaction just drove a whole child turn, so one more fsync is noise,
 * and it's what lets the very next step's `resolveActiveSubstitutions` (a
 * plain disk read, with no in-memory fallback the way slot state has) see
 * what this step just produced.
 *
 * @internal
 */
export async function compactRange(
  parentRun: RunWriter,
  request: CompactionRangeRequest,
  turn: Omit<
    TurnRequest,
    'runId' | 'parentRunId' | 'eval' | 'fulfiller' | 'policy' | 'tools' | 'slots' | 'hooks'
  >,
): Promise<CompactionOutcome> {
  const path = currentPath(turn.conversation.tree)
  const fromIndex = path.findIndex((node) => node.nodeId === request.fromNodeId)
  const toIndex = path.findIndex((node) => node.nodeId === request.toNodeId)
  if (fromIndex === -1 || toIndex === -1 || fromIndex > toIndex) {
    return {
      ok: false,
      code: 'invalid-range',
      message:
        'fromNodeId and toNodeId must both be on the current path, with fromNodeId at or before toNodeId',
    }
  }
  const balance = checkBalancedRange(path, fromIndex, toIndex)
  if (!balance.ok) return balance

  // No `slots` key at all, not `slots: undefined` — `exactOptionalPropertyTypes`
  // treats those as different, and `turn`'s type already has no `slots` to
  // begin with, since it's one of the keys `Omit` strips above.
  //
  // `eval` and `fulfiller` are stripped the same way, so a summarization turn
  // inside a replayed run is an ordinary run with a parent: it offers no tools,
  // so it needs no fixtures, and its own model call is live.
  const result = await runTurn({
    ...turn,
    parentRunId: parentRun.runId,
    tools: NO_TOOLS,
    hooks: NO_HOOKS,
    policy: summarizationPolicy(request, fromIndex, toIndex),
  })
  // `!== true` rather than `!result.ok`: `'suspended'` is truthy, and a
  // suspended child is not a completed one either — it never offers a tool
  // to suspend on, so this should not happen, but a defensive check here is
  // cheaper than a summary node minted from a run that never actually finished.
  if (result.ok !== true) {
    return result.ok === false
      ? { ok: false, code: result.code, message: result.message }
      : {
          ok: false,
          code: 'compaction-suspended',
          message: 'the summarization turn suspended on a tool, which it never offers',
        }
  }

  const staged = parentRun.stage(CONTEXT_COMPACTED, {
    substitutions: [
      { fromNodeId: request.fromNodeId, toNodeId: request.toNodeId, summaryNodeId: result.head },
    ],
    runId: result.runId,
  })
  await parentRun.flushThrough(staged.seq)

  return { ok: true, summaryNodeId: result.head, childRunId: result.runId }
}
