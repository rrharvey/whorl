/**
 * The protocol schema, checked against what really goes out.
 *
 * Three sources feed the check, and each closes a different gap:
 *
 * - One raw event of every type the client projection forwards, typed against
 *   the real event types and run through the real `toClientEvent`. This covers
 *   types no recorded run reaches.
 * - Every raw type the projection does not forward, checked to come out
 *   dropped. Together with the first, this pins the schema's type list to the
 *   projection's.
 * - The reference host itself, on a loopback port, running real turns. Every
 *   frame it sends and every HTTP body it answers with is held to the strict
 *   schema, and the frames to the framing rules.
 *
 * Strict means the schema minus its allowance for unknown fields and types
 * (see `protocol-schema.test-support.ts`), so a field the host sends that the
 * schema forgot fails here.
 */

import { callableSkills } from '../agent/skills.js'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION, toClientEvent } from '../client/index.js'
import {
  CONVERSATION_AGENT_BOUND,
  CONVERSATION_DELETION_MARKED,
  TREE_EVENT_VERSIONS,
} from '../conversation/index.js'
import {
  conversationId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  type WhorlEvent,
} from '../events/index.js'
import { eventId } from '../events/ids.js'
import {
  CONTEXT_STATE_APPENDED,
  CONTEXT_STATE_DENIED,
  inlineText,
  RUN_EVENT_VERSIONS,
  RUN_STATUS_CHANGED,
  TOOL_CALL_EXPIRED,
} from '../run/index.js'
import { toolRegistry, type ReadOnlyTool, type ToolDeclaration } from '../tools/index.js'
import { ToolError } from '../tools/execute.js'
import { afterEach, describe, expect, it } from 'vitest'
import { everyForwardedType, frame } from './protocol-fixtures.test-support.js'
import { protocolValidator } from './protocol-schema.test-support.js'
import {
  get,
  hasEvent,
  IDENTITY_HEADERS,
  openStream,
  post,
  PROTOCOL_HEADERS,
  scriptedAdapter,
  startHost,
  type PostResult,
  type RawStream,
  type RunningHost,
  type ScriptStep,
} from './protocol.test-support.js'
import { parseSseFrame } from './resume.js'

const published = protocolValidator('published')
const strict = protocolValidator('strict')

function envelope(type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'evt_1',
    type,
    durability: 'durable',
    ts: 0,
    conversationId: 'conv_1',
    seq: 1,
    payload: {},
    ...extra,
  }
}

describe('the schema in its two modes', () => {
  it('accepts an unknown type and an unknown field as published, and refuses both when strict', () => {
    const unknownType = envelope('widget.spun')
    expect(published.check('ClientEvent', unknownType)).toStrictEqual([])
    expect(strict.check('ClientEvent', unknownType)).not.toStrictEqual([])

    const extraField = envelope('path.moved', { payload: { toNodeId: 'node_1', speed: 3 } })
    expect(published.check('ClientEvent', extraField)).toStrictEqual([])
    expect(strict.check('ClientEvent', extraField)).not.toStrictEqual([])
  })

  it('holds a known type to its shape even as published', () => {
    expect(published.check('ClientEvent', envelope('path.moved'))).not.toStrictEqual([])
  })

  it('requires seq on a durable event and refuses it on a transient one', () => {
    expect(published.check('Envelope', envelope('x.y', { seq: undefined }))).not.toStrictEqual([])
    expect(
      published.check('Envelope', envelope('x.y', { durability: 'transient' })),
    ).not.toStrictEqual([])
  })

  it('refuses a run-scoped type with no runId, and a conversation-scoped one with a runId', () => {
    expect(
      published.check('ClientEvent', envelope('run.completed', { payload: { stepCount: 1 } })),
    ).not.toStrictEqual([])
    expect(
      published.check(
        'ClientEvent',
        envelope('path.moved', { runId: 'run_1', payload: { toNodeId: 'node_1' } }),
      ),
    ).not.toStrictEqual([])
  })
})

describe('the schema against the client projection', () => {
  const catalog = everyForwardedType()

  it('lists exactly the types the projection forwards', () => {
    const forwarded = new Set(catalog.map((event) => event.type))
    expect([...forwarded].toSorted()).toStrictEqual([...strict.knownTypes].toSorted())
  })

  it.each(catalog.map((event) => [event.type, event] as const))(
    'a projected %s is valid when strict',
    (_type, event) => {
      expect(strict.check('SseFrame', frame(event))).toStrictEqual([])
    },
  )

  it('drops every other type the framework writes', () => {
    const every = new Set<string>([
      ...Object.keys(RUN_EVENT_VERSIONS),
      ...Object.keys(TREE_EVENT_VERSIONS),
      RUN_STATUS_CHANGED,
      TOOL_CALL_EXPIRED,
      CONTEXT_STATE_APPENDED,
      CONTEXT_STATE_DENIED,
      CONVERSATION_AGENT_BOUND,
      CONVERSATION_DELETION_MARKED,
      CONVERSATION_AGENT_BOUND,
    ])
    expect(strict.knownTypes.filter((known) => !every.has(known))).toStrictEqual([])
    const dropped = [...every].filter((type) => !strict.knownTypes.includes(type))
    const forwarded = dropped.filter((type) => {
      const event: WhorlEvent = {
        id: eventId('evt_1'),
        type,
        ev: 1,
        v: 1,
        conversationId: conversationId('conv_1'),
        ts: 0,
        traceId: traceId('trace_1'),
        tenantId: tenantId('tenant_1'),
        initiator: 'system',
        principal: principalId('usr_1'),
        runId: runId('run_1'),
        durability: 'durable',
        seq: 1,
        payload: {},
      }
      return toClientEvent(event) !== undefined
    })
    expect(forwarded).toStrictEqual([])
    // The two transient types that are not model output stay off the client stream.
    expect(dropped).toContain('model.reasoning.delta')
    expect(dropped).toContain('tool.arguments.delta')
  })
})

/**
 * The event with a field an older log can hold added: the response body a
 * tool's own model call got back, or the detail a tool recorded beside its
 * result, both written by whorl 0.4. The strict schema lists neither, so a
 * projection that let one through would fail as an unknown field.
 */
function withLogOnly(event: WhorlEvent): WhorlEvent {
  const internal = inlineText('{"kept":"for the log"}', ['internal'], 'application/json')
  if (event.type === 'model.response.completed') {
    return { ...event, payload: Object.assign({}, event.payload, { response: internal }) }
  }
  if (event.type === 'tool.call.completed') {
    return { ...event, payload: Object.assign({}, event.payload, { detail: internal }) }
  }
  return event
}

describe('the schema against fields an older log holds', () => {
  it.each(
    everyForwardedType()
      .filter((event) => ['model.response.completed', 'tool.call.completed'].includes(event.type))
      .map((event) => [event.type, withLogOnly(event)] as const),
  )('a projected %s is valid when strict and carries none of it', (_type, event) => {
    const projected = frame(event)
    expect(strict.check('SseFrame', projected)).toStrictEqual([])
    expect(JSON.stringify(projected)).not.toContain('for the log')
  })

  it('accepts a run of kind call, which whorl 0.3 and 0.4 wrote for a model call outside any turn', () => {
    const started = everyForwardedType().find((event) => event.type === 'run.started')
    if (started === undefined) throw new Error('no run.started in the catalog')
    const call: WhorlEvent = { ...started, payload: { runKind: 'call' } }
    expect(strict.check('SseFrame', frame(call))).toStrictEqual([])
  })
})

// ── The reference host ──

const ECHO: ReadOnlyTool = {
  name: 'echo',
  description: 'Says back what it was given',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
}
const BROKEN: ReadOnlyTool = { ...ECHO, name: 'broken' }
const APPROVE: ToolDeclaration = {
  name: 'approve',
  description: 'Waits for a person to say yes',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: true,
  honorsIdempotencyKey: false,
  clientSide: true,
}

function asks(id: string, name: string) {
  return {
    toolCallId: toolCallId(id),
    name,
    arguments: inlineText('{"say":"hi"}', ['tool-io'], 'application/json'),
  }
}

/** One HTTP answer, and the `$defs` entry its body must match. */
interface Answer {
  readonly route: string
  readonly status: number
  readonly body: unknown
  readonly headers: Headers
  readonly definition: string
}

/** A raw `fetch` answer, read the way `post` and `get` read theirs. */
async function settled(res: Response): Promise<PostResult> {
  return { status: res.status, body: await res.json(), headers: res.headers }
}

/** Everything one recorded scenario produced. */
interface Recording {
  readonly streams: RawStream[]
  readonly answers: Answer[]
}

const STORM_SKILL = callableSkills(
  [
    {
      name: 'storm-safety',
      description: 'Advice for a storm.',
      calledBy: 'person',
      instructions: () => 'Lead with the warning.',
    },
  ],
  4,
)

const hosts: RunningHost[] = []
const recordings: Recording[] = []

afterEach(async () => {
  for (const recording of recordings) for (const stream of recording.streams) stream.close()
  await Promise.all(hosts.splice(0).map((host) => host.close()))
})

function definitionFor(status: number, body: unknown, ok: string): string {
  if (status === 400 && hasError(body, 'unknown-skill')) return 'UnknownSkill'
  if (status === 406) return 'UnsupportedProtocol'
  if (status === 415) return 'UnsupportedMedia'
  if (status === 409 && hasError(body, 'other-agent')) return 'OtherAgent'
  if (status === 409) return 'StaleHead'
  if (status === 410) return 'Deleted'
  if (status === 403) return 'AccessDenied'
  if (status >= 400) return 'Refusal'
  return ok
}

function hasError(body: unknown, error: string): boolean {
  return typeof body === 'object' && body !== null && 'error' in body && body.error === error
}

/**
 * Starts a host for one scenario, with a conversation-only stream open from
 * the start. `play` drives the scenario. Afterwards a second stream watches
 * the run from the beginning, so every run event is recorded too.
 */
async function record(
  steps: readonly ScriptStep[],
  options: Parameters<typeof startHost>[0],
  play: (context: {
    readonly host: RunningHost
    readonly runId: string
    readonly answer: (route: string, result: PostResult, ok: string) => void
    readonly live: RawStream
  }) => Promise<void>,
): Promise<Recording> {
  const host = await startHost({ adapter: scriptedAdapter(steps), ...options })
  hosts.push(host)
  const recording: Recording = { streams: [], answers: [] }
  recordings.push(recording)
  const answer = (route: string, result: PostResult, ok: string): void => {
    const { status, body, headers } = result
    recording.answers.push({
      route,
      status,
      body,
      headers,
      definition: definitionFor(status, body, ok),
    })
  }

  const live = await openStream(host.baseUrl, 'c1')
  recording.streams.push(live)
  await live.waitFor((frames) => hasEvent(frames, 'caught-up'))
  const sent = await post(host.baseUrl, '/conversations/c1/messages', {
    text: 'hello',
    expectedHeadNodeId: null,
  })
  answer('messages', sent, 'SendMessageAccepted')
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked against the schema with the other answers
  const started = (sent.body as { runId: string }).runId
  await play({ host, runId: started, answer, live })
  await live.waitFor((frames) =>
    frames.some((raw) => {
      const data = parseSseFrame(raw)?.data
      return JSON.stringify(data).includes('"status":"finished"')
    }),
  )

  const replay = await openStream(host.baseUrl, 'c1', { runId: started })
  recording.streams.push(replay)
  await replay.waitFor((frames) => hasEvent(frames, 'caught-up'))
  const state = await get(host.baseUrl, `/runs/${started}`, { conversationId: 'c1' })
  answer('run state', state, 'RunState')
  return recording
}

function recordedTurns(): Promise<Recording[]> {
  return Promise.all([
    // Host-side tools: one completes, one is unknown, one throws.
    record(
      [
        {
          deltas: ['let me ', 'check'],
          toolCalls: [asks('call_echo', 'echo'), asks('call_unknown', 'nowhere')],
        },
        { toolCalls: [asks('call_broken', 'broken')] },
        { deltas: ['it said ', 'hi'] },
      ],
      {
        tools: toolRegistry([
          {
            declaration: ECHO,
            run: (args, { progress }) => {
              progress({ phase: 'echoing', parts: [1, null] })
              return { content: `echo: ${String(args['say'])}` }
            },
          },
          {
            declaration: BROKEN,
            run: () => {
              throw new ToolError('boom', 'it broke')
            },
          },
        ]),
        assembly: { budgetLimit: 100_000, tools: [ECHO, BROKEN] },
      },
      async () => {},
    ),
    // A client-side tool: the run pauses, the client answers, the run resumes.
    record(
      [
        { deltas: ['one moment'], toolCalls: [asks('call_approve', 'approve')] },
        { deltas: ['ok'] },
      ],
      { assembly: { budgetLimit: 100_000, tools: [APPROVE] } },
      async ({ host, runId: run, answer, live }) => {
        await live.waitFor((frames) =>
          frames.some((raw) => JSON.stringify(parseSseFrame(raw)?.data).includes('"paused"')),
        )
        const answered = await post(host.baseUrl, `/runs/${run}/tool-result`, {
          conversationId: 'c1',
          toolCallId: 'call_approve',
          result: { content: 'yes' },
        })
        answer('tool-result', answered, 'RunAccepted')
      },
    ),
    // An approval the user stops in place of answering.
    record(
      [{ toolCalls: [asks('call_approve', 'approve')] }],
      { assembly: { budgetLimit: 100_000, tools: [APPROVE] } },
      async ({ host, runId: run, answer, live }) => {
        await live.waitFor((frames) =>
          frames.some((raw) => JSON.stringify(parseSseFrame(raw)?.data).includes('"paused"')),
        )
        const stopped = await post(host.baseUrl, `/runs/${run}/cancel`, { conversationId: 'c1' })
        answer('cancel', stopped, 'RunAccepted')
      },
    ),
    // A cancel while the model streams, then the writes the tree takes.
    record(
      [{ deltas: ['Once ', 'upon'], hang: true }, { deltas: ['A'] }],
      {},
      async ({ host, runId: run, answer, live }) => {
        await live.waitFor((frames) => hasEvent(frames, 'model.output.delta'))
        const cancelled = await post(host.baseUrl, `/runs/${run}/cancel`)
        answer('cancel', cancelled, 'RunAccepted')
        await live.waitFor((frames) =>
          frames.some((raw) => JSON.stringify(parseSseFrame(raw)?.data).includes('"finished"')),
        )
        const nodes = live.frames
          .map((raw) => parseSseFrame(raw)?.data)
          .filter((data) => JSON.stringify(data).includes('"message.appended"'))
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- read for its node ids only
          .map((data) => (data as { payload: { nodeId: string } }).payload.nodeId)
        const [question, answerNode] = nodes
        const branched = await post(host.baseUrl, '/conversations/c1/branches', {
          text: 'hello, edited',
          expectedHeadNodeId: answerNode,
          fromNodeId: question,
          reason: 'edit',
        })
        answer('branches', branched, 'HeadMoved')
        const stale = await post(host.baseUrl, '/conversations/c1/path', {
          toNodeId: answerNode,
          expectedHeadNodeId: answerNode,
        })
        answer('path', stale, 'HeadMoved')
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the 200 body is checked with the other answers
        const head = (branched.body as { head: string }).head
        const moved = await post(host.baseUrl, '/conversations/c1/path', {
          toNodeId: answerNode,
          expectedHeadNodeId: head,
        })
        answer('path', moved, 'HeadMoved')
        const marked = await post(host.baseUrl, '/conversations/c1/deletion', {
          reason: 'user-request',
        })
        answer('deletion', marked, 'DeletionMarked')
        const refused = await post(host.baseUrl, '/conversations/c1/messages', {
          text: 'are you there?',
          expectedHeadNodeId: answerNode,
        })
        answer('messages', refused, 'SendMessageAccepted')
        // A request that proves no identity is refused before any route runs.
        const anonymous = await fetch(`${host.baseUrl}/conversations/c1/stream`, {
          headers: PROTOCOL_HEADERS,
        })
        answer('stream', await settled(anonymous), 'Refusal')
        // So is one that names no protocol version, or one the host cannot speak.
        const unversioned = await fetch(`${host.baseUrl}/conversations/c1/stream`, {
          headers: IDENTITY_HEADERS,
        })
        answer('stream', await settled(unversioned), 'Refusal')
        const future = await fetch(`${host.baseUrl}/conversations/c1/messages`, {
          method: 'POST',
          headers: { ...IDENTITY_HEADERS, [CLIENT_PROTOCOL_HEADER]: '2' },
          body: '{}',
        })
        answer('messages', await settled(future), 'SendMessageAccepted')
      },
    ),
    // The skills a person may call, one called with a message, and one refused.
    record(
      [{ deltas: ['done'] }, { deltas: ['done again'] }],
      STORM_SKILL === undefined ? {} : { callableSkills: STORM_SKILL },
      async ({ host, answer, live }) => {
        const listed = await fetch(`${host.baseUrl}/conversations/c1/skills`, {
          headers: { ...IDENTITY_HEADERS, ...PROTOCOL_HEADERS },
        })
        answer('skills', await settled(listed), 'SkillList')
        await live.waitFor((frames) =>
          frames.some((raw) => JSON.stringify(parseSseFrame(raw)?.data).includes('"finished"')),
        )
        const head = live.frames
          .map((raw) => parseSseFrame(raw)?.data)
          .filter((data) => JSON.stringify(data).includes('"message.appended"'))
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- read for its node ids only
          .map((data) => (data as { payload: { nodeId: string } }).payload.nodeId)
          .at(-1)
        const send = (skill: string) =>
          post(host.baseUrl, '/conversations/c1/messages', {
            text: '',
            expectedHeadNodeId: head,
            skills: [skill],
          })
        answer('messages', await send('no-such-skill'), 'SendMessageAccepted')
        answer('messages', await send('storm-safety'), 'SendMessageAccepted')
        await live.waitFor((frames) => frames.some((raw) => raw.includes('"storm-safety"')))
        // The browser is sent the skill's name, and never its text.
        expect(live.frames.join('')).not.toContain('Lead with the warning.')
      },
    ),
    // A file uploaded and sent with a message, and a type the host refuses.
    record(
      [{ deltas: ['a cat'] }, { deltas: ['a cat again'] }],
      {},
      async ({ host, answer, live }) => {
        const upload = (bytes: Uint8Array, type: string): Promise<Response> =>
          fetch(`${host.baseUrl}/conversations/c1/blobs?name=cat.png`, {
            method: 'POST',
            headers: { ...IDENTITY_HEADERS, ...PROTOCOL_HEADERS, 'content-type': type },
            body: bytes,
          })
        const stored = await settled(
          await upload(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'image/png'),
        )
        answer('upload', stored, 'UploadedFile')
        answer(
          'upload',
          await settled(await upload(new Uint8Array([1]), 'text/html')),
          'UploadedFile',
        )
        await live.waitFor((frames) =>
          frames.some((raw) => JSON.stringify(parseSseFrame(raw)?.data).includes('"finished"')),
        )
        const heads = live.frames
          .map((raw) => parseSseFrame(raw)?.data)
          .filter((data) => JSON.stringify(data).includes('"message.appended"'))
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- read for its node ids only
          .map((data) => (data as { payload: { nodeId: string } }).payload.nodeId)
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked against the schema with the other answers
        const file = stored.body as { uri: string; mediaType: string; name: string }
        const sent = await post(host.baseUrl, '/conversations/c1/messages', {
          text: 'what is this?',
          expectedHeadNodeId: heads.at(-1),
          files: [{ uri: file.uri, mediaType: file.mediaType, name: file.name }],
        })
        answer('messages', sent, 'SendMessageAccepted')
        await live.waitFor((frames) => frames.some((raw) => raw.includes('"kind":"ref"')))
      },
    ),
    // The conversation list, and a conversation the host keeps this caller out of.
    record(
      [{ deltas: ['noted'] }],
      {
        agent: 'notes',
        canAccess: ({ conversationId: id }) => id !== 'private',
      },
      async ({ host, answer }) => {
        answer(
          'list',
          await get(host.baseUrl, '/conversations', { limit: '1' }),
          'ConversationList',
        )
        const denied = await post(host.baseUrl, '/conversations/private/messages', {
          text: 'let me in',
          expectedHeadNodeId: null,
        })
        answer('messages', denied, 'SendMessageAccepted')
      },
    ),
    // A host with a named agent binds the conversation, and refuses a message
    // that names another agent.
    record([{ deltas: ['sunny'] }], { agent: 'weather' }, async ({ host, answer }) => {
      const refused = await post(host.baseUrl, '/conversations/c1/messages', {
        text: 'take a note',
        expectedHeadNodeId: null,
        agent: 'notes',
      })
      answer('messages', refused, 'SendMessageAccepted')
    }),
  ])
}

/** The type a frame's event names, or undefined for caught-up and unreadable frames. */
function frameType(raw: string): string | undefined {
  const parsed = parseSseFrame(raw)
  if (parsed === undefined || parsed.event === 'caught-up') return undefined
  return parsed.event
}

/** Every framing rule `raw` breaks. Empty when it keeps them all. */
function frameProblems(raw: string): string[] {
  const lines = raw.split('\n')
  const parsed = parseSseFrame(raw)
  if (parsed === undefined) return ['the frame does not parse']
  const problems: string[] = []
  const idLine = lines.find((line) => line.startsWith('id: '))
  const shaped = {
    event: parsed.event,
    ...(idLine === undefined ? {} : { id: Number(idLine.slice('id: '.length)) }),
    data: parsed.data,
  }
  problems.push(...strict.check('SseFrame', shaped))
  // One data line per frame, so a client may read the frame line by line.
  if (lines.filter((line) => line.startsWith('data: ')).length !== 1) {
    problems.push('a frame must have exactly one data line')
  }
  if (parsed.event === 'caught-up') {
    if (idLine !== undefined) problems.push('caught-up carries no id')
    return problems
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- validated as a ClientEvent above, and a failure is already listed
  const event = parsed.data as { type?: unknown; durability?: unknown; seq?: unknown }
  if (parsed.event !== event.type) problems.push('the event line must equal data.type')
  if (event.durability === 'durable' && shaped.id !== event.seq) {
    problems.push("a durable frame's id must equal its seq")
  }
  if (event.durability === 'transient' && idLine !== undefined) {
    problems.push('a transient frame carries no id')
  }
  return problems
}

/**
 * Types the recorded turns never produce. The reference host has no emitter
 * for the first two, and the last two need an expiry sweep or a compaction
 * run, which these turns do not set up. The typed catalog above still holds
 * each of them to the schema.
 */
const NOT_RECORDED = [
  'context.compacted',
  'run.cancelled',
  'tool.call.authorized',
  'tool.call.expired',
]

describe('the schema against the reference host', () => {
  it('holds every frame and every answer to the strict schema and the framing rules', async () => {
    const turns = await recordedTurns()
    const seen = new Set<string>()
    const statuses = new Set<number>()

    // Every broken rule is collected as a line of text, so one failure shows
    // all of them at once, each next to the frame or answer that broke it.
    const problems: string[] = []
    for (const recording of turns) {
      for (const answer of recording.answers) {
        statuses.add(answer.status)
        for (const error of strict.check(answer.definition, answer.body)) {
          problems.push(`${answer.route} answer: ${error}`)
        }
        const version = answer.headers.get(CLIENT_PROTOCOL_HEADER)
        if (version !== String(CLIENT_PROTOCOL_VERSION)) {
          problems.push(`${answer.route} answer: ${CLIENT_PROTOCOL_HEADER} is ${String(version)}`)
        }
      }
      for (const stream of recording.streams) {
        if (stream.headers.get('content-type') !== 'text/event-stream') {
          problems.push(`stream content-type: ${String(stream.headers.get('content-type'))}`)
        }
        const version = stream.headers.get(CLIENT_PROTOCOL_HEADER)
        if (version !== String(CLIENT_PROTOCOL_VERSION)) {
          problems.push(`stream: ${CLIENT_PROTOCOL_HEADER} is ${String(version)}`)
        }
        let caughtUp = 0
        for (const raw of stream.frames) {
          problems.push(...frameProblems(raw).map((problem) => `${problem}\n  in: ${raw}`))
          if (parseSseFrame(raw)?.event === 'caught-up') caughtUp += 1
          const type = frameType(raw)
          if (type !== undefined) seen.add(type)
        }
        if (caughtUp !== 1) problems.push(`a connection had ${caughtUp} caught-up frames`)
      }
    }
    expect(problems).toStrictEqual([])

    expect([...statuses].toSorted((a, b) => a - b)).toStrictEqual([
      200, 201, 202, 400, 401, 403, 406, 409, 410, 415,
    ])
    const unseen = strict.knownTypes.filter((type) => !seen.has(type)).toSorted()
    expect(unseen).toStrictEqual(NOT_RECORDED)
  }, 30_000)
})
