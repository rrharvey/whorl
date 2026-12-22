/**
 * Checks an experiment declaration, and the variants in it, that did not come
 * from TypeScript.
 *
 * The types make the couplings compile errors, which settles it for a host
 * written in TypeScript. A declaration also arrives as config a person edited,
 * and there the compiler never ran — and it is read back at the moment a
 * mistake in it is most expensive, which is after the budget has been spent.
 *
 * So this rejects unknown fields rather than ignoring them. Ignoring one would
 * produce exactly the failure a recipe check exists to catch: a variant that
 * reads as "temperature 0.2, guardrail policy v3" and ran as "temperature 0.2",
 * scored against a baseline, with nothing anywhere saying the second half never
 * happened. Where a field names something real that a different knob moves, the
 * refusal says which knob.
 *
 * **Miss-policy overrides get a shape check here and their couplings at
 * start.** Two of a spec's three rules are about the tool's own effect — an
 * effectful tool may only fail on a miss, and only a tool claiming it is safe to
 * replay live may go live — and a stored declaration does not hold the tool
 * declarations to read that off. So the specs are checked to be objects here
 * and handed to `parseToolEvalSpec` once the tools are resolved. Both refusals
 * are before any run.
 */

import type { Effort, PlacementPolicy, ModelSettings, SlotBlockPosition } from '../run/index.js'
import type { ParseResult } from '../tools/index.js'
import { BASELINE_VARIANT_ID, type Variant, type VariantDelta } from './variant.js'
import type { ExperimentInput } from './experiment.js'

const KNOWN_DELTA_FIELDS = new Set([
  'model',
  'modelSettings',
  'assembly',
  'slotDeclarations',
  'specs',
  'adapterId',
  'rendererId',
  'policyId',
  'estimatorId',
  'resolversId',
  'stepSettingsId',
])

const KNOWN_ASSEMBLY_FIELDS = new Set([
  'systemPrompt',
  'tools',
  'maxSteps',
  'defaultSuspensionTimeoutMs',
  'budgetLimit',
  'headroom',
  'restatementSteps',
  'includeDate',
  'includeInterrupted',
  'placementPolicy',
  'slotBlockPosition',
  'dataNotice',
])

const KNOWN_MODEL_SETTINGS = new Set([
  'maxOutputTokens',
  'temperature',
  'topP',
  'stopSequences',
  'effort',
  'thinking',
  'providerOptions',
])

const KNOWN_VARIANT_FIELDS = new Set(['variantId', 'label', 'delta'])

const KNOWN_EXPERIMENT_FIELDS = new Set([
  'experimentId',
  'tenantId',
  'label',
  'datasetId',
  'datasetVersion',
  'baseline',
  'variants',
  'trials',
  'ceiling',
  'failFastAfter',
  'specs',
  'scorers',
  'declaredBy',
  'declaredAt',
])

const KNOWN_RESTATEMENT_FIELDS = new Set(['systemPrompt', 'tools', 'slots'])

const EFFORTS = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly Effort[]

const THINKING = ['off'] as const satisfies readonly NonNullable<ModelSettings['thinking']>[]

const PLACEMENT_POLICIES = ['substitute', 'supersede'] as const satisfies readonly PlacementPolicy[]

const SLOT_BLOCK_POSITIONS = ['after', 'before'] as const satisfies readonly SlotBlockPosition[]

/**
 * Recipe fields somebody would reasonably reach for, and the knob that actually
 * moves them.
 *
 * All of these are real things a run records. None of them is settable by that
 * name, because the thing behind it is code and a stored row cannot hold code.
 */
const KNOB_ELSEWHERE: Readonly<Record<string, string>> = {
  providerId: 'the provider comes from the adapter, so name one with adapterId',
  rendererVersion: 'the renderer is code, so name one with rendererId',
  assemblyPolicyId: 'the assembly policy is code, so name one with policyId',
  assemblyPolicyVersion: 'the assembly policy is code, so name one with policyId',
  budgetEstimatorVersion: 'the estimator is code, so name one with estimatorId',
  estimator: 'an estimator is code, so name one with estimatorId',
  resolverVersions: 'resolvers are code, so name a registry with resolversId',
  resolvers: 'resolvers are code, so name a registry with resolversId',
  stepSettings: 'the per-step settings are a function, so name one with stepSettingsId',
  toolChoice:
    'the tool choice is set per step, so name a step settings function with stepSettingsId',
  slotOrderingVersions: 'slot order comes from the declarations, so set slotDeclarations',
  memberRendererVersions: 'a member renderer comes from its slot, so set slotDeclarations',
  slots: 'set slotDeclarations',
  toolSchemaVersions: 'the schema versions come from the tools offered, so set assembly.tools',
  systemPromptVersion: 'the version comes with the prompt, so set assembly.systemPrompt',
  systemPromptHash: 'the hash comes from the prompt text, so set assembly.systemPrompt',
}

/** Recipe fields with no knob anywhere in this build, and what each one actually is. */
const NO_KNOB: Readonly<Record<string, string>> = {
  guardrailPolicyId:
    'a guardrail is host code passed with the run, and guardrail.evaluated names it, so nothing reads this field',
  reducerVersion: 'there is one reducer and no second one to pick',
  rngSeed: 'nothing in this build reads a seed, so setting one would change no bytes',
  contextIntegrity: 'the run works this out as it goes; it is not something to set beforehand',
  cacheBreakpoint: 'the policy picks where to cut the cache on every step',
  deviations: 'a record of what assembly did, not a setting',
  substitutions: 'a record of what assembly did, not a setting',
  headNodeId: 'the case says where a run starts',
  renderedHash: 'proof of what was sent, not a setting',
  assembledAt:
    'the clock stamps this; the only clock knob here is assembly.includeDate, which says' +
    ' whether the date reaches the prompt at all',
  clockPolicy:
    'the only clock here is the one the run is handed, and pinning it would zero every' +
    ' duration on the log; the clock knob that does something is assembly.includeDate,' +
    ' which says whether the date reaches the prompt at all',
  rerunHooks:
    'a replay has no field to be handed pre-assembly hooks through, so nothing could rerun' +
    ' them; a hook message the recording already made comes along as part of the transcript',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `prefix` names the nested object a key sits in, so `tools` and `assembly.tools` read apart. */
function rejectUnknown(
  value: Record<string, unknown>,
  known: ReadonlySet<string>,
  issues: string[],
  prefix = '',
  elsewhere: Readonly<Record<string, string>> = {},
): void {
  for (const key of Object.keys(value)) {
    if (known.has(key)) continue
    const advice = elsewhere[key] ?? KNOB_ELSEWHERE[key] ?? NO_KNOB[key]
    issues.push(
      advice === undefined ? `unknown field: ${prefix}${key}` : `${prefix}${key}: ${advice}`,
    )
  }
}

function checkText(value: unknown, name: string, issues: string[]): void {
  if (value !== undefined && (typeof value !== 'string' || value === '')) {
    issues.push(`${name} must be a non-empty string`)
  }
}

function checkNumber(value: unknown, name: string, issues: string[]): void {
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
    issues.push(`${name} must be a number`)
  }
}

function checkCount(value: unknown, name: string, least: number, issues: string[]): void {
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isInteger(value) || value < least) {
    issues.push(`${name} must be an integer >= ${least}`)
  }
}

function checkBoolean(value: unknown, name: string, issues: string[]): void {
  if (value !== undefined && typeof value !== 'boolean') {
    issues.push(`${name} must be a boolean`)
  }
}

function checkChoice(
  value: unknown,
  name: string,
  choices: readonly string[],
  issues: string[],
): void {
  if (value !== undefined && (typeof value !== 'string' || !choices.includes(value))) {
    issues.push(`${name} must be one of: ${choices.join(', ')}`)
  }
}

/**
 * Miss-policy overrides, checked only as far as a declaration can be. The two
 * rules about a tool's effect need the tool declarations, which arrive at start.
 */
function checkSpecs(value: unknown, name: string, issues: string[]): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    issues.push(`${name} must be an object keyed by tool name`)
    return
  }
  for (const [tool, spec] of Object.entries(value)) {
    if (!isRecord(spec)) issues.push(`${name}.${tool} must be an object`)
  }
}

function checkModelSettings(value: unknown, at: string, issues: string[]): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    issues.push(`${at}modelSettings must be an object`)
    return
  }
  // Required on the way out to the provider, and a delta replaces the whole
  // block, so a variant that names modelSettings has to state this one.
  checkCount(value['maxOutputTokens'], `${at}modelSettings.maxOutputTokens`, 1, issues)
  if (value['maxOutputTokens'] === undefined) {
    issues.push(
      `${at}modelSettings.maxOutputTokens is required, because modelSettings is replaced whole`,
    )
  }
  checkNumber(value['temperature'], `${at}modelSettings.temperature`, issues)
  checkNumber(value['topP'], `${at}modelSettings.topP`, issues)
  const stops = value['stopSequences']
  if (
    stops !== undefined &&
    (!Array.isArray(stops) || stops.some((one) => typeof one !== 'string'))
  ) {
    issues.push(`${at}modelSettings.stopSequences must be an array of strings`)
  }
  checkChoice(value['effort'], `${at}modelSettings.effort`, EFFORTS, issues)
  checkChoice(value['thinking'], `${at}modelSettings.thinking`, THINKING, issues)
  checkProviderOptions(value['providerOptions'], `${at}modelSettings.providerOptions`, issues)
  rejectUnknown(value, KNOWN_MODEL_SETTINGS, issues, `${at}modelSettings.`)
}

/** Shape only. The options are the provider's own, so only it can judge what they say. */
function checkProviderOptions(value: unknown, name: string, issues: string[]): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    issues.push(`${name} must be an object keyed by provider id`)
    return
  }
  for (const [providerId, options] of Object.entries(value)) {
    if (!isRecord(options)) issues.push(`${name}.${providerId} must be an object`)
  }
}

function checkAssembly(value: unknown, at: string, issues: string[]): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    issues.push(`${at}assembly must be an object`)
    return
  }
  const prompt = value['systemPrompt']
  if (prompt !== undefined) {
    if (!isRecord(prompt)) {
      issues.push(
        `${at}assembly.systemPrompt must be an object with text, and a version if you want your own label`,
      )
    } else {
      checkText(prompt['text'], `${at}assembly.systemPrompt.text`, issues)
      if (prompt['version'] !== undefined) {
        checkText(prompt['version'], `${at}assembly.systemPrompt.version`, issues)
      }
    }
  }
  const tools = value['tools']
  if (tools !== undefined && (!Array.isArray(tools) || tools.some((one) => !isRecord(one)))) {
    issues.push(`${at}assembly.tools must be an array of tool declarations`)
  }
  checkCount(value['maxSteps'], `${at}assembly.maxSteps`, 1, issues)
  checkCount(
    value['defaultSuspensionTimeoutMs'],
    `${at}assembly.defaultSuspensionTimeoutMs`,
    1,
    issues,
  )
  checkNumber(value['budgetLimit'], `${at}assembly.budgetLimit`, issues)
  checkNumber(value['headroom'], `${at}assembly.headroom`, issues)
  const restatement = value['restatementSteps']
  if (restatement !== undefined) {
    if (!isRecord(restatement)) {
      issues.push(`${at}assembly.restatementSteps must be an object`)
    } else {
      for (const [field, steps] of Object.entries(restatement)) {
        checkCount(steps, `${at}assembly.restatementSteps.${field}`, 1, issues)
      }
      // The block is replaced whole and a key left out falls back to the
      // framework's cadence rather than to the baseline's, so a variant that
      // names one field has to state the other two.
      for (const field of KNOWN_RESTATEMENT_FIELDS) {
        if (restatement[field] === undefined) {
          issues.push(
            `${at}assembly.restatementSteps.${field} is required, because the cadence is` +
              ` replaced whole`,
          )
        }
      }
      rejectUnknown(
        restatement,
        KNOWN_RESTATEMENT_FIELDS,
        issues,
        `${at}assembly.restatementSteps.`,
      )
    }
  }
  checkBoolean(value['includeDate'], `${at}assembly.includeDate`, issues)
  checkBoolean(value['includeInterrupted'], `${at}assembly.includeInterrupted`, issues)
  checkChoice(value['placementPolicy'], `${at}assembly.placementPolicy`, PLACEMENT_POLICIES, issues)
  checkChoice(
    value['slotBlockPosition'],
    `${at}assembly.slotBlockPosition`,
    SLOT_BLOCK_POSITIONS,
    issues,
  )
  checkBoolean(value['dataNotice'], `${at}assembly.dataNotice`, issues)
  rejectUnknown(value, KNOWN_ASSEMBLY_FIELDS, issues, `${at}assembly.`)
}

/**
 * Every problem with one delta, named as the caller would find it.
 *
 * @internal
 */
export function checkVariantDelta(value: unknown, prefix: string, issues: string[]): void {
  if (!isRecord(value)) {
    issues.push(`${prefix}delta must be an object`)
    return
  }
  checkText(value['model'], `${prefix}model`, issues)
  checkModelSettings(value['modelSettings'], prefix, issues)
  checkAssembly(value['assembly'], prefix, issues)
  const declarations = value['slotDeclarations']
  if (
    declarations !== undefined &&
    (!Array.isArray(declarations) || declarations.some((one) => !isRecord(one)))
  ) {
    issues.push(`${prefix}slotDeclarations must be an array of slot declarations`)
  }
  checkSpecs(value['specs'], `${prefix}specs`, issues)
  for (const field of [
    'adapterId',
    'rendererId',
    'policyId',
    'estimatorId',
    'resolversId',
    'stepSettingsId',
  ]) {
    checkText(value[field], `${prefix}${field}`, issues)
  }
  // An assembly knob written at the top level is the likeliest typo here, so it
  // gets its own answer rather than a bare "unknown field".
  const misplaced: Record<string, string> = {}
  for (const key of Object.keys(value)) {
    if (!KNOWN_DELTA_FIELDS.has(key) && KNOWN_ASSEMBLY_FIELDS.has(key)) {
      misplaced[key] = `an assembly knob, so put it under assembly`
    }
  }
  rejectUnknown(value, KNOWN_DELTA_FIELDS, issues, prefix, misplaced)
}

/**
 * Checks a delta on its own, for a host reading one out of config.
 *
 * @internal
 */
export function parseVariantDelta(value: unknown): ParseResult<VariantDelta> {
  const issues: string[] = []
  checkVariantDelta(value, '', issues)
  if (issues.length > 0) return { ok: false, issues }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { ok: true, value: value as VariantDelta }
}

function checkVariant(value: unknown, at: number, issues: string[]): void {
  if (!isRecord(value)) {
    issues.push(`variants[${at}] must be an object`)
    return
  }
  const prefix = `variants[${at}].`
  const id = value['variantId']
  if (typeof id !== 'string' || id === '') {
    issues.push(`${prefix}variantId must be a non-empty string`)
  } else if (id === BASELINE_VARIANT_ID) {
    issues.push(
      `${prefix}variantId "${BASELINE_VARIANT_ID}" is reserved for the experiment's own baseline,` +
        ` which always runs and is never listed`,
    )
  }
  checkText(value['label'], `${prefix}label`, issues)
  checkVariantDelta(value['delta'], `${prefix}delta.`, issues)
  rejectUnknown(value, KNOWN_VARIANT_FIELDS, issues, prefix)
}

/**
 * Checks that a value is a valid variant, and lists every problem when it is not.
 *
 * @internal
 */
export function parseVariant(value: unknown): ParseResult<Variant> {
  const issues: string[] = []
  checkVariant(value, 0, issues)
  if (issues.length > 0) return { ok: false, issues }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { ok: true, value: value as Variant }
}

/**
 * The ceiling, which is required and has no default.
 *
 * A missing one is refused here rather than defaulted to a number this file
 * invented. Every number is wrong for somebody, and being wrong about this one
 * is silent.
 */
function checkCeiling(value: unknown, issues: string[]): void {
  if (value === undefined) {
    issues.push(
      'ceiling is required and has no default: an experiment is a dataset times variants times' +
        ' trials, so the person who wrote that multiplication says what it may cost',
    )
    return
  }
  if (!isRecord(value)) {
    issues.push('ceiling must be an object')
    return
  }
  const kind = value['kind']
  if (kind === 'money') {
    checkText(value['currency'], 'ceiling.currency', issues)
    if (value['currency'] === undefined) issues.push('ceiling.currency is required')
    const amount = value['amount']
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      issues.push('ceiling.amount must be a number greater than 0')
    }
    rejectUnknown(value, new Set(['kind', 'currency', 'amount']), issues, 'ceiling.')
    return
  }
  if (kind === 'tokens') {
    checkCount(value['totalTokens'], 'ceiling.totalTokens', 1, issues)
    if (value['totalTokens'] === undefined) issues.push('ceiling.totalTokens is required')
    rejectUnknown(value, new Set(['kind', 'totalTokens']), issues, 'ceiling.')
    return
  }
  issues.push('ceiling.kind must be one of: money, tokens')
}

/**
 * Every problem with a whole declaration, so a person fixes them in one pass.
 *
 * @internal
 */
export function checkExperiment(value: unknown): readonly string[] {
  if (!isRecord(value)) return ['an experiment declaration must be an object']

  const issues: string[] = []

  for (const field of ['experimentId', 'tenantId', 'datasetId', 'declaredBy']) {
    checkText(value[field], field, issues)
    if (value[field] === undefined) issues.push(`${field} is required`)
  }
  checkText(value['label'], 'label', issues)
  checkCount(value['datasetVersion'], 'datasetVersion', 1, issues)
  if (value['datasetVersion'] === undefined) issues.push('datasetVersion is required')
  checkNumber(value['declaredAt'], 'declaredAt', issues)
  if (value['declaredAt'] === undefined) issues.push('declaredAt is required')

  if (value['baseline'] !== undefined) checkVariantDelta(value['baseline'], 'baseline.', issues)

  const variants = value['variants']
  if (variants !== undefined) {
    if (!Array.isArray(variants)) {
      issues.push('variants must be an array')
    } else {
      const seen = new Set<unknown>()
      variants.forEach((one, at) => {
        checkVariant(one, at, issues)
        const id: unknown = isRecord(one) ? one['variantId'] : undefined
        if (typeof id === 'string') {
          // Two variants under one id would pool their scores, and the merged
          // number would look like a result rather than two answers stirred
          // together.
          if (seen.has(id)) issues.push(`variants[${at}].variantId "${id}" is used twice`)
          seen.add(id)
        }
      })
    }
  }

  checkCount(value['trials'], 'trials', 1, issues)
  checkCount(value['failFastAfter'], 'failFastAfter', 0, issues)
  checkCeiling(value['ceiling'], issues)
  checkSpecs(value['specs'], 'specs', issues)

  const scorers = value['scorers']
  if (!Array.isArray(scorers) || scorers.some((one) => typeof one !== 'string' || one === '')) {
    issues.push('scorers must be an array of non-empty scorer ids')
  } else if (scorers.length === 0) {
    // An experiment with no scorer runs the whole dataset and measures nothing,
    // which is the ceiling spent on an answer nobody asked for.
    issues.push('scorers must name at least one scorer, or the experiment measures nothing')
  } else if (new Set(scorers).size !== scorers.length) {
    issues.push('scorers must not name the same scorer twice')
  }

  rejectUnknown(value, KNOWN_EXPERIMENT_FIELDS, issues)
  return issues
}

/**
 * Checks a declaration that arrived as data, and hands back the typed one.
 *
 * @internal
 */
export function parseExperiment(value: unknown): ParseResult<ExperimentInput> {
  const issues = checkExperiment(value)
  if (issues.length > 0) return { ok: false, issues }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { ok: true, value: value as ExperimentInput }
}
