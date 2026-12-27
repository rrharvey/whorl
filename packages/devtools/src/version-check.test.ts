import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  inlineText,
  type AgentRunConfig,
  type Guardrail,
  type ProposalHook,
  type Resolver,
} from '@rharvey/whorl/run'
import { proposalHookRegistry, resolverRegistry } from '@rharvey/whorl/run/advanced'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { jsonRenderer, MODEL_SETTINGS, scriptedModel } from './fixtures.test-support.js'
import { checkVersions, versionsPath } from './version-check.js'

let directory: string
let db: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'whorl-versions-'))
  db = join(directory, 'agent.db')
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

function config(more: Partial<AgentRunConfig> = {}): AgentRunConfig {
  return {
    renderer: jsonRenderer,
    adapter: scriptedModel([]),
    model: 'fake-model',
    modelSettings: MODEL_SETTINGS,
    assembly: { budgetLimit: 1000 },
    ...more,
  }
}

const prompt = (text: string, version?: string): AgentRunConfig =>
  config({
    assembly: {
      budgetLimit: 1000,
      systemPrompt: { text, ...(version === undefined ? {} : { version }) },
    },
  })

const hook = (run: ProposalHook['run'], version = '1'): AgentRunConfig =>
  config({ hooks: proposalHookRegistry([{ id: 'profile', version, run }]) })

const guardrail = (more: Partial<Guardrail>): AgentRunConfig =>
  config({
    guardrails: [{ id: 'tone', version: '1', check: () => ({ verdict: 'allow' }), ...more }],
  })

const resolver = (resolve: Resolver['resolve']): AgentRunConfig =>
  config({
    slots: {
      declarations: [
        {
          name: 'notes',
          shape: 'register',
          member: 'ref',
          resolver: 'note',
          scope: 'run',
          addBy: ['system'],
          removeBy: ['system'],
          onRemoved: 'silent',
        },
      ],
      resolvers: resolverRegistry([{ id: 'note', version: '1', resolve }]),
    },
  })

const quiet: ProposalHook['run'] = async () => {}
const loud: ProposalHook['run'] = async () => {
  await Promise.resolve('changed')
}

describe('checkVersions', () => {
  it.each([
    ['the system prompt', prompt('Be brief.', 'notes@1'), prompt('Be thorough.', 'notes@1')],
    ['hook "profile"', hook(quiet), hook(loud)],
    [
      'resolver "note"',
      resolver(async () => inlineText('a')),
      resolver(async () => inlineText('b')),
    ],
    [
      'guardrail "tone"',
      guardrail({}),
      guardrail({ check: () => ({ verdict: 'replace', text: 'No.' }) }),
    ],
    ['guardrail "tone"', guardrail({}), guardrail({ covers: () => false })],
  ])('reports a change to %s under the same version, once', (name, before, after) => {
    expect(checkVersions(db, before)).toEqual([])
    expect(checkVersions(db, before)).toEqual([])
    const messages = checkVersions(db, after)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain(`${name} changed but its version is still`)
    expect(checkVersions(db, after)).toEqual([])
  })

  it('says nothing when the version was bumped too', () => {
    checkVersions(db, hook(quiet, '1'))
    expect(checkVersions(db, hook(loud, '2'))).toEqual([])
  })

  it('says nothing about a prompt labeled from its text, and keeps no record of it', () => {
    checkVersions(db, prompt('Be brief.'))
    expect(checkVersions(db, prompt('Be thorough.'))).toEqual([])
    checkVersions(db, prompt('Be brief.', 'sha256:0123456789ab'))
    expect(readdirSync(directory)).toEqual([])
  })

  it('reads the deprecated single guardrail', () => {
    const one = (check: Guardrail['check']): AgentRunConfig =>
      config({ guardrail: { id: 'tone', version: '1', check } })
    checkVersions(
      db,
      one(() => ({ verdict: 'allow' })),
    )
    expect(
      checkVersions(
        db,
        one(() => ({ verdict: 'replace', text: 'No.' })),
      ),
    ).toHaveLength(1)
  })

  it('keeps two agents on one database apart', () => {
    checkVersions(db, { ...hook(quiet), agent: 'weather' })
    expect(checkVersions(db, { ...hook(loud), agent: 'notes' })).toEqual([])
  })

  it('names the agent when several are checked at once', () => {
    const agents = (check: typeof quiet) => [
      { ...hook(check), agent: 'weather' },
      { ...hook(quiet), agent: 'notes' },
    ]
    expect(checkVersions(db, ...agents(quiet))).toEqual([])
    const messages = checkVersions(db, ...agents(loud))
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(/^weather: /)
  })

  it('keeps hashes in the file, never the prompt', () => {
    checkVersions(db, prompt('my private words', 'notes@1'))
    expect(readFileSync(versionsPath(db), 'utf8')).not.toContain('private')
  })

  it.each(['not json', 'null', '[1, 2]'])('starts over from a damaged file: %s', (text) => {
    writeFileSync(versionsPath(db), text)
    expect(checkVersions(db, hook(quiet))).toEqual([])
    expect(checkVersions(db, hook(loud))).toHaveLength(1)
  })

  it('writes no file for an in-memory database', () => {
    expect(checkVersions(':memory:', hook(quiet))).toEqual([])
    expect(checkVersions(':memory:', hook(loud))).toEqual([])
  })

  it('reports a file it cannot write, and carries on', () => {
    const messages = checkVersions(join(directory, 'missing', 'agent.db'), hook(quiet))
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('could not save')
  })
})
