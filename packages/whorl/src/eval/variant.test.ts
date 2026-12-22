/**
 * What a variant does to a configuration, and what it refuses to do.
 *
 * The interesting cases are all about a field the delta did not name: it has to
 * come through untouched, including when the delta arrived as JSON and carries
 * a key holding `undefined`. A spread would let that key through, and
 * `budgetLimit: undefined` fails the turn rather than falling back.
 */

import type {
  AssemblyConfig,
  AssemblyPolicy,
  Estimator,
  ModelAdapter,
  ModelResponse,
  ProviderRequest,
  RenderInput,
  Renderer,
  ResolverRegistry,
  StepSettingsFunction,
} from '../run/index.js'
import type { SlotDeclaration } from '../slots/index.js'
import { toolRegistry, type ToolDeclaration, type ToolEvalSpec } from '../tools/index.js'
import { describe, expect, it } from 'vitest'
import {
  applyVariant,
  checkSpecsAgainstTools,
  VariantError,
  type VariantCatalog,
  type VariantConfig,
  type VariantDelta,
} from './variant.js'

function adapter(providerId: string): ModelAdapter {
  return {
    providerId,
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    async send(): Promise<ModelResponse> {
      return {
        parts: [],
        deltaCount: 0,
        stopReason: 'end',
        usage: { normalized: { inputTokens: 0, outputTokens: 0 }, provider: {} },
      }
    },
  }
}

function renderer(version: string): Renderer {
  return {
    providerId: 'fake',
    version,
    render(input: RenderInput): ProviderRequest {
      return {
        providerId: 'fake',
        model: input.model,
        rendererVersion: version,
        body: new Uint8Array(),
        modelSettings: input.modelSettings,
      }
    },
  }
}

const CHARS_8: Estimator = { version: 'chars-8@1', measure: (bytes) => Math.ceil(bytes / 8) }
const CHARS_2: Estimator = { version: 'chars-2@1', measure: (bytes) => Math.ceil(bytes / 2) }

/** Nothing here calls either of these. Applying a variant only ever moves the reference. */
const POLICY: AssemblyPolicy = {
  id: 'host/tight',
  version: 2,
  decide: () => {
    throw new Error('not called')
  },
  replay: () => {
    throw new Error('not called')
  },
}

const RESOLVERS: ResolverRegistry = { get: () => undefined }

const SEARCH_SPEC: ToolEvalSpec = {
  identityFields: ['query'],
  incidentalFields: [],
  allowPositionalMatch: false,
  safeToReplayLive: false,
  defaultMissPolicy: 'fail',
}

const PAY_SPEC: ToolEvalSpec = {
  identityFields: ['amount'],
  incidentalFields: [],
  allowPositionalMatch: false,
  defaultMissPolicy: 'fail',
}

const ASSEMBLY: AssemblyConfig = {
  systemPrompt: { text: 'be helpful', version: 'sp@1' },
  budgetLimit: 1000,
  maxSteps: 6,
  includeDate: true,
  placementPolicy: 'substitute',
  estimator: CHARS_8,
}

const SLOT: SlotDeclaration = {
  name: 'facts',
  shape: 'register',
  scope: 'conversation',
  member: 'value',
  addBy: ['system'],
  removeBy: ['system'],
  onRemoved: 'silent',
}

const BASE: VariantConfig = {
  renderer: renderer('fake/json@1'),
  adapter: adapter('anthropic'),
  model: 'claude-sonnet-5',
  modelSettings: { maxOutputTokens: 1024, temperature: 1 },
  assembly: ASSEMBLY,
  specs: new Map([['search', SEARCH_SPEC]]),
  slots: { declarations: [SLOT] },
}

const CHEAP_FIRST: StepSettingsFunction = ({ stepIndex }) =>
  stepIndex === 0 ? { model: 'claude-haiku-5' } : {}

const CATALOG: VariantCatalog = {
  adapters: { openai: adapter('openai') },
  renderers: { terse: renderer('fake/terse@2') },
  policies: { tight: POLICY },
  estimators: { 'chars-2': CHARS_2 },
  resolvers: { host: RESOLVERS },
  stepSettings: { 'cheap-first': CHEAP_FIRST },
}

describe('applying a variant', () => {
  it('changes nothing when the delta names nothing', () => {
    expect(applyVariant(BASE, {})).toStrictEqual(BASE)
  })

  it('produces the configuration the delta says', () => {
    const config = applyVariant(BASE, {
      model: 'claude-opus-5',
      modelSettings: { maxOutputTokens: 2048, temperature: 0.2 },
    })
    expect(config.model).toBe('claude-opus-5')
    expect(config.modelSettings).toStrictEqual({ maxOutputTokens: 2048, temperature: 0.2 })
  })

  it('replaces the settings block whole rather than merging half of one', () => {
    const config = applyVariant(BASE, { modelSettings: { maxOutputTokens: 2048 } })
    // The baseline's temperature is gone, because the delta stated the block.
    expect(config.modelSettings).toStrictEqual({ maxOutputTokens: 2048 })
  })

  it('leaves every assembly field the delta did not name exactly as it was', () => {
    const config = applyVariant(BASE, { assembly: { maxSteps: 20 } })
    expect(config.assembly).toStrictEqual({ ...ASSEMBLY, maxSteps: 20 })
  })

  it('keeps the baseline when a delta off disk carries a key holding undefined', () => {
    // JSON and hand-written config both produce these, and a spread would let
    // `budgetLimit: undefined` through and fail the turn.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- config never met the compiler
    const fromDisk = {
      model: undefined,
      assembly: { budgetLimit: undefined },
    } as unknown as VariantDelta
    const config = applyVariant(BASE, fromDisk)
    expect(config.model).toBe('claude-sonnet-5')
    expect(config.assembly.budgetLimit).toBe(1000)
  })

  it('reads code out of the catalog by id', () => {
    const config = applyVariant(
      BASE,
      {
        adapterId: 'openai',
        rendererId: 'terse',
        policyId: 'tight',
        estimatorId: 'chars-2',
        resolversId: 'host',
        stepSettingsId: 'cheap-first',
      },
      CATALOG,
    )
    expect(config.adapter.providerId).toBe('openai')
    expect(config.renderer.version).toBe('fake/terse@2')
    expect(config.policy).toBe(POLICY)
    expect(config.assembly.estimator).toBe(CHARS_2)
    expect(config.slots?.resolvers).toBe(RESOLVERS)
    expect(config.stepSettings).toBe(CHEAP_FIRST)
    // The declarations came along untouched, since only the registry was named.
    expect(config.slots?.declarations).toStrictEqual([SLOT])
  })

  it('refuses an id the catalog does not hold rather than quietly keeping the baseline', () => {
    expect(() => applyVariant(BASE, { adapterId: 'gemini' }, CATALOG)).toThrow(VariantError)
    expect(() => applyVariant(BASE, { rendererId: 'nope' }, CATALOG)).toThrow(
      /catalog has no renderer/,
    )
    // An empty catalog is the same case: naming code with nowhere to look is a
    // variant that would have run as the baseline and said it did not.
    expect(() => applyVariant(BASE, { policyId: 'tight' })).toThrow(VariantError)
    expect(() => applyVariant(BASE, { stepSettingsId: 'nope' }, CATALOG)).toThrow(
      /catalog has no step-settings/,
    )
  })

  it('layers miss-policy overrides one tool at a time', () => {
    const config = applyVariant(BASE, { specs: { pay: PAY_SPEC } })
    expect(config.specs?.get('pay')).toStrictEqual(PAY_SPEC)
    // The tool the delta said nothing about keeps what it had. Replacing the
    // map would take it back to whatever it was registered with.
    expect(config.specs?.get('search')).toStrictEqual(SEARCH_SPEC)
  })

  it('replaces the slot declarations whole', () => {
    const other: SlotDeclaration = { ...SLOT, name: 'notes' }
    const config = applyVariant(BASE, { slotDeclarations: [other] })
    expect(config.slots?.declarations).toStrictEqual([other])
  })

  it('checks the miss-policy rules only the tools can settle, once they are there', () => {
    const search: ToolDeclaration = {
      name: 'search',
      description: 'finds things',
      schemaVersion: '1',
      inputSchema: { type: 'object' },
      effectful: false,
    }
    const pay: ToolDeclaration = {
      name: 'pay',
      description: 'moves money',
      schemaVersion: '1',
      inputSchema: { type: 'object' },
      effectful: true,
      honorsIdempotencyKey: true,
    }
    const offering = { ...BASE, assembly: { ...ASSEMBLY, tools: [search, pay] } }

    expect(checkSpecsAgainstTools(offering)).toStrictEqual([])

    // A tool that changes the world may not answer from a made-up result, and
    // only the declaration says which tools those are. The type refuses this
    // one, so it can only arrive the way it does here: out of a stored
    // declaration, where the compiler never ran.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a spec off disk
    const madeUp = {
      ...PAY_SPEC,
      defaultMissPolicy: 'stub',
      stubResult: { content: 'paid' },
    } as unknown as ToolEvalSpec
    const stubbed = applyVariant(offering, { specs: { pay: madeUp } })
    expect(checkSpecsAgainstTools(stubbed).join(' ')).toMatch(/stubResult must be absent/)

    // And an override for a tool this run does not offer is one nothing reads.
    const orphan = applyVariant(offering, { specs: { lookup: SEARCH_SPEC } })
    expect(checkSpecsAgainstTools(orphan)).toStrictEqual([
      'specs.lookup: this run offers no tool called "lookup", so nothing reads it',
    ])

    // A spec that is an object and not a spec is caught here too. The
    // declaration could only check that it was an object.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a spec off disk
    const empty = applyVariant(offering, { specs: { search: {} as unknown as ToolEvalSpec } })
    expect(checkSpecsAgainstTools(empty).join(' ')).toMatch(/identityFields must be an array/)
  })

  it('counts the tools a run actually offers, not every one registered beside them', () => {
    const search: ToolDeclaration = {
      name: 'search',
      description: 'finds things',
      schemaVersion: '1',
      inputSchema: { type: 'object' },
      effectful: false,
    }
    const registry = toolRegistry([
      { declaration: search, run: () => Promise.reject(new Error('not called')) },
    ])

    // With no list on the assembly, the registry's declarations are the offer —
    // the same rule `replayCase` follows.
    const fromRegistry = { ...BASE, tools: registry }
    expect(checkSpecsAgainstTools(fromRegistry)).toStrictEqual([])

    // With a list, the list is the offer and the registry's extra tools are
    // not, so an override for one of those is read by nothing.
    const listed = { ...fromRegistry, assembly: { ...ASSEMBLY, tools: [] } }
    expect(checkSpecsAgainstTools(listed)).toStrictEqual([
      'specs.search: this run offers no tool called "search", so nothing reads it',
    ])
  })

  it('composes in layers, with the later one winning', () => {
    const baseline = applyVariant(BASE, { model: 'claude-opus-5', assembly: { maxSteps: 20 } })
    const variant = applyVariant(baseline, { assembly: { maxSteps: 30 } })
    expect(variant.model).toBe('claude-opus-5')
    expect(variant.assembly.maxSteps).toBe(30)
    expect(variant.assembly.budgetLimit).toBe(1000)
  })
})
