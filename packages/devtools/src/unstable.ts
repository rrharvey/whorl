/**
 * Catches a step settings function or a resolver that does not give the same
 * answer twice, while the agent is still being written.
 *
 * Both are promises the host makes and nothing in production checks. A resumed
 * run asks `stepSettings` again and expects the choices it made before the
 * pause. A resolver's text is compared with a hash recorded when the reference
 * was written. A function that reads a clock, a random number or a counter of
 * its own breaks the promise quietly, and the damage shows much later. So
 * `whorl-dev` asks twice and fails the step when the two answers differ.
 *
 * Asking twice right away catches an answer that changes on every call. It
 * cannot catch one that changes once a minute.
 */

import { isDeepStrictEqual } from 'node:util'
import type { StandardToolSchema } from '@rharvey/whorl'
import type {
  AgentRunConfig,
  Resolver,
  ResolverRegistry,
  StepSettings,
  StepSettingsFunction,
} from '@rharvey/whorl/run'
import { AssemblyError } from '@rharvey/whorl/run/advanced'

/**
 * The failure code of a step whose settings function changed its answer.
 *
 * @internal
 */
export const UNSTABLE_STEP_SETTINGS = 'unstable-step-settings'

/**
 * The failure code of a step whose resolver changed its answer.
 *
 * @internal
 */
export const UNSTABLE_RESOLVER = 'unstable-resolver'

/**
 * The same agent, with its step settings and its resolvers asked twice. Make
 * one for each turn: each reference is checked the first time the turn reads
 * it, and later steps of the turn read it once.
 *
 * @internal
 */
export function checkingAnswers<T extends Pick<AgentRunConfig, 'stepSettings' | 'slots'>>(
  config: T,
): T {
  const { stepSettings, slots } = config
  return {
    ...config,
    ...(stepSettings === undefined ? {} : { stepSettings: askedTwice(stepSettings) }),
    ...(slots?.resolvers === undefined
      ? {}
      : { slots: { ...slots, resolvers: resolvedTwice(slots.resolvers) } }),
  }
}

function askedTwice(stepSettings: StepSettingsFunction): StepSettingsFunction {
  return (step) => {
    const first = stepSettings(step)
    const changed = changedFields(first, stepSettings(step))
    if (changed.length > 0) {
      throw new AssemblyError(
        UNSTABLE_STEP_SETTINGS,
        `stepSettings gave two different answers for step ${step.stepIndex}: ${changed.join(', ')} changed. ` +
          'It must decide only from what it is given, because a run that pauses asks it again. ' +
          'Look for a clock, a random number or a variable it changes.',
      )
    }
    return first
  }
}

/** The names of the settings that differ, in the order the first answer has them. */
function changedFields(
  first: StepSettings | undefined,
  second: StepSettings | undefined,
): readonly string[] {
  const before = new Map(Object.entries(first ?? {}))
  const after = new Map(Object.entries(second ?? {}))
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (name) => !isDeepStrictEqual(asData(before.get(name)), asData(after.get(name))),
  )
}

/**
 * A setting as the plain data the step sends. A reply schema from a library is
 * an object full of functions, and one built inside `stepSettings` has new
 * functions on every call, so it is compared by the JSON Schema it describes.
 */
function asData(value: unknown): unknown {
  const described = isStandardSchema(value) ? describedBy(value) : value
  return described === undefined ? undefined : JSON.parse(JSON.stringify(described))
}

function isStandardSchema(value: unknown): value is StandardToolSchema {
  return typeof value === 'object' && value !== null && '~standard' in value
}

/** A schema that cannot describe itself says so when the step uses it, with a better error. */
function describedBy(schema: StandardToolSchema): unknown {
  try {
    return schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
  } catch {
    return undefined
  }
}

function resolvedTwice(resolvers: ResolverRegistry): ResolverRegistry {
  const checked = new Set<string>()
  return {
    get(id) {
      const resolver = resolvers.get(id)
      return resolver === undefined ? undefined : checkedResolver(resolver, checked)
    },
  }
}

function checkedResolver(resolver: Resolver, checked: Set<string>): Resolver {
  return {
    id: resolver.id,
    version: resolver.version,
    async resolve(ref, versionId, context) {
      const first = await resolver.resolve(ref, versionId, context)
      const key = JSON.stringify([resolver.id, ref, versionId])
      if (checked.has(key)) return first
      // Checking is not work the page should hear about a second time.
      const second = await resolver.resolve(ref, versionId, { progress: () => {} })
      if (first.hash !== second.hash) {
        throw new AssemblyError(
          UNSTABLE_RESOLVER,
          `resolver "${resolver.id}" gave two different answers for ref "${ref}" at version "${versionId}". ` +
            'It must give the same content for the same reference and version. ' +
            'Look for a clock, a random number, or a source that ignores the version.',
        )
      }
      checked.add(key)
      return first
    },
  }
}
