/**
 * What the inspector fetches about a run, asked for the first time a section
 * that shows it opens and kept for the rest of the visit.
 *
 * A collapsed outline needs only the run reports the timeline already holds.
 * Each fetch here is one section's: the context check, the scores, a step's
 * rebuilt request. Asking for all of them up front would make a long
 * conversation slow to open, so each is made on its first read.
 */

import type { ConversationTimeline } from '../../../dist/advanced.js'
import { createMemo, createResource, getOwner, runWithOwner, type Resource } from 'solid-js'
import type { Scope } from '../api.js'
import {
  fetchRunScore,
  fetchRunSlots,
  fetchRunVerify,
  fetchStepRequest,
  fetchSuspendedCall,
} from '../api.js'
import type { RunAnswers } from './RunSections.jsx'

/** A fetch's answer, or nothing when it failed. Reading a failed fetch throws. */
function settled<T>(resource: Resource<T>): T | undefined {
  return resource.error === undefined ? resource() : undefined
}

export interface AnswerSource {
  /**
   * What a section reads about one run. `step` names the model call a request
   * is for, and `previous` the call its Diff compares with.
   */
  answers(
    runId: string,
    step?: number,
    previous?: { readonly runId: string; readonly stepIndex: number },
  ): RunAnswers
  /** Asks again whether the run is waiting, after an answer was sent. */
  refetchSuspended(runId: string): void
}

/**
 * Makes the cache. Call it inside a component: each fetch is made under that
 * component, so it lives as long as the screen does and not as long as the
 * section that first asked.
 */
export function createAnswerSource(
  scope: () => Scope,
  timeline: () => ConversationTimeline,
): AnswerSource {
  const owner = getOwner()
  const cache = new Map<string, unknown>()

  /** One resource per key, made on first use under the screen's owner. */
  function once<T>(key: string, make: () => T): T {
    const found = cache.get(key)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each key is only ever made by one maker
    if (found !== undefined) return found as T
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- runWithOwner returns what make returned, or undefined only when make throws
    const made = runWithOwner(owner, make) as T
    cache.set(key, made)
    return made
  }

  const verify = (runId: string) =>
    once(`verify:${runId}`, () => createResource(() => fetchRunVerify(scope(), runId))[0])
  const scores = (runId: string) =>
    once(
      `scores:${runId}`,
      () => createResource(async () => (await fetchRunScore(scope(), runId)).scores)[0],
    )
  // Whether a run is suspended changes while it sits open, so this is asked
  // again each time the run records another event.
  const suspended = (runId: string) =>
    once(`suspended:${runId}`, () => {
      const count = createMemo(
        () => timeline().events.filter((event) => String(event.runId) === runId).length,
      )
      return createResource(count, () => fetchSuspendedCall(scope(), runId))
    })
  // Asked again each time the run records another step, so a model call opened
  // while its run is still going finds its own step's slots.
  const slots = (runId: string) =>
    once(`slots:${runId}`, () => {
      const steps = createMemo(
        () =>
          timeline().events.filter(
            (event) => String(event.runId) === runId && event.type === 'context.assembled',
          ).length,
      )
      return createResource(steps, () => fetchRunSlots(scope(), runId))[0]
    })
  const request = (runId: string, step: number) =>
    once(
      `request:${runId}:${step}`,
      () => createResource(() => fetchStepRequest(scope(), runId, step))[0],
    )

  return {
    answers(runId, step, previous) {
      const ownRequest = () => (step === undefined ? undefined : request(runId, step))
      const before = () =>
        previous === undefined ? undefined : request(previous.runId, previous.stepIndex)
      return {
        get verification() {
          return settled(verify(runId))
        },
        get verifyLoading() {
          return verify(runId).loading
        },
        get verifyError(): unknown {
          return verify(runId).error
        },
        get slots() {
          return settled(slots(runId))
        },
        get slotsLoading() {
          return slots(runId).loading
        },
        get request() {
          const found = ownRequest()
          return found === undefined ? undefined : settled(found)
        },
        get requestLoading() {
          return ownRequest()?.loading ?? false
        },
        get requestError(): unknown {
          return ownRequest()?.error
        },
        get previous() {
          const found = before()
          return found === undefined ? undefined : settled(found)
        },
        get previousLoading() {
          return before()?.loading ?? false
        },
        get previousError(): unknown {
          return before()?.error
        },
        get scores() {
          return settled(scores(runId))
        },
        get suspended() {
          return settled(suspended(runId)[0])
        },
        get suspendedLoading() {
          return suspended(runId)[0].loading
        },
      }
    },
    refetchSuspended(runId) {
      void suspended(runId)[1].refetch()
    },
  }
}
