/**
 * The kit that qualifies a model provider.
 *
 * A provider author calls {@link runProviderConformance} with a factory and a
 * set of recorded exchanges, and gets the whole suite as vitest cases. The kit
 * plays each recorded response back through a stand-in `fetch`, so it needs
 * no key and no network, and it knows nothing of any one provider's format.
 */

import { describe, expect, it } from 'vitest'
import {
  checkAbortBefore,
  checkAbortMidStream,
  checkAbortWhileWaiting,
  checkBadRequest,
  checkBrokenStream,
  checkDeltasNotAwaited,
  checkFixtureCoverage,
  checkProviderIds,
  checkProviderOptions,
  checkRecordedBytes,
  checkRendererIsPure,
  checkResponse,
  checkRetryAfter,
  checkServerErrorRetried,
  DEFAULT_ERROR_BODIES,
  streamingFixture,
} from './checks.js'
import type { ProviderFactory, ProviderFixture } from './fixture.js'

/**
 * Settings for {@link runProviderConformance}.
 *
 * @stable
 */
export interface ProviderConformanceOptions {
  /**
   * The recorded exchanges. Between them they must hold one answer that
   * streams text and one that calls a tool.
   */
  readonly fixtures: readonly ProviderFixture[]
  /**
   * The body of an error response at a given status, as the provider writes
   * one. Defaults to `{"error":{"type":"http_<status>","message":"status <status>"}}`
   * as JSON, which suits most HTTP APIs.
   */
  readonly errorBody?: (status: number) => string
}

/** Where a stream is cut, as a share of the recorded body. */
const CUT_POINTS = [0.25, 0.5, 0.75] as const

/**
 * Registers the provider conformance cases under one `describe` block.
 *
 * @stable
 */
export function runProviderConformance(
  name: string,
  factory: ProviderFactory,
  options: ProviderConformanceOptions,
): void {
  const { fixtures } = options
  const errors =
    options.errorBody === undefined
      ? DEFAULT_ERROR_BODIES
      : { ...DEFAULT_ERROR_BODIES, body: options.errorBody }

  describe(`provider conformance: ${name}`, () => {
    it('has fixtures that stream text and call a tool', () => {
      expect(() => {
        checkFixtureCoverage(fixtures)
      }).not.toThrow()
    })

    it('names one provider in the renderer and the adapter', () => {
      expect(() => {
        checkProviderIds(factory)
      }).not.toThrow()
    })

    describe.each(fixtures.map((fixture) => [fixture.name, fixture] as const))(
      '%s',
      (_, fixture) => {
        it('renders the recorded bytes', () => {
          expect(() => {
            checkRecordedBytes(factory, fixture)
          }).not.toThrow()
        })
        it('renders the same bytes with another clock, randomness, no network and no environment', () => {
          expect(() => {
            checkRendererIsPure(factory, fixture)
          }).not.toThrow()
        })
        it('turns the recorded response into the expected answer', async () => {
          await expect(checkResponse(factory, fixture)).resolves.toBeUndefined()
        })
        it.each(CUT_POINTS)(
          'keeps what arrived when the stream breaks at %s of the body',
          async (fraction) => {
            await expect(checkBrokenStream(factory, fixture, fraction)).resolves.toBeUndefined()
          },
        )
      },
    )

    it("sends its own provider's options, and no other provider's", () => {
      expect(() => {
        checkProviderOptions(factory, streamingFixture(fixtures))
      }).not.toThrow()
    })

    describe('streaming', () => {
      it('finishes without waiting on onDelta', async () => {
        await expect(
          checkDeltasNotAwaited(factory, streamingFixture(fixtures)),
        ).resolves.toBeUndefined()
      })
      it('stops with what arrived when the caller aborts mid-stream', async () => {
        await expect(
          checkAbortMidStream(factory, streamingFixture(fixtures)),
        ).resolves.toBeUndefined()
      })
    })

    describe('retries', () => {
      it('waits as long as retry-after asks, and reports the retry first', async () => {
        await expect(
          checkRetryAfter(factory, streamingFixture(fixtures), errors),
        ).resolves.toBeUndefined()
      })
      it('retries a server error after a wait of its own', async () => {
        await expect(
          checkServerErrorRetried(factory, streamingFixture(fixtures), errors),
        ).resolves.toBeUndefined()
      })
      it('does not retry a bad request', async () => {
        await expect(
          checkBadRequest(factory, streamingFixture(fixtures), errors),
        ).resolves.toBeUndefined()
      })
      it('stops when the signal is already aborted', async () => {
        await expect(checkAbortBefore(factory, streamingFixture(fixtures))).resolves.toBeUndefined()
      })
      it('stops when the caller aborts during the wait before a retry', async () => {
        await expect(
          checkAbortWhileWaiting(factory, streamingFixture(fixtures), errors),
        ).resolves.toBeUndefined()
      })
    })
  })
}
