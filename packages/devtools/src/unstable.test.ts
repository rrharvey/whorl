/**
 * `whorl-dev` asks a step settings function and each resolver twice, and stops
 * the turn when the two answers differ. These send a message the way the dev
 * tools server does, then read what the run wrote.
 */

import { runId } from '@rharvey/whorl/events'
import {
  inlineText,
  readStream,
  type ProposalHook,
  type Resolver,
  type StepSettingsFunction,
  type TurnRequest,
} from '@rharvey/whorl/run'
import { proposalHookRegistry, resolverRegistry } from '@rharvey/whorl/run/advanced'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clockTools,
  context,
  jsonRenderer,
  MODEL_SETTINGS,
  SCOPE,
  scriptedModel,
  SECRET_HASH_KEY,
} from './fixtures.test-support.js'
import type { HostOptions } from './host.js'
import { ConversationWriters, sendMessage } from './send.js'

let driver: SqliteDriver
let writers: ConversationWriters

beforeEach(() => {
  driver = new SqliteDriver({ path: ':memory:' })
  writers = new ConversationWriters(driver, SECRET_HASH_KEY)
})

afterEach(async () => {
  await writers.close()
  await driver.close()
})

/** Sends one message to a two-step agent and returns how its run ended. */
async function turn(
  over: Partial<HostOptions> & Pick<TurnRequest, 'sink'>,
): Promise<{ readonly type: string; readonly payload: unknown }> {
  const host: HostOptions = {
    renderer: jsonRenderer,
    adapter: scriptedModel([
      { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
      { text: 'it is noon' },
    ]),
    model: 'fake-model',
    modelSettings: MODEL_SETTINGS,
    assembly: { budgetLimit: 100_000 },
    tools: clockTools().registry,
    secretHashKey: SECRET_HASH_KEY,
    ...over,
  }
  const sent = await sendMessage(driver, writers, host, SCOPE, context(), {
    text: 'what time is it?',
    expectedHeadNodeId: undefined,
  })
  if (!sent.ok) throw new Error(`the message did not land: ${sent.reason}`)
  // Waits for the turn, which the send started and did not wait for.
  await writers.close()
  const events = await readStream(driver, { scope: 'run', ...SCOPE, runId: runId(sent.runId) })
  const last = events.at(-1)
  if (last === undefined) throw new Error('the run wrote nothing')
  return { type: last.type, payload: last.payload }
}

/** A reply schema as a schema library makes one: an object full of functions. */
const schemaOf = (field: string) => ({
  '~standard': {
    version: 1 as const,
    vendor: 'made-up',
    validate: (value: unknown) => ({ value }),
    jsonSchema: {
      input: () => ({
        type: 'object',
        properties: { [field]: { type: 'string' } },
        required: [field],
        additionalProperties: false,
      }),
    },
  },
})

describe('step settings asked twice', () => {
  it('fails the step and names what changed when the answers differ', async () => {
    let calls = 0
    const stepSettings: StepSettingsFunction = () => {
      calls += 1
      return { model: calls % 2 === 0 ? 'small' : 'large', modelSettings: MODEL_SETTINGS }
    }
    const ended = await turn({ stepSettings })
    expect(ended).toMatchObject({
      type: 'run.failed',
      payload: {
        code: 'unstable-step-settings',
        message: expect.stringContaining('for step 0: model changed'),
      },
    })
  })

  it('names a setting only one of the answers had', async () => {
    let calls = 0
    const ended = await turn({
      stepSettings: () => {
        calls += 1
        return calls === 1 ? {} : { toolChoice: { kind: 'none' } }
      },
    })
    expect(ended.payload).toMatchObject({ message: expect.stringContaining('toolChoice changed') })
  })

  it('checks every step, not only the first', async () => {
    let calls = 0
    const ended = await turn({
      stepSettings: ({ stepIndex }) => {
        calls += 1
        return stepIndex === 0 ? {} : { model: `model-${calls}` }
      },
    })
    expect(ended.payload).toMatchObject({ message: expect.stringContaining('for step 1') })
  })

  it('lets a function that decides only from its input through', async () => {
    const ended = await turn({
      stepSettings: ({ stepIndex }) => ({
        model: stepIndex === 0 ? 'small' : 'large',
        systemPrompt: { text: 'be terse', version: 'terse@1' },
      }),
    })
    expect(ended.type).toBe('run.completed')
  })

  it('compares a reply schema by the shape it describes, not by its functions', async () => {
    const adapter = scriptedModel([{ text: '{"time":"noon"}' }])
    // Built anew on every call, so its functions are never the same ones.
    const steady = await turn({ adapter, stepSettings: () => ({ replySchema: schemaOf('time') }) })
    expect(steady.type).toBe('run.completed')
  })

  it('catches a reply schema whose shape changes', async () => {
    let calls = 0
    const ended = await turn({
      stepSettings: () => {
        calls += 1
        const properties = { [`field${calls}`]: { type: 'string' } }
        return { replySchema: { type: 'object', properties, additionalProperties: false } }
      },
    })
    expect(ended.payload).toMatchObject({ message: expect.stringContaining('replySchema changed') })
  })
})

function withNote(resolve: Resolver['resolve']): Partial<HostOptions> {
  const pinNote: ProposalHook = {
    id: 'pin-note',
    version: '1',
    async run(ctx) {
      if (ctx.stepIndex !== 0) return
      await ctx.propose({
        op: 'state.set',
        slot: 'pinned-note',
        scope: 'run',
        initiator: 'system',
        member: { kind: 'ref', ref: 'groceries', versionId: 'v1' },
      })
    },
  }
  return {
    hooks: proposalHookRegistry([pinNote]),
    slots: {
      declarations: [
        {
          name: 'pinned-note',
          shape: 'register',
          member: 'ref',
          resolver: 'notes',
          scope: 'run',
          addBy: ['system'],
          removeBy: ['system'],
          onRemoved: 'silent',
        },
      ],
      resolvers: resolverRegistry([{ id: 'notes', version: '1', resolve }]),
    },
  }
}

describe('resolvers asked twice', () => {
  it('lets a resolver say what it is doing, and hears it once however often it asks', async () => {
    const said: unknown[] = []
    const heard: unknown[] = []
    const ended = await turn({
      ...withNote((ref, _versionId, { progress }) => {
        said.push(ref)
        progress(`reading ${ref}`)
        return Promise.resolve(inlineText('eggs'))
      }),
      sink: (event) => {
        if (event.type === 'run.progress') heard.push(event.payload.data)
      },
    })
    expect(ended.type).toBe('run.completed')
    // Written once, then read on two steps, and checked a second time once.
    expect(said).toHaveLength(4)
    expect(heard).toStrictEqual(['reading groceries', 'reading groceries', 'reading groceries'])
  })

  it('fails the turn when a resolver gives two answers for one version', async () => {
    let reads = 0
    const ended = await turn(
      withNote(() => {
        reads += 1
        return Promise.resolve(inlineText(`eggs, read ${reads} times`))
      }),
    )
    expect(ended).toMatchObject({
      type: 'run.failed',
      payload: {
        code: 'unstable-resolver',
        message: expect.stringContaining('resolver "notes" gave two different answers'),
      },
    })
    expect(JSON.stringify(ended.payload)).not.toContain('eggs')
  })

  it('asks twice once a turn, and lets a steady resolver through', async () => {
    let reads = 0
    const ended = await turn(
      withNote(() => {
        reads += 1
        return Promise.resolve(inlineText('eggs, flour, milk'))
      }),
    )
    expect(ended.type).toBe('run.completed')
    // Twice when the hook writes the reference, then once for each of two steps.
    expect(reads).toBe(4)
  })
})
