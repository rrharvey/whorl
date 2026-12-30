/**
 * The protocol fixtures, checked three ways.
 *
 * 1. Each file in `protocol/fixtures/` is what `buildFixtures()` builds from
 *    raw events today. Set `WHORL_WRITE_FIXTURES=1` to rewrite the files after
 *    a deliberate change, then run `pnpm format`.
 * 2. Each file is valid against `fixture.schema.json`, with every frame held
 *    to the strict client-event schema.
 * 3. whorl/browser's own frame reader, resume positions, and fold, replayed
 *    over each file, reach every checkpoint. That is what makes the fixtures a
 *    conformance set: they record what the reference client does.
 */

import { readdirSync, writeFileSync } from 'node:fs'
import { CLIENT_PROTOCOL_VERSION } from '../client/index.js'
import { describe, expect, it } from 'vitest'
import { currentPath } from './fold.js'
import {
  buildFixtures,
  type Expectation,
  type Fixture,
  type FixtureFrame,
} from './protocol-fixtures.test-support.js'
import { FIXTURES_DIR, protocolValidator, readJson } from './protocol-schema.test-support.js'
import { createResumeState, type ResumeState } from './resume.js'
import { EMPTY_FOLDED_STATE, foldEvent, resetProvisional, type FoldedState } from './state.js'

const built = buildFixtures()
const writing = process.env['WHORL_WRITE_FIXTURES'] === '1'

function fileFor(name: string): URL {
  return new URL(`${name}.json`, FIXTURES_DIR)
}

if (writing) {
  for (const fixture of built) {
    writeFileSync(fileFor(fixture.name), `${JSON.stringify(fixture, null, 2)}\n`)
  }
}

/** The frame as it travels: the text between two blank lines. */
function sseText(frame: FixtureFrame): string {
  const id = frame.id === undefined ? '' : `id: ${frame.id}\n`
  return `event: ${frame.event}\n${id}data: ${JSON.stringify(frame.data)}`
}

/** The client's state in the fixture's own terms: plain arrays and objects, and null for nothing. */
function observe(state: FoldedState, resume: ResumeState): Expectation {
  const { tree, provisional } = state
  const position = resume.position()
  return {
    tree: {
      nodes: Array.from(tree.nodes.values()),
      children: Object.fromEntries(tree.children),
      roots: tree.roots,
      branches: tree.branches,
      head: tree.head ?? null,
    },
    currentPath: currentPath(tree).map((node) => node.nodeId),
    provisional: {
      deltas: Array.from(provisional.deltas.values()),
      toolCalls: Array.from(provisional.toolCalls.values()),
      ...(provisional.progress === undefined ? {} : { progress: provisional.progress }),
    },
    position: { ...position, runId: position.runId ?? null },
  }
}

/** Plain JSON, so a comparison sees only what a file can hold. */
function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value))
}

function readFixture(name: string): Fixture {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked against the fixture schema below
  return readJson(fileFor(name)) as Fixture
}

describe('protocol fixtures', () => {
  it('has one file per built fixture, and no others', () => {
    const files = readdirSync(FIXTURES_DIR)
      .filter((file) => file.endsWith('.json'))
      .toSorted()
    expect(files).toStrictEqual(built.map((fixture) => `${fixture.name}.json`).toSorted())
  })

  const strict = protocolValidator('strict')

  describe.each(built.map((fixture) => [fixture.name, fixture] as const))(
    '%s',
    (_name, fixture) => {
      it('matches what the builder makes from raw events today', () => {
        expect(
          readJson(fileFor(fixture.name)),
          'stale fixture: rerun with WHORL_WRITE_FIXTURES=1, then pnpm format',
        ).toStrictEqual(plain(fixture))
      })

      it('is valid against the strict fixture schema', () => {
        expect(strict.checkFixture(readJson(fileFor(fixture.name)))).toStrictEqual([])
      })

      it('proves the protocol version whorl-browser speaks, and every caught-up frame says so', () => {
        const file = readFixture(fixture.name)
        expect(file.protocol).toBe(CLIENT_PROTOCOL_VERSION)
        const caughtUp = file.connections.flatMap((connection) =>
          connection.frames.filter((candidate) => candidate.event === 'caught-up'),
        )
        expect(caughtUp.length).toBeGreaterThan(0)
        for (const candidate of caughtUp) {
          expect(candidate.data).toStrictEqual({ protocol: file.protocol })
        }
      })

      it('ends every connection on a checkpoint', () => {
        for (const connection of readFixture(fixture.name).connections) {
          expect(connection.checkpoints.at(-1)?.after).toBe(connection.frames.length)
        }
      })

      it("reaches every checkpoint through whorl-browser's own code", () => {
        const file = readFixture(fixture.name)
        const resume = createResumeState()
        let state = EMPTY_FOLDED_STATE
        for (const [index, connection] of file.connections.entries()) {
          resume.watchRun(connection.request.runId)
          expect(resume.query(), `connection ${index}: what the client asks for`).toStrictEqual(
            connection.request,
          )
          // Every new connection drops the streamed text, and the calls of any
          // run it does not watch.
          state = resetProvisional(state, connection.request.runId)
          let read = 0
          const checkpoints = connection.checkpoints
          for (const frame of connection.frames) {
            const outcome = resume.accept(sseText(frame))
            if (outcome.kind === 'event') state = foldEvent(state, outcome.event)
            read += 1
            for (const checkpoint of checkpoints.filter((candidate) => candidate.after === read)) {
              expect(
                plain(observe(state, resume)),
                `connection ${index}, after frame ${read}: ${checkpoint.note}`,
              ).toStrictEqual(checkpoint.expect)
            }
          }
        }
      })
    },
  )
})
