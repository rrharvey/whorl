import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  GuardrailInput,
  ModelAdapter,
  ProposalHookContext,
  Renderer,
} from '@rrharvey/whorl-run'
import type { ToolContext } from '@rrharvey/whorl-tools'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  agentServeConfig,
  createAgent,
  createHostRecorder,
  defineAgent,
  staticPriceSheet,
  type HostRecordContext,
  type HostRecordsProvider,
} from './index.js'
import { tool } from './tool.js'

const RENDERER: Renderer = {
  providerId: 'fake',
  version: '1',
  render: () => {
    throw new Error('not called in these tests')
  },
}

const STEP_SETTINGS = (): { model: string } => ({ model: 'other-model' })

const ADAPTER: ModelAdapter = {
  providerId: 'fake',
  send: () => {
    throw new Error('not called in these tests')
  },
}

describe('createAgent', () => {
  let dir: string
  let db: string

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    dir = await mkdtemp(join(tmpdir(), 'whorl-agent-create-'))
    db = join(dir, 'agent.db')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  it('fills in the db path and the sampling and budget defaults', () => {
    const config = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'be terse',
    })
    expect(config.db).toBe('data/agent.db')
    expect(config.hostOptions.sampling).toEqual({ maxOutputTokens: 1024, effort: 'low' })
    expect(config.hostOptions.assembly.budgetLimit).toBe(200_000)
    expect(config.hostOptions.assembly.systemPrompt).toEqual({
      text: 'be terse',
      version: 'agent@1',
    })
  })

  it('passes a step-settings function through to the host, and leaves the key out without one', () => {
    const config = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'be terse',
      stepSettings: STEP_SETTINGS,
    })
    expect(config.hostOptions.stepSettings).toBe(STEP_SETTINGS)
    expect(
      createAgent({ renderer: RENDERER, adapter: ADAPTER, model: 'm', systemPrompt: 'p' })
        .hostOptions,
    ).not.toHaveProperty('stepSettings')
  })

  it('honors an explicit db, budget, sampling, and prompt version', () => {
    const config = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'be terse',
      systemPromptVersion: 'recipe@3',
      db,
      budgetLimit: 50_000,
      sampling: { maxOutputTokens: 256, effort: 'high' },
    })
    expect(config.db).toBe(db)
    expect(config.hostOptions.sampling).toEqual({ maxOutputTokens: 256, effort: 'high' })
    expect(config.hostOptions.assembly.budgetLimit).toBe(50_000)
    expect(config.hostOptions.assembly.systemPrompt?.version).toBe('recipe@3')
  })

  it('omits tools when none are given, and registers them when they are', () => {
    const bare = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'be terse',
      db,
    })
    expect(bare.hostOptions.tools).toBeUndefined()

    const withTool = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'be terse',
      db: join(dir, 'other.db'),
      tools: [
        tool({
          name: 'ping',
          description: 'pings',
          inputSchema: { type: 'object' },
          run: () => 'pong',
        }),
      ],
    })
    expect(withTool.hostOptions.tools?.get('ping')).toBeDefined()
    expect(withTool.hostOptions.tools?.declarations).toHaveLength(1)
  })

  it('generates a secret hash key beside the db and reuses it on a second call', () => {
    const first = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'be terse',
      db,
    })
    const second = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'be terse',
      db,
    })
    expect(second.hostOptions.secretHashKey.id).toBe(first.hostOptions.secretHashKey.id)
  })

  it('hands whorl-dev the price sheet, and leaves it out without one', () => {
    const prices = staticPriceSheet({
      version: 'notes-prices@1',
      prices: { 'fake/fake-model': { inputPerMillion: 1, outputPerMillion: 2 } },
    })
    const base = {
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'p',
      db,
    }
    expect(createAgent({ ...base, prices }).prices).toBe(prices)
    expect('prices' in createAgent(base)).toBe(false)
  })

  it('carries a host records provider into what whorl-dev loads, and leaves it out when none is given', () => {
    const hostRecords = vi.fn<HostRecordsProvider>(async () => [])
    const base = {
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'p',
      db,
    }
    expect(createAgent({ ...base, hostRecords }).hostRecords).toBe(hostRecords)
    expect('hostRecords' in createAgent(base)).toBe(false)
  })

  it("takes a tool's, a reply check's and a hook's context as a recorder's context", () => {
    expectTypeOf<ToolContext>().toExtend<HostRecordContext>()
    expectTypeOf<GuardrailInput>().toExtend<HostRecordContext>()
    expectTypeOf<ProposalHookContext>().toExtend<HostRecordContext>()
  })

  it('carries a host recorder into what whorl-dev loads, and leaves it out when none is given', () => {
    const hostRecorder = createHostRecorder()
    const base = {
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'p',
      db,
    }
    expect(createAgent({ ...base, hostRecorder }).hostRecorder).toBe(hostRecorder)
    expect('hostRecorder' in createAgent(base)).toBe(false)
  })

  it('carries the readers a delete waits for, even an empty list', () => {
    const base = {
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'p',
      db,
    }
    expect(createAgent({ ...base, readers: ['metrics'] }).readers).toEqual(['metrics'])
    expect(createAgent({ ...base, readers: [] }).readers).toEqual([])
    expect('readers' in createAgent(base)).toBe(false)
  })

  it('places a definition in whorl-dev the same way createAgent does', () => {
    const weather = defineAgent({ model: 'fake-model', systemPrompt: 'be terse', maxSteps: 3 })
    const config = agentServeConfig(weather, { renderer: RENDERER, adapter: ADAPTER, db })
    expect(config.db).toBe(db)
    expect(config.hostOptions.renderer).toBe(RENDERER)
    expect(config.hostOptions.assembly.maxSteps).toBe(3)
    const { secretHashKey: _, ...rest } = config.hostOptions
    const { secretHashKey: __, ...viaCreate } = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      model: 'fake-model',
      systemPrompt: 'be terse',
      maxSteps: 3,
      db,
    }).hostOptions
    expect(rest).toEqual(viaCreate)
  })

  it('carries the name, the slots and the hooks into what whorl-dev loads', () => {
    const config = createAgent({
      renderer: RENDERER,
      adapter: ADAPTER,
      name: 'notes',
      model: 'fake-model',
      systemPrompt: 'be terse',
      slots: [
        {
          name: 'settings',
          shape: 'register',
          member: 'value',
          scope: 'conversation',
          addBy: ['system'],
          removeBy: ['system'],
          onRemoved: 'silent',
        },
      ],
      hooks: [{ id: 'load-settings', version: '1', run: () => Promise.resolve() }],
      db,
    })
    expect(config.hostOptions.agent).toBe('notes')
    expect(config.hostOptions.slots?.declarations.map((slot) => slot.name)).toEqual(['settings'])
    expect(config.hostOptions.hooks?.hooks.map((hook) => hook.id)).toEqual(['load-settings'])
  })
})
