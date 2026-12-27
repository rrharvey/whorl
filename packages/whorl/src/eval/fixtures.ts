/**
 * The fixture set: every recorded tool call a replay can answer from.
 *
 * A replay re-runs a recorded run with the model live and every tool answered
 * from what the recording says happened. This file finds those recordings. It
 * reads the source run's stream and every sub-run's stream underneath it, and
 * pairs each `tool.call.requested` with the `tool.call.completed` or
 * `tool.call.failed` that answered it.
 *
 * Failures are fixtures too. Replaying a recorded timeout is a first-class
 * question — does the new prompt recover from it better? — so a recorded
 * failure comes back as a failure and never as a result that says "no".
 *
 * A call a client fulfilled is a fixture like any other. The recording says
 * what came back, and that is all a replay needs; the run never suspends,
 * because nothing is waiting on a client.
 *
 * The run being read may itself have been a replay, and then only the answers
 * that came from a recording become fixtures. The shim's own stand-ins and
 * misses do not: those are that replay's holes, not anything a tool did.
 *
 * **Nothing here writes a blob.** A result held in one stays a reference to the
 * source conversation's blob, read when it answers — and its bytes then land
 * inline on the replayed run's own log, which is where the copy is. What does
 * not happen is a blob written into a store that outlives the source. That is
 * dataset capture, built later, and it has a retention story this does not.
 */

import {
  type ContentPart,
  type DurableEvent,
  type RunId,
  type ToolCallId,
} from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import type { ConversationScope, StorageDriver, StreamId } from '../log/index.js'
import {
  readStream,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  type Failure,
  type FulfilledBy,
  type ToolCallCompletedPayload,
  type ToolCallFailedPayload,
  type ToolCallRequestedPayload,
} from '../run/index.js'
import { type ToolArguments, type ToolSlotWrite } from '../tools/index.js'
import { parseArguments } from '../tools/execute.js'

/** A stream holding one run's events. */
type RunStream = Extract<StreamId, { scope: 'run' }>

/**
 * What came back when the recorded call was made.
 *
 * The result is the `ContentPart` exactly as the source run wrote it, which
 * may be text in the event or a reference to a blob. It is turned into a
 * string only when it answers a call.
 *
 * @stable
 */
export type FixtureOutcome =
  | {
      readonly kind: 'result'
      readonly result: ContentPart
      /** The recorded call answered "no". Still a result — the tool ran and replied. */
      readonly isError: boolean
      /** The answer the recorded result offered to end the turn with, when it offered one. */
      readonly endTurn?: ContentPart
      /** The slot writes the recorded result carried, when it carried any. */
      readonly slots?: readonly ToolSlotWrite[]
    }
  | { readonly kind: 'failure'; readonly failure: Failure }

/**
 * One recorded call, and what answered it.
 *
 * @stable
 */
export interface Fixture {
  /** The run whose stream this was read from — the source run or one of its sub-runs. */
  readonly sourceRunId: RunId
  readonly sourceToolCallId: ToolCallId
  readonly name: string
  /** The recorded arguments, parsed once here so the matcher never parses JSON. */
  readonly arguments: ToolArguments
  readonly outcome: FixtureOutcome
}

/**
 * Every fixture one replay may answer from, and where its blobs live.
 *
 * @stable
 */
export interface FixtureSet {
  /** The run being replayed. Sub-runs contribute fixtures but are not this. */
  readonly sourceRunId: RunId
  /** The source conversation, which is where a referenced blob is read from. */
  readonly scope: ConversationScope
  readonly fixtures: readonly Fixture[]
}

/**
 * Reads a recorded run and its sub-runs into a fixture set.
 *
 * The set holds no eval specs and knows nothing about matching. A spec decides
 * how a fixture is compared to a live call, and that happens later, so one
 * loaded set can serve runs configured differently.
 *
 * @internal
 */
export async function loadFixtures(
  driver: StorageDriver,
  scope: ConversationScope,
  sourceRunId: RunId,
): Promise<FixtureSet> {
  const streams = await closureOf(driver, scope, sourceRunId)
  const fixtures: Fixture[] = []
  for (const stream of streams) {
    // One stream at a time. `readStream` pages internally, and a conversation
    // holds few runs, so this is not where the time goes.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const events = await readStream(driver, stream)
    fixtures.push(...fixturesIn(stream.runId, events))
  }
  return { sourceRunId, scope, fixtures }
}

/**
 * The source run's stream plus every sub-run's, transitively.
 *
 * A run's parent is on the envelope of every event it writes, so one record
 * per stream is enough to learn the whole tree. Sub-runs nest — a compaction
 * inside a summarization — so this walks down rather than looking one level.
 *
 * The order is a run, then what that run spawned, in the order the driver
 * listed them. Two streams have no real order between them, since each has its
 * own sequence numbers, so one is fixed here: replaying the same run twice has
 * to see the same fixtures in the same order.
 */
async function closureOf(
  driver: StorageDriver,
  scope: ConversationScope,
  sourceRunId: RunId,
): Promise<readonly RunStream[]> {
  const all = (await driver.listStreams(scope)).filter((stream) => stream.scope === 'run')
  const source = all.find((stream) => stream.runId === sourceRunId)
  if (source === undefined) return []
  return [source, ...(await descendantsOf(driver, all, sourceRunId))]
}

/**
 * The stream of every sub-run under one run, at every depth, and not the run's
 * own stream.
 *
 * It asks the driver only for the streams created after the run's own. A
 * sub-run is started by code inside its parent, so its stream is always the
 * newer of the two. A conversation that holds many earlier runs costs no more
 * to search than one that holds this run alone.
 *
 * The answer is what the log holds at the moment of the call. A sub-run that
 * opens later is not in it.
 *
 * @internal
 */
export async function subRunsOf(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
): Promise<readonly RunStream[]> {
  const own: RunStream = { scope: 'run', ...scope, runId }
  const newer = (await driver.listStreams(scope, { after: own })).filter(
    (stream) => stream.scope === 'run',
  )
  return await descendantsOf(driver, newer, runId)
}

/**
 * The streams among `streams` whose run descends from `root`: a run, then what
 * that run started, in the order the streams were given.
 */
async function descendantsOf(
  driver: StorageDriver,
  streams: readonly RunStream[],
  root: RunId,
): Promise<readonly RunStream[]> {
  const parents = await Promise.all(
    streams.map(async (stream) => [stream, await parentOf(driver, stream)] as const),
  )

  const children = new Map<RunId, RunStream[]>()
  for (const [stream, parent] of parents) {
    if (parent === undefined) continue
    const siblings = children.get(parent)
    if (siblings === undefined) children.set(parent, [stream])
    else siblings.push(stream)
  }

  const ordered: RunStream[] = []
  // A run that claims itself as an ancestor is impossible and would be corrupt
  // data. Stopping is better than walking it forever.
  const walked = new Set<RunId>([root])
  const walk = (parent: RunId): void => {
    for (const child of children.get(parent) ?? []) {
      if (walked.has(child.runId)) continue
      walked.add(child.runId)
      ordered.push(child)
      walk(child.runId)
    }
  }
  walk(root)
  return ordered
}

/**
 * The run that started this one, from the first record on its stream.
 *
 * `undefined` for a top-level run, for a stream that was opened and never
 * written, and for a first record this build cannot read. All three mean the
 * same thing here: nothing says this run belongs under another one.
 */
async function parentOf(driver: StorageDriver, stream: RunStream): Promise<RunId | undefined> {
  const [record] = await driver.read(stream, 1, 1)
  if (record === undefined) return undefined
  const decoded = decodeEvent(record.bytes)
  return decoded.ok ? decoded.value.parentRunId : undefined
}

/** Pairs the requests on one stream with what answered them, in recorded order. */
function fixturesIn(sourceRunId: RunId, events: readonly DurableEvent[]): readonly Fixture[] {
  const open = new Map<ToolCallId, { readonly name: string; readonly arguments: ToolArguments }>()
  const fixtures: Fixture[] = []

  for (const event of events) {
    const id = event.toolCallId
    if (id === undefined) continue

    if (event.type === TOOL_CALL_REQUESTED) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallRequestedPayload
      const args = recordedArguments(payload.arguments)
      // Arguments that were dropped as a secret, kept in a blob, or never
      // finished as JSON cannot be compared to a live call's arguments at
      // either tier that exists. Such a call is left out rather than sitting
      // in the set as a candidate nothing could ever pick.
      if (args !== undefined) open.set(id, { name: payload.name, arguments: args })
      continue
    }

    if (event.type === TOOL_CALL_COMPLETED) {
      const request = open.get(id)
      open.delete(id)
      if (request === undefined) continue
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallCompletedPayload
      if (invented(payload.fulfilledBy)) continue
      // The result was a secret and was thrown away before the event was
      // written, so there is nothing to answer with. Leaving it out matters:
      // kept, it would match a call, be spent, and then have to miss, which
      // would stop a second recording of the same call from answering.
      if (payload.result.kind === 'dropped') continue
      fixtures.push({
        sourceRunId,
        sourceToolCallId: id,
        ...request,
        outcome: {
          kind: 'result',
          result: payload.result,
          isError: payload.isError,
          ...(payload.endTurn === undefined ? {} : { endTurn: payload.endTurn }),
          ...(payload.slots === undefined ? {} : { slots: payload.slots }),
        },
      })
      continue
    }

    if (event.type === TOOL_CALL_FAILED) {
      const request = open.get(id)
      open.delete(id)
      if (request === undefined) continue
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallFailedPayload
      if (invented(payload.fulfilledBy)) continue
      fixtures.push({
        sourceRunId,
        sourceToolCallId: id,
        ...request,
        outcome: {
          kind: 'failure',
          failure: {
            code: payload.code,
            message: payload.message,
            ...(payload.retriable === undefined ? {} : { retriable: payload.retriable }),
          },
        },
      })
    }
  }

  // A request nothing answered is left in `open` and never becomes a fixture.
  // The framework denied it, it expired, or the run died before it finished —
  // in none of those cases is there an answer to replay.
  return fixtures
}

/**
 * True for an answer nothing outside the framework ever gave.
 *
 * The run being read may itself have been a replay. `system` with no fixture
 * block is the shim's own invention — a stand-in result, or a failure saying
 * nothing recorded matched — and loading one as a fixture would present a hole
 * in that replay's matching as something a tool did.
 *
 * A replayed answer that does name a recording stays. The tool really did say
 * that once, and the block says which call it was read from.
 */
function invented(fulfilledBy: FulfilledBy | undefined): boolean {
  return fulfilledBy?.kind === 'system' && fulfilledBy.fixture === undefined
}

/** The recorded arguments as an object, or `undefined` when they cannot be read. */
function recordedArguments(part: ContentPart): ToolArguments | undefined {
  if (part.kind !== 'inline') return undefined
  const parsed = parseArguments(part.data)
  return parsed.ok ? parsed.value : undefined
}
