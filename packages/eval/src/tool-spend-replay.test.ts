/**
 * Replaying a run whose tool made model calls of its own.
 *
 * The recording's tool asked a judge model through its meter, which wrote a
 * sub-run, and paid for a search query. A replay answers the tool from the
 * recording, so the tool never runs, and so neither does anything it would
 * have spent. The fixture stands in for the tool's model calls exactly as it
 * stands in for the tool.
 */

import type { DurableEvent, RunId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { MemoryDriver } from '@rrharvey/whorl-memory'
import { readStream } from '@rrharvey/whorl-run'
import { toolRegistry, type ToolRegistry, type ToolResult } from '@rrharvey/whorl-tools'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadFixtures } from './fixtures.js'
import { replayRun } from './replay.js'
import {
  CONTEXT,
  jsonRenderer,
  NOW,
  recordRun,
  REPLAY_SCOPE,
  SAMPLING,
  scriptedModel,
  SEARCH,
  SECRET_HASH_KEY,
  SOURCE_SCOPE,
  type ScriptedStep,
} from './replay.test-support.js'

const SEARCHED: readonly ScriptedStep[] = [
  { text: 'looking', toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl' } }] },
  { text: 'two hits' },
]

/** A `search` that ranks its hits with a judge model and pays for its query. */
function judgingSearch(): { readonly registry: ToolRegistry; readonly judged: string[] } {
  const judged: string[] = []
  return {
    registry: toolRegistry([
      {
        declaration: SEARCH,
        async run(_args, context): Promise<ToolResult> {
          context.meter.spend('search/query', 1)
          const ranked = await context.meter.model(
            { providerId: 'judge', model: 'judge-1', body: '{}' },
            () => {
              judged.push(context.toolCallId)
              return Promise.resolve({
                value: 'two hits, best first',
                usage: { normalized: { inputTokens: 50, outputTokens: 5 }, provider: {} },
                body: '{}',
              })
            },
          )
          return { content: ranked }
        },
      },
    ]),
    judged,
  }
}

/** Every run stream under one conversation, read whole. */
async function runsIn(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<Map<RunId, readonly DurableEvent[]>> {
  const runs = new Map<RunId, readonly DurableEvent[]>()
  for (const stream of await driver.listStreams(scope)) {
    if (stream.scope !== 'run') continue
    // oxlint-disable-next-line eslint/no-await-in-loop -- a handful of streams, read in turn
    runs.set(stream.runId, await readStream(driver, stream))
  }
  return runs
}

let driver: StorageDriver

beforeEach(() => {
  driver = new MemoryDriver()
})

describe('replaying a run whose tool spent money', () => {
  it('answers the tool from the recording and makes none of its model calls', async () => {
    const tools = judgingSearch()
    const recorded = await recordRun(driver, SEARCHED, tools.registry)
    expect(recorded.ok).toBe(true)
    expect(tools.judged).toStrictEqual(['call_1'])

    // The recording has the run and the sub-run the judge's call landed on.
    const source = await runsIn(driver, SOURCE_SCOPE)
    expect(source.size).toBe(2)

    // The sub-run holds no tool calls, so it adds nothing to the fixtures and
    // takes nothing away.
    const fixtures = await loadFixtures(driver, SOURCE_SCOPE, recorded.runId)
    expect(fixtures.fixtures.map((fixture) => fixture.sourceRunId)).toStrictEqual([recorded.runId])

    const outcome = await replayRun({
      driver,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel(SEARCHED),
      model: 'fake-1',
      sampling: SAMPLING,
      assembly: { budgetLimit: 100_000, tools: [SEARCH] },
      tools: tools.registry,
      now: NOW,
    })
    expect(outcome.result.ok).toBe(true)

    // The judge was never asked again, and the replay wrote no sub-run.
    expect(tools.judged).toStrictEqual(['call_1'])
    const replayed = await runsIn(driver, REPLAY_SCOPE)
    expect([...replayed.keys()]).toStrictEqual([outcome.replay.runId])

    // The answer is the recording's, which already holds what the judge said,
    // and the replayed call reports no spend of its own because it made none.
    const completed = replayed
      .get(outcome.replay.runId)
      ?.find((event) => event.type === 'tool.call.completed')?.payload
    expect(completed).toMatchObject({
      fulfilledBy: { kind: 'system', fixture: { sourceRunId: recorded.runId, matchTier: 'exact' } },
      result: { data: 'two hits, best first' },
    })
    expect(completed).not.toHaveProperty('spend')
  })
})
