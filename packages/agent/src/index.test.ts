import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelAdapter, Renderer } from '@rharvey/whorl-run'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgent } from './index.js'
import { tool } from './tool.js'

const RENDERER: Renderer = {
  providerId: 'fake',
  version: '1',
  render: () => {
    throw new Error('not called in these tests')
  },
}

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
})
