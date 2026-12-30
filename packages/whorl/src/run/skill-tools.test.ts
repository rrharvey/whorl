/**
 * Tools a skill holds back: off on every step until the skill is loaded, then
 * offered like any other.
 */

import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '../conversation/index.js'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type RunId,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { toolRegistry, type ReadOnlyTool, type ToolHandler } from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { CONTEXT_ASSEMBLED, type ContextAssembledPayload } from './events.js'
import { fakeModel } from './fake-model.js'
import { runTurn, type TurnRequest } from './loop.js'
import { readStream } from './read.js'
import type { ProviderRequest, Renderer } from './render.js'
import { markSkill } from './skills.js'
import type { StepContext } from './step-settings.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_skill_tools'),
}
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}
const NOW = 1_770_000_000_000

const declaration = (name: string, keepNewestResults?: number): ReadOnlyTool => ({
  name,
  description: `the ${name} tool`,
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
  ...(keepNewestResults === undefined ? {} : { keepNewestResults }),
})

const handler = (decl: ReadOnlyTool, content: () => string): ToolHandler => ({
  declaration: decl,
  run: () => Promise.resolve({ content: content() }),
})

const call = (id: string, name: string, args = '{}') => ({
  toolCallId: toolCallId(id),
  name,
  arguments: inlineText(args, ['tool-io'], 'application/json'),
})

const LOAD = call('call_load', 'load_skill', '{"name":"storm-safety"}')
const SHELTER = call('call_shelter', 'find_shelter')

const SKILLS = [
  { name: 'storm-safety', description: 'Severe weather advice.', tools: ['find_shelter'] },
]

const opened: StorageDriver[] = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function asked(): Promise<{ store: StorageDriver; conversation: ConversationWriter }> {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => NOW,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('is there a storm coming?')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { store, conversation }
}

/** A renderer that remembers which tools each step offered. */
function watchingTools(): { renderer: Renderer; offered: string[][] } {
  const offered: string[][] = []
  return {
    offered,
    renderer: {
      providerId: 'fake',
      version: 'fake/json@1',
      render(input): ProviderRequest {
        offered.push(input.tools.map((tool) => tool.name))
        return {
          providerId: 'fake',
          model: input.model,
          rendererVersion: 'fake/json@1',
          body: new TextEncoder().encode(JSON.stringify({ tools: input.tools.length })),
          modelSettings: input.modelSettings,
        }
      },
    },
  }
}

function request(
  store: StorageDriver,
  conversation: ConversationWriter,
  over: Partial<TurnRequest>,
): TurnRequest {
  const { renderer } = watchingTools()
  return {
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system' },
    renderer,
    adapter: fakeModel(),
    model: 'base-model',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000, skills: SKILLS },
    tools: toolRegistry([
      handler(declaration('get_forecast'), () => 'rain'),
      handler(declaration('find_shelter'), () => 'the library on Main Street'),
      handler(declaration('load_skill', 4), () =>
        markSkill('storm-safety', '1', 'Lead with the warning.'),
      ),
    ]),
    now: () => NOW,
    ...over,
  }
}

async function recipes(store: StorageDriver, runId: RunId): Promise<ContextAssembledPayload[]> {
  const events: readonly DurableEvent[] = await readStream(store, { scope: 'run', ...SCOPE, runId })
  return (
    events
      .filter((event) => event.type === CONTEXT_ASSEMBLED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as ContextAssembledPayload)
  )
}

describe('a tool a skill holds back', () => {
  it('is offered only from the step after its skill loads', async () => {
    const { store, conversation } = await asked()
    const { renderer, offered } = watchingTools()
    const result = await runTurn(
      request(store, conversation, {
        renderer,
        adapter: fakeModel([{ toolCalls: [LOAD] }, { toolCalls: [SHELTER] }, {}]),
      }),
    )
    expect(result.status).toBe('completed')
    expect(offered).toStrictEqual([
      ['get_forecast', 'load_skill'],
      ['get_forecast', 'find_shelter', 'load_skill'],
      ['get_forecast', 'find_shelter', 'load_skill'],
    ])
    const [first] = await recipes(store, result.runId)
    expect(first?.toolSchemaVersions).toStrictEqual(['get_forecast@1', 'load_skill@1'])
    expect(first?.skills).toMatchObject({
      value: [{ name: 'storm-safety', tools: ['find_shelter'] }],
    })
  })

  it('denies a call made before the skill loads, and names the skill to load', async () => {
    const { store, conversation } = await asked()
    let ran = 0
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel([{ toolCalls: [SHELTER] }, {}]),
        tools: toolRegistry([
          handler(declaration('find_shelter'), () => {
            ran += 1
            return 'the library'
          }),
          handler(declaration('load_skill', 4), () => 'unused'),
        ]),
      }),
    )
    expect(result.status).toBe('completed')
    expect(ran).toBe(0)
    const events = await readStream(store, { scope: 'run', ...SCOPE, runId: result.runId })
    const denied = events.find((event) => event.type === 'tool.call.denied')
    expect(denied?.payload).toMatchObject({
      code: 'tool-not-offered',
      message:
        'find_shelter is offered only once one of these skills is loaded: storm-safety. Load one with load_skill first',
    })
  })

  it('is offered from the first step when the user called its skill', async () => {
    const { store, conversation } = await asked()
    const skills = [
      {
        name: 'storm-safety',
        version: '1',
        content: inlineText(markSkill('storm-safety', '1', 'Lead with the warning.')),
      },
    ]
    const sent = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: conversation.head,
      role: 'user',
      parts: [],
      skills,
    })
    expect(sent.ok).toBe(true)
    const { renderer, offered } = watchingTools()
    await runTurn(request(store, conversation, { renderer }))
    expect(offered).toStrictEqual([['get_forecast', 'find_shelter', 'load_skill']])
  })

  it('tells the model it cannot load the skill when only a person can call it', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        adapter: fakeModel([{ toolCalls: [SHELTER] }, {}]),
        assembly: {
          budgetLimit: 100_000,
          skills: [
            {
              name: 'storm-safety',
              description: 'Advises on a severe weather warning.',
              calledBy: 'person',
              tools: ['find_shelter'],
            },
          ],
        },
      }),
    )
    const events = await readStream(store, { scope: 'run', ...SCOPE, runId: result.runId })
    const denied = events.find((event) => event.type === 'tool.call.denied')
    expect(denied?.payload).toMatchObject({
      code: 'tool-not-offered',
      message:
        'find_shelter is offered only once the user calls the skill it belongs to. You cannot load that skill yourself',
    })
  })

  it('stays off when the step settings name it, and the settings see what is on offer', async () => {
    const { store, conversation } = await asked()
    const { renderer, offered } = watchingTools()
    const seen: StepContext[] = []
    const result = await runTurn(
      request(store, conversation, {
        renderer,
        stepSettings: (step) => {
          seen.push(step)
          return { tools: ['find_shelter', 'load_skill'] }
        },
      }),
    )
    expect(result.status).toBe('completed')
    expect(seen[0]?.offeredTools).toStrictEqual(['get_forecast', 'load_skill'])
    expect(offered).toStrictEqual([['load_skill']])
  })

  it('fails the step when the settings force a call to it', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        stepSettings: () => ({ toolChoice: { kind: 'tool', name: 'find_shelter' } }),
      }),
    )
    expect(result).toMatchObject({ status: 'failed', code: 'tool-choice-not-offered' })
  })

  it('throws before the run starts when a skill names a tool the run does not declare', async () => {
    const { store, conversation } = await asked()
    await expect(
      runTurn(
        request(store, conversation, {
          assembly: {
            budgetLimit: 100_000,
            skills: [{ name: 'storm-safety', description: 'x', tools: ['find_shelterr'] }],
          },
        }),
      ),
    ).rejects.toThrow(/names the tool find_shelterr/u)
  })
})
