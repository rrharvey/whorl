/**
 * Where experiment declarations live.
 *
 * Not a projection, and that is the whole shape of it. A score is derived from
 * a log and keyed on the event it came from; a declaration is derived from
 * nothing, has no source event, and is written before anything has run. It is
 * the same kind of object a dataset is: it folds nothing, keeps no read
 * position, appears in no register, and is **never registered with the deletion
 * gate**. A registered reader holds a person's erasure until it has caught up,
 * and a store of configuration has no business being in front of one.
 *
 * **A declaration is immutable and editing one writes the next version.** A
 * score is meaningless without the exact configuration it ran under, so a
 * declaration that could be rewritten underneath a finished run would make
 * every score that named it unreadable. `declare` on an id that is already here
 * writes version N+1 and leaves N alone.
 *
 * **The check runs at declare time, not at start.** A declaration naming a knob
 * this build does not have is refused now — before the ceiling has been spent
 * and the answer turns out to be about a configuration nobody ran.
 */

import type { TenantId } from '../events/index.js'
import { checkExperiment } from './experiment-parse.js'
import {
  DEFAULT_FAIL_FAST_AFTER,
  DEFAULT_TRIALS,
  ExperimentError,
  type ExperimentDeclaration,
  type ExperimentId,
  type ExperimentInput,
} from './experiment.js'

/**
 * Where experiment declarations and their executions are kept.
 *
 * @stable
 */
export interface ExperimentStore {
  /**
   * Checks a declaration and stores it, as version 1 or as the next version of
   * one already here.
   *
   * Rejects a declaration this build cannot run, and rejects an id another
   * tenant holds — handing that one over would both say what somebody else has
   * and answer "declared" to a request that declared nothing.
   */
  declare(input: ExperimentInput): Promise<ExperimentDeclaration>

  /** One version, or the newest when none is named. */
  experiment(
    experimentId: ExperimentId,
    version?: number,
  ): Promise<ExperimentDeclaration | undefined>

  /** Every version of one experiment, oldest first. Empty when there is no such experiment. */
  versions(experimentId: ExperimentId): Promise<readonly number[]>
}

/**
 * Fills in the two defaults and checks the rest.
 *
 * `trials` and `failFastAfter` land on the stored row as numbers, so the runner
 * reads what was declared and never depends on what the default is today.
 *
 * @advanced
 */
export function resolveExperiment(input: ExperimentInput, version: number): ExperimentDeclaration {
  const issues = checkExperiment(input)
  if (issues.length > 0) {
    throw new ExperimentError(
      'invalid-declaration',
      `experiment ${input.experimentId} cannot be declared: ${issues.join('; ')}`,
      issues,
    )
  }
  return {
    experimentId: input.experimentId,
    tenantId: input.tenantId,
    version,
    ...(input.label === undefined ? {} : { label: input.label }),
    datasetId: input.datasetId,
    datasetVersion: input.datasetVersion,
    baseline: input.baseline ?? {},
    variants: input.variants ?? [],
    trials: input.trials ?? DEFAULT_TRIALS,
    ceiling: input.ceiling,
    failFastAfter: input.failFastAfter ?? DEFAULT_FAIL_FAST_AFTER,
    ...(input.specs === undefined ? {} : { specs: input.specs }),
    scorers: input.scorers,
    declaredBy: input.declaredBy,
    declaredAt: input.declaredAt,
  }
}

/**
 * The refusal names the id the caller already knows and nothing else about it.
 *
 * @advanced
 */
export function wrongTenant(experimentId: ExperimentId, tenantId: TenantId): ExperimentError {
  return new ExperimentError(
    'wrong-tenant',
    `experiment ${experimentId} belongs to another tenant, so it is not ${String(tenantId)}'s`,
  )
}

/**
 * An experiment store that keeps everything in memory. For tests, and for
 * nothing else — a declaration a suite is meant to run twice has to survive a
 * restart.
 *
 * @stable
 */
export class MemoryExperimentStore implements ExperimentStore {
  readonly #versions = new Map<ExperimentId, ExperimentDeclaration[]>()

  declare(input: ExperimentInput): Promise<ExperimentDeclaration> {
    const held = this.#versions.get(input.experimentId) ?? []
    const previous = held.at(-1)
    if (previous !== undefined && previous.tenantId !== input.tenantId) {
      return Promise.reject(wrongTenant(input.experimentId, input.tenantId))
    }
    let declaration: ExperimentDeclaration
    try {
      declaration = resolveExperiment(input, (previous?.version ?? 0) + 1)
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    held.push(declaration)
    this.#versions.set(input.experimentId, held)
    return Promise.resolve(declaration)
  }

  experiment(
    experimentId: ExperimentId,
    version?: number,
  ): Promise<ExperimentDeclaration | undefined> {
    const held = this.#versions.get(experimentId) ?? []
    if (version === undefined) return Promise.resolve(held.at(-1))
    return Promise.resolve(held.find((one) => one.version === version))
  }

  versions(experimentId: ExperimentId): Promise<readonly number[]> {
    return Promise.resolve((this.#versions.get(experimentId) ?? []).map((one) => one.version))
  }
}
