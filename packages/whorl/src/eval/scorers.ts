/**
 * The scorers that ship with the framework.
 *
 * All of them are structural: they read the shape of a run, never its words.
 * That is the whole set mode 0 can honestly offer, and it is more useful than
 * it sounds — "what fraction of yesterday's runs ended in a failed tool call"
 * is one of these plus a query.
 *
 * Every one of them declares a version, and every version is 1 today. The
 * number is not decoration: change what one of these counts and the same run
 * comes out as a different number, so old scores and new scores would be
 * compared as if they meant the same thing. Bump it instead, and the two sit
 * side by side.
 *
 * A scorer that returns a number and no `passed` is making a measurement, not a
 * claim. `stepCount` is not a test anybody can fail.
 */

import type { RecipeSummary, ScoreResult, Scorer } from './scorer.js'

/**
 * The run reached `run.completed`. A cancellation is not a pass.
 *
 * @stable
 */
export const runCompleted: Scorer = {
  id: 'whorl/run-completed',
  version: 1,
  score: (run) => pass(run.outcome === 'completed'),
}

/**
 * How many tool calls failed or were denied, and whether any did.
 *
 * A tool answering "no" is counted too. `isError` means the tool ran and the
 * world said no, which is a different fact from the tool breaking — but a run
 * where the model kept being told no is exactly the run this is here to find.
 *
 * @stable
 */
export const toolFailures: Scorer = {
  id: 'whorl/tool-failures',
  version: 1,
  score: (run) => {
    const failed = run.toolCalls.filter(
      (call) => call.outcome !== 'completed' || call.isError === true,
    ).length
    return { value: failed, passed: failed === 0 }
  },
}

/**
 * How many steps the run took. A measurement, so no verdict.
 *
 * @stable
 */
export const stepCount: Scorer = {
  id: 'whorl/step-count',
  version: 1,
  score: (run) => ({ value: run.steps }),
}

/**
 * Input plus output tokens over the whole run.
 *
 * Declines rather than reporting zero when no response carried usage. A
 * provider that reports nothing is a real answer, and averaging its runs in as
 * free would understate every cohort it appears in.
 *
 * @stable
 */
export const tokensUsed: Scorer = {
  id: 'whorl/tokens-used',
  version: 1,
  score: (run) =>
    run.usageReported ? { value: run.usage.inputTokens + run.usage.outputTokens } : undefined,
}

/**
 * Steps whose assembly deviated from what the transcript implies. Zero is the healthy answer.
 *
 * @stable
 */
export const contextDeviations: Scorer = {
  id: 'whorl/context-deviations',
  version: 1,
  score: (run) => ({ value: run.deviations, passed: run.deviations === 0 }),
}

/**
 * The four that need no arguments, for a host that wants a starting set.
 *
 * Sub-runs are in scope like any other run. A compaction that failed is a real
 * fact, and every row carries `parentRunId` so a report that wants only
 * top-level runs can leave them out.
 *
 * @stable
 */
export const DEFAULT_SCORERS: readonly Scorer[] = [
  runCompleted,
  toolFailures,
  stepCount,
  contextDeviations,
]

/**
 * Whether the run called a named tool at all, however it turned out.
 *
 * @advanced
 */
export function toolCalled(name: string): Scorer {
  return {
    id: `whorl/tool-called:${name}`,
    version: 1,
    score: (run) => pass(run.toolCalls.some((call) => call.name === name)),
  }
}

/**
 * Whether the run called a named tool and got an answer back.
 *
 * @advanced
 */
export function toolSucceeded(name: string): Scorer {
  return {
    id: `whorl/tool-succeeded:${name}`,
    version: 1,
    score: (run) =>
      pass(
        run.toolCalls.some(
          (call) => call.name === name && call.outcome === 'completed' && call.isError !== true,
        ),
      ),
  }
}

/**
 * Whether the run was configured the way it was meant to be.
 *
 * This is the scorer that catches a misconfigured experiment, which is
 * otherwise a whole class of wrong conclusions that nothing complains about.
 * Only the fields named are checked, so a check for one model says nothing
 * about the renderer. A field that is itself an object — the sampling params,
 * the restatement cadence — is compared whole, so a check on the temperature
 * has to state the rest of the sampling block too. Half a block matches
 * nothing, and reports every run as misconfigured until it is stated in full.
 *
 * A run with no `context.assembled` in reach declines rather than failing. It
 * was not misconfigured; nobody can see how it was configured.
 *
 * @advanced
 */
export function recipeMatches(expected: Partial<RecipeSummary>): Scorer {
  const fields = Object.entries(expected).toSorted(([left], [right]) => left.localeCompare(right))
  return {
    // The field names are in the id, because a check of the model and a check
    // of the renderer are two different scorers and their scores must not pool.
    id: `whorl/recipe-matches:${fields.map(([name]) => name).join(',')}`,
    version: 1,
    score: (run) => {
      const recipe = run.recipe
      if (recipe === undefined) return undefined
      const actual = new Map<string, unknown>(Object.entries(recipe))
      return pass(fields.every(([name, value]) => same(actual.get(name), value)))
    },
  }
}

/**
 * Compares one recipe field by value.
 *
 * Arrays by their members, because several recipe fields are lists of versions.
 * Objects by their keys, because `cacheBreakpoint` is one — and two objects
 * compared by reference are never equal, so a check written against it would
 * report "misconfigured" on every run forever.
 */
function same(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return actual.length === expected.length && actual.every((item, at) => same(item, expected[at]))
  }
  if (isObject(actual) && isObject(expected)) {
    const keys = Object.keys(expected)
    return (
      Object.keys(actual).length === keys.length &&
      keys.every((key) => same(actual[key], expected[key]))
    )
  }
  return actual === expected
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A yes-or-no scorer records both the verdict and the 1 or 0 an average can use. */
function pass(held: boolean): ScoreResult {
  return { value: held ? 1 : 0, passed: held }
}
