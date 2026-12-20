/**
 * The execution shim: the thing that answers a replayed run's tool calls.
 *
 * The loop asks this instead of running a handler, so under a replay no tool
 * runs at all — not a read-only one, and certainly not one that changes the
 * world. That is what makes it safe to replay a recorded production run: there
 * is no configuration that turns tool execution back on, because there is no
 * code here that could execute one.
 *
 * Every call gets an answer. A fixture that matched, a stand-in the tool
 * declared, or a failure saying nothing matched — but never "I have nothing",
 * because the loop has nowhere to go with that except to the real tool.
 */

import type { ContentPart } from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import {
  inlineText,
  type FixtureProvenance,
  type Fulfilment,
  type ToolFulfiller,
} from '../run/index.js'
import {
  type ToolDeclaration,
  type ToolEvalSpec,
  type ToolResult,
  type ToolSlotWrite,
} from '../tools/index.js'
import { defaultEvalSpec } from '../tools/eval.js'
import type { FixtureSet } from './fixtures.js'
import { createFixturePool, REPLAY_TIERS } from './match.js'

/**
 * What the replay fulfiller needs to answer tool calls from a recording.
 *
 * @internal
 */
export interface ReplayFulfillerOptions {
  /** Reads the source conversation's blobs, for a result the recording kept in one. */
  readonly driver: StorageDriver
  readonly fixtures: FixtureSet
  /**
   * How a replay matches calls to each tool, by tool name.
   *
   * A tool with no entry gets `defaultEvalSpec`, which matches only when every
   * argument agrees and fails on a miss. That is the strict end on purpose:
   * skipping a spec costs a replay that misses loudly, not one that quietly
   * answers with the wrong recording.
   */
  readonly specs?: ReadonlyMap<string, ToolEvalSpec>
}

/**
 * Builds the shim for one replayed run.
 *
 * Stateful and single-use. Fixtures are spent as they answer, so a second
 * replay needs a second one of these, built over a freshly loaded set.
 *
 * @internal
 */
export function createReplayFulfiller(options: ReplayFulfillerOptions): ToolFulfiller {
  const { driver, fixtures, specs } = options
  const pool = createFixturePool(fixtures.fixtures)

  return {
    async fulfil(request): Promise<Fulfilment> {
      const { name, declaration } = request
      const spec = specs?.get(name) ?? defaultEvalSpec(declaration.effectful)
      const match = pool.take(name, request.arguments, spec)
      if (match === undefined) {
        return missed(spec, declaration, noMatchReason(spec, name))
      }

      const fixture: FixtureProvenance = {
        sourceRunId: match.fixture.sourceRunId,
        sourceToolCallId: match.fixture.sourceToolCallId,
        matchTier: match.tier,
      }
      const { outcome } = match.fixture
      // A recorded failure replays as a failure. The tool never answered, and
      // turning that into a result that says "no" would be a false fact on the
      // replayed run's log.
      if (outcome.kind === 'failure') {
        return { kind: 'failure', failure: outcome.failure, fixture }
      }

      const content = await contentOf(driver, fixtures.scope, outcome.result)
      if (content === undefined) {
        // The recording matched and is spent, and the content behind it did
        // not come back. Making something up is the one thing a matcher must
        // never do, so this goes to the miss policy like any other miss.
        // Spending it matters: a recording that can never answer has to leave
        // the pool, or every later call to this tool picks it first and misses
        // the same way.
        return missed(
          spec,
          declaration,
          `the recorded result for ${name} could not be read from the source conversation`,
        )
      }
      // The answer the recording ended its turn with comes back with the
      // result, so the replayed run ends the same way and no model step runs
      // where the recorded run ran none. One that cannot be read is a miss
      // for the same reason an unreadable result is.
      const endTurn =
        outcome.endTurn === undefined
          ? undefined
          : await contentOf(driver, fixtures.scope, outcome.endTurn)
      if (outcome.endTurn !== undefined && endTurn === undefined) {
        return missed(
          spec,
          declaration,
          `the recorded answer for ${name} could not be read from the source conversation`,
        )
      }
      // The slot writes the recording made come back too, so the replayed run
      // changes its slots the same way. A value that cannot be read is a miss,
      // for the same reason an unreadable result is.
      const slots =
        outcome.slots === undefined
          ? undefined
          : await readSlotWrites(driver, fixtures.scope, outcome.slots)
      if (slots === 'unreadable') {
        return missed(
          spec,
          declaration,
          `a slot value the recorded ${name} call wrote could not be read from the source conversation`,
        )
      }
      return {
        kind: 'result',
        result: {
          content,
          isError: outcome.isError,
          ...(endTurn === undefined ? {} : { endTurn: { text: endTurn } }),
          ...(slots === undefined ? {} : { slots }),
        },
        fixture,
      }
    },
  }
}

/**
 * The recorded result as text, or `undefined` when it cannot be read.
 *
 * A referenced blob is read from the source conversation and left there; the
 * bytes then land inline on the replayed run's log, which is the one place a
 * replay unavoidably materializes source content. Nothing is written into a
 * store that outlives the source — a copy of someone's content held past its
 * source is a retention question this does not have an answer to.
 *
 * A storage error is caught rather than let out. The loop runs a fulfiller
 * outside the guard it puts around a real tool, so anything thrown here takes
 * the whole run down with no event to show for it. A failed call that says
 * which content could not be read is a better answer than that.
 */
/**
 * The recorded slot writes, with each value read back as inline text. A value
 * the recording kept in a blob is read from the source conversation, because
 * the replayed run writes to a conversation of its own.
 */
async function readSlotWrites(
  driver: StorageDriver,
  scope: ConversationScope,
  writes: readonly ToolSlotWrite[],
): Promise<readonly ToolSlotWrite[] | 'unreadable'> {
  const out: ToolSlotWrite[] = []
  for (const write of writes) {
    if ((write.op !== 'state.set' && write.op !== 'state.add') || write.member.kind !== 'value') {
      out.push(write)
      continue
    }
    const part = write.member.value
    // Each value is read in turn, so the writes keep their order.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const text = await contentOf(driver, scope, part)
    if (text === undefined) return 'unreadable'
    const tags = part.kind === 'dropped' ? [] : part.tags
    out.push({ ...write, member: { kind: 'value', value: inlineText(text, tags, part.mediaType) } })
  }
  return out
}

async function contentOf(
  driver: StorageDriver,
  scope: ConversationScope,
  part: ContentPart,
): Promise<string | undefined> {
  if (part.kind === 'inline') return part.data
  if (part.kind === 'dropped') return undefined
  try {
    const bytes = await driver.readBlob(scope, part.uri)
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes)
  } catch {
    return undefined
  }
}

/**
 * What answers a call nothing recorded could.
 *
 * `reason` says what went wrong, and is used only where the answer is a
 * failure. A stub does not care why it was reached.
 */
function missed(spec: ToolEvalSpec, declaration: ToolDeclaration, reason: string): Fulfilment {
  const { name } = declaration
  const policy = spec.defaultMissPolicy
  // Read before the policy check so the type stays wide. On a spec that
  // declares `stub` this is a result, and comparing a result to `undefined`
  // would be a type error rather than the runtime guard it needs to be.
  const stub: ToolResult | undefined = spec.stubResult

  if (policy === 'stub') {
    // Specs are looked up by tool name, so a tool that was read-only when its
    // spec was written can be effectful in the run being replayed. Answering
    // "it worked" for something that moves money is the one answer worse than
    // failing, so the tool's own declaration wins over the spec.
    if (declaration.effectful) {
      return failed(
        'stub-refused',
        `${name} changes the world, so a stand-in result may not answer for it`,
      )
    }
    if (stub === undefined) {
      // The types make a spec that declares `stub` carry a result, so a host
      // built this object past the compiler. Saying which rule was broken is
      // better than throwing, which the loop would report as the tool breaking.
      return failed(
        'stub-not-declared',
        `${name} declares the stub miss policy and no result to stub with`,
      )
    }
    return { kind: 'result', result: stub }
  }

  if (policy !== 'fail') {
    return failed(
      'miss-policy-not-built',
      `${name} asks for the ${policy} miss policy, which is not built yet`,
    )
  }

  return failed('fixture-miss', reason)
}

/**
 * Why nothing matched, said plainly enough to act on.
 *
 * A tool that opted into positional matching is told that the tier it asked
 * for does not exist, because otherwise the miss reads as a fixture set that
 * is missing something when the set is fine.
 */
function noMatchReason(spec: ToolEvalSpec, name: string): string {
  const tiers = REPLAY_TIERS.join(' or ')
  const positional = spec.allowPositionalMatch
    ? ', and positional matching, which this tool allows, is not built yet'
    : ''
  return `no recorded call to ${name} matched at ${tiers}${positional}`
}

/** A miss is not retriable: asking again reads the same fixtures and misses again. */
function failed(code: string, message: string): Fulfilment {
  return { kind: 'failure', failure: { code, message, retriable: false } }
}
