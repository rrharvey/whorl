/**
 * What an experiment declaration accepts, and what it refuses.
 *
 * Most of these are refusals, because that is what the declaration is for. It
 * is read back long after it was written — after the budget has been spent — so
 * a knob this build does not have has to be a startup error rather than a
 * variant that quietly ran as the baseline.
 */

import { principalId, tenantId } from '../events/index.js'
import type { AssemblyConfig } from '../run/index.js'
import type { ToolEvalSpec } from '../tools/index.js'
import { describe, expect, it } from 'vitest'
import {
  configFor,
  variantsOf,
  type ExperimentDeclaration,
  type ExperimentInput,
} from './experiment.js'
import { checkExperiment, parseExperiment, parseVariantDelta } from './experiment-parse.js'
import { resolveExperiment } from './experiment-store.js'
import { BASELINE_VARIANT_ID, type VariantConfig } from './variant.js'
import { jsonRenderer, MODEL_SETTINGS, scriptedModel } from './replay.test-support.js'

const TENANT = tenantId('acme')
const WHO = principalId('usr_1')

const SEARCH_SPEC: ToolEvalSpec = {
  identityFields: ['query'],
  incidentalFields: [],
  allowPositionalMatch: false,
  safeToReplayLive: false,
  defaultMissPolicy: 'fail',
}

const INPUT: ExperimentInput = {
  experimentId: 'exp_prompt_v3',
  tenantId: TENANT,
  datasetId: 'ds_regression',
  datasetVersion: 4,
  ceiling: { kind: 'tokens', totalTokens: 500_000 },
  scorers: ['whorl/run-completed'],
  declaredBy: WHO,
  declaredAt: 1000,
}

function declared(over: Partial<ExperimentInput> = {}): ExperimentDeclaration {
  return resolveExperiment({ ...INPUT, ...over }, 1)
}

describe('an experiment declaration', () => {
  it('runs one trial per case unless it says otherwise', () => {
    expect(declared().trials).toBe(1)
    expect(declared({ trials: 5 }).trials).toBe(5)
  })

  it('gives up on a variant after three failures in a row unless it says otherwise', () => {
    expect(declared().failFastAfter).toBe(3)
    expect(declared({ failFastAfter: 0 }).failFastAfter).toBe(0)
  })

  it('cannot be built without a spend ceiling', () => {
    const { ceiling: _required, ...withoutCeiling } = INPUT
    // @ts-expect-error - the ceiling is required, so this does not compile.
    const notAnExperiment: ExperimentInput = withoutCeiling
    expect(notAnExperiment).toBeDefined()

    // And the same declaration read off disk, where the compiler never ran.
    const parsed = parseExperiment(withoutCeiling)
    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.issues.join(' ')).toMatch(/ceiling is required and has no default/)
  })

  it('refuses a money ceiling with nothing in it', () => {
    expect(checkExperiment({ ...INPUT, ceiling: { kind: 'money', currency: 'USD' } })).toContain(
      'ceiling.amount must be a number greater than 0',
    )
    expect(checkExperiment({ ...INPUT, ceiling: { kind: 'dollars' } })).toContain(
      'ceiling.kind must be one of: money, tokens',
    )
  })

  it('refuses an experiment that would run the whole dataset and measure nothing', () => {
    expect(checkExperiment({ ...INPUT, scorers: [] })).toContain(
      'scorers must name at least one scorer, or the experiment measures nothing',
    )
  })

  it('keeps the baseline id for the baseline, and refuses two variants under one id', () => {
    const reserved = checkExperiment({
      ...INPUT,
      variants: [{ variantId: BASELINE_VARIANT_ID, delta: {} }],
    })
    expect(reserved.join(' ')).toMatch(/reserved for the experiment's own baseline/)

    const twice = checkExperiment({
      ...INPUT,
      variants: [
        { variantId: 'hot', delta: {} },
        { variantId: 'hot', delta: { model: 'claude-opus-5' } },
      ],
    })
    expect(twice.join(' ')).toMatch(/"hot" is used twice/)
  })

  it('accepts one that names only knobs this build has', () => {
    expect(
      checkExperiment({
        ...INPUT,
        label: 'prompt v3 against v2',
        baseline: { assembly: { budgetLimit: 20_000 } },
        variants: [
          {
            variantId: 'hot',
            label: 'more adventurous',
            delta: { modelSettings: { maxOutputTokens: 2048, temperature: 0.9 } },
          },
          { variantId: 'terse', delta: { rendererId: 'terse' } },
        ],
        trials: 5,
        specs: { search: SEARCH_SPEC },
      }),
    ).toStrictEqual([])
  })
})

const parsePrompt = (systemPrompt: unknown) => parseVariantDelta({ assembly: { systemPrompt } })

describe("a variant's system prompt", () => {
  it('needs only its text', () => {
    expect(parsePrompt({ text: 'Be brief.' }).ok).toBe(true)
    expect(parsePrompt({ text: 'Be brief.', version: 'notes@2' }).ok).toBe(true)
  })

  it('refuses a version that is not text', () => {
    const parsed = parsePrompt({ text: 'Be brief.', version: 2 })
    expect(!parsed.ok && parsed.issues.join(' ')).toContain('assembly.systemPrompt.version')
  })
})

describe('a knob that is replaced whole', () => {
  it('refuses a restatement cadence that names some of its fields', () => {
    // A key left out does not fall back to the baseline's number, it falls back
    // to the framework's — so a variant meaning to move the tool cadence would
    // move the other two as well and the report would credit the one it named.
    const parsed = parseVariantDelta({ assembly: { restatementSteps: { tools: 4 } } })
    expect(!parsed.ok && parsed.issues).toStrictEqual([
      'assembly.restatementSteps.systemPrompt is required, because the cadence is replaced whole',
      'assembly.restatementSteps.slots is required, because the cadence is replaced whole',
    ])
  })

  it('accepts one that states every field', () => {
    const parsed = parseVariantDelta({
      assembly: { restatementSteps: { systemPrompt: 2, tools: 4, slots: 2 } },
    })
    expect(parsed.ok).toBe(true)
  })

  it('says which clock knob there is, rather than that the field is unknown', () => {
    const issues = checkExperiment({ ...INPUT, clockPolicy: 'pinned' })
    expect(issues).toStrictEqual([
      'clockPolicy: the only clock here is the one the run is handed, and pinning it would zero' +
        ' every duration on the log; the clock knob that does something is assembly.includeDate,' +
        ' which says whether the date reaches the prompt at all',
    ])
  })

  it('says why hooks cannot be rerun, rather than that the field is unknown', () => {
    const issues = checkExperiment({ ...INPUT, rerunHooks: true })
    expect(issues).toStrictEqual([
      'rerunHooks: a replay has no field to be handed pre-assembly hooks through, so nothing' +
        ' could rerun them; a hook message the recording already made comes along as part of' +
        ' the transcript',
    ])
  })
})

describe('a variant naming a field with no knob', () => {
  it('is refused, and the refusal says there is no guardrail code to read it', () => {
    const parsed = parseVariantDelta({ guardrailPolicyId: 'gp_3' })
    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.issues).toStrictEqual([
      'guardrailPolicyId: a guardrail is host code passed with the run, and guardrail.evaluated names it, so nothing reads this field',
    ])
  })

  it('is refused when the knob exists under another name, and says which', () => {
    const parsed = parseVariantDelta({
      providerId: 'openai',
      assemblyPolicyId: 'host/tight',
      toolSchemaVersions: ['search@2'],
    })
    expect(!parsed.ok && parsed.issues).toStrictEqual([
      'providerId: the provider comes from the adapter, so name one with adapterId',
      'assemblyPolicyId: the assembly policy is code, so name one with policyId',
      'toolSchemaVersions: the schema versions come from the tools offered, so set assembly.tools',
    ])
  })

  it('takes a per-step settings function by id, and points a function written inline at it', () => {
    expect(parseVariantDelta({ stepSettingsId: 'cheap-first' }).ok).toBe(true)
    expect(!parseVariantDelta({ stepSettingsId: '' }).ok).toBe(true)
    const parsed = parseVariantDelta({ toolChoice: { type: 'none' } })
    expect(!parsed.ok && parsed.issues).toStrictEqual([
      'toolChoice: the tool choice is set per step, so name a step settings function with stepSettingsId',
    ])
  })

  it('is refused when an assembly knob was written one level too high', () => {
    const parsed = parseVariantDelta({ maxSteps: 40 })
    expect(!parsed.ok && parsed.issues).toStrictEqual([
      'maxSteps: an assembly knob, so put it under assembly',
    ])
  })

  it('takes thinking off in the model settings, and refuses any other thinking value', () => {
    expect(parseVariantDelta({ modelSettings: { maxOutputTokens: 300, thinking: 'off' } }).ok).toBe(
      true,
    )
    const parsed = parseVariantDelta({ modelSettings: { maxOutputTokens: 300, thinking: 'on' } })
    expect(!parsed.ok && parsed.issues).toStrictEqual([
      'modelSettings.thinking must be one of: off',
    ])
  })

  it('takes minimal effort and provider options, and refuses options that are not objects', () => {
    const settings = { maxOutputTokens: 300, effort: 'minimal' }
    expect(
      parseVariantDelta({
        modelSettings: { ...settings, providerOptions: { acme: { tier: 'fast' } } },
      }).ok,
    ).toBe(true)
    const parsed = parseVariantDelta({
      modelSettings: { ...settings, providerOptions: { acme: 'fast' } },
    })
    expect(!parsed.ok && parsed.issues).toStrictEqual([
      'modelSettings.providerOptions.acme must be an object',
    ])
    const list = parseVariantDelta({ modelSettings: { ...settings, providerOptions: [] } })
    expect(!list.ok && list.issues).toStrictEqual([
      'modelSettings.providerOptions must be an object keyed by provider id',
    ])
  })

  it('is refused for a plain typo, with every problem named in one pass', () => {
    const parsed = parseVariantDelta({ mdoel: 'claude-opus-5', modelSettings: { temprature: 0.2 } })
    expect(!parsed.ok && parsed.issues).toStrictEqual([
      'modelSettings.maxOutputTokens is required, because modelSettings is replaced whole',
      'unknown field: modelSettings.temprature',
      'unknown field: mdoel',
    ])
  })

  it('is refused inside a variant of a whole declaration, not only on its own', () => {
    const issues = checkExperiment({
      ...INPUT,
      variants: [{ variantId: 'guarded', delta: { guardrailPolicyId: 'gp_3' } }],
    })
    expect(issues.join(' ')).toMatch(
      /variants\[0\].delta.guardrailPolicyId: a guardrail is host code/,
    )
  })

  it('says which variant a problem is in, however deep in one it sits', () => {
    const issues = checkExperiment({
      ...INPUT,
      variants: [
        { variantId: 'hot', delta: { modelSettings: { maxOutputTokens: 2048 } } },
        { variantId: 'terse', delta: { assembly: { maxSteps: 0 } } },
      ],
    })
    expect(issues).toStrictEqual(['variants[1].delta.assembly.maxSteps must be an integer >= 1'])
  })
})

describe('the variants an experiment runs', () => {
  it('start with the baseline, under a name, so no run is in a group with none', () => {
    const declaration = declared({ variants: [{ variantId: 'hot', delta: { model: 'opus' } }] })
    expect(variantsOf(declaration)).toStrictEqual([
      { variantId: BASELINE_VARIANT_ID, delta: {} },
      { variantId: 'hot', delta: { model: 'opus' } },
    ])
  })

  it('are configured baseline first, then the variant on top', () => {
    const assembly: AssemblyConfig = { budgetLimit: 1000, maxSteps: 6 }
    const base: VariantConfig = {
      renderer: jsonRenderer,
      adapter: scriptedModel([]),
      model: 'claude-sonnet-5',
      modelSettings: MODEL_SETTINGS,
      assembly,
    }
    const declaration = declared({
      baseline: { model: 'claude-opus-5', assembly: { maxSteps: 20 } },
      variants: [{ variantId: 'short', delta: { assembly: { maxSteps: 2 } } }],
      specs: { search: SEARCH_SPEC },
    })
    const [baseline, short] = variantsOf(declaration)
    if (baseline === undefined || short === undefined) throw new Error('expected two variants')

    const asBaseline = configFor(base, declaration, baseline)
    expect(asBaseline.model).toBe('claude-opus-5')
    expect(asBaseline.assembly.maxSteps).toBe(20)
    expect(asBaseline.specs?.get('search')?.defaultMissPolicy).toBe('fail')

    const asShort = configFor(base, declaration, short)
    expect(asShort.model).toBe('claude-opus-5')
    expect(asShort.assembly.maxSteps).toBe(2)
    // Untouched by either layer, so still what the runner's own defaults said.
    expect(asShort.assembly.budgetLimit).toBe(1000)
  })
})
