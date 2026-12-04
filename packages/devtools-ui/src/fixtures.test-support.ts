/**
 * Conversations to render in tests.
 *
 * The ids in the devtools types are branded strings, and the functions that
 * mint them live in a package this one only ever imports types from — nothing
 * from the server enters the browser bundle. So a fixture states that a plain
 * string is one of those ids rather than making one. That is a test-only
 * shortcut and the single reason for the assertion below.
 */

import type { Place } from './router.js'
import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
  TimelineRun,
} from '@rrharvey/whorl-devtools'

// The type parameter appears only in the return on purpose: which brand is
// meant comes from where the value is being put, never from the string itself.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-parameters -- see the note above
const id = <T extends string>(value: string): T => value as T

export function node(
  nodeId: string,
  role: string,
  parentNodeId?: string,
): ConversationTreeView['nodes'][number] {
  return {
    nodeId: id(nodeId),
    role: id(role),
    parts: [{ kind: 'inline', mediaType: 'text/plain', bytes: 12, text: `said by ${role}` }],
    interrupted: false,
    onPath: true,
    ts: 100,
    ...(parentNodeId === undefined ? {} : { parentNodeId: id<string>(parentNodeId) }),
  }
}

export const TREE: ConversationTreeView = {
  head: 'n2',
  deleted: false,
  branches: [],
  nodes: [node('n1', 'user'), node('n2', 'assistant', 'n1')],
}

export function event(
  seq: number,
  ts: number,
  type: string,
  extra: Partial<
    Omit<TimelineEvent, 'seq' | 'ts' | 'type' | 'payload' | 'runId' | 'causedByRunId'>
  > & {
    readonly runId?: string
    /** The run whose work produced a conversation event, such as a reply it appended. */
    readonly causedByRunId?: string
  } = {},
): TimelineEvent {
  const { runId, causedByRunId, ...rest } = extra
  return {
    seq,
    ts,
    type,
    payload: {},
    ...rest,
    ...(runId === undefined ? {} : { runId: id<TimelineEvent['runId'] & string>(runId) }),
    ...(causedByRunId === undefined
      ? {}
      : { causedByRunId: id<TimelineEvent['runId'] & string>(causedByRunId) }),
  }
}

type Metrics = TimelineRun['metrics']

/** What a run or conversation spent: nothing, unless `spent` says otherwise. */
export function metrics(spent: Partial<Metrics> = {}): Metrics {
  return {
    modelCalls: 0,
    toolCalls: 0,
    runs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    unpriced: 0,
    unmetered: 0,
    ...spent,
  }
}

export function run(
  runId: string,
  sequence: number,
  outcome = 'succeeded',
  spent: Partial<Metrics> = {},
): TimelineRun {
  return {
    runId: id(runId),
    sequence,
    outcome: id(outcome),
    headNodeId: 'n1',
    stepCount: 1,
    modelCalls: 1,
    toolCalls: 1,
    metrics: metrics(spent),
  }
}

export function timelineOf(
  events: readonly TimelineEvent[],
  runs: readonly TimelineRun[] = [run('r1', 1)],
  spent: Partial<Metrics> = {},
  calls: ConversationTimeline['calls'] = [],
): ConversationTimeline {
  return { events, runs, metrics: metrics(spent), calls }
}

/**
 * A conversation with nothing wrong with it. Any test that renders the
 * workspace needs this, because the screen asks about its own health on the
 * way in and a body of the wrong shape throws where the warnings are drawn.
 */
export const HEALTH_CLEAN = {
  readerLag: [],
  notStarted: [],
  stalledRuns: [],
  expiredSuspensions: [],
}

/**
 * A link that opens the screen on the event stream. The screen opens on the
 * chat otherwise, so a test about stream rows asks for the stream this way.
 */
export const ON_EVENTS: Place = { picks: new Map(), lenses: [], wide: false, events: true }
