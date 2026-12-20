/**
 * The shim, against fixtures built by hand. What a matched call answers with,
 * what a miss answers with under each policy that ships, and that a result
 * kept in a blob is read from the source conversation rather than copied.
 */

import { conversationId, runId, tenantId, toolCallId, type ContentPart } from '../events/index.js'
import { type StorageDriver } from '../log/index.js'
import { blobUri } from '../log/driver.js'
import { MemoryDriver } from '../memory/index.js'
import type { FulfilmentRequest } from '../run/index.js'
import type { ToolDeclaration, ToolEvalSpec } from '../tools/index.js'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Fixture, FixtureSet } from './fixtures.js'
import { createReplayFulfiller } from './fulfiller.js'

const SCOPE = { tenantId: tenantId('tenant_1'), conversationId: conversationId('conv_1') }
const SOURCE_RUN = runId('run_source')

function inline(text: string): ContentPart {
  return {
    kind: 'inline',
    mediaType: 'text/plain',
    bytes: text.length,
    hash: 'sha256:text',
    tags: ['tool-io'],
    data: text,
  }
}

let nextId = 0

function fixture(
  name: string,
  args: Record<string, unknown>,
  outcome: Fixture['outcome'],
): Fixture {
  nextId += 1
  return {
    sourceRunId: SOURCE_RUN,
    sourceToolCallId: toolCallId(`call_${nextId}`),
    name,
    arguments: args,
    outcome,
  }
}

function answered(name: string, args: Record<string, unknown>, text: string): Fixture {
  return fixture(name, args, { kind: 'result', result: inline(text), isError: false })
}

function set(fixtures: readonly Fixture[]): FixtureSet {
  return { sourceRunId: SOURCE_RUN, scope: SCOPE, fixtures }
}

function readOnly(name: string): ToolDeclaration {
  return {
    name,
    description: 'a tool that only reads',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    effectful: false,
  }
}

function effectful(name: string): ToolDeclaration {
  return {
    name,
    description: 'a tool that changes the world',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    effectful: true,
    honorsIdempotencyKey: true,
  }
}

function call(declaration: ToolDeclaration, args: Record<string, unknown>): FulfilmentRequest {
  return {
    toolCallId: toolCallId('live_1'),
    name: declaration.name,
    arguments: args,
    raw: inline(JSON.stringify(args)),
    declaration,
    stepIndex: 0,
    idempotencyKey: 'key_1',
  }
}

let driver: StorageDriver

beforeEach(() => {
  driver = new MemoryDriver()
  nextId = 0
})

describe('the replay shim', () => {
  it('answers a matched call and says which recording answered it', async () => {
    const recorded = answered('search', { query: 'whorl' }, 'two hits')
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(readOnly('search'), { query: 'whorl' }))

    expect(fulfilment).toEqual({
      kind: 'result',
      result: { content: 'two hits', isError: false },
      fixture: {
        sourceRunId: SOURCE_RUN,
        sourceToolCallId: recorded.sourceToolCallId,
        matchTier: 'exact',
      },
    })
  })

  it('hands back the answer a recording ended its turn with', async () => {
    const recorded = fixture(
      'search',
      { query: 'nothing' },
      { kind: 'result', result: inline('no hits'), isError: false, endTurn: inline('None found.') },
    )
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(readOnly('search'), { query: 'nothing' }))

    expect(fulfilment).toMatchObject({
      kind: 'result',
      result: { content: 'no hits', isError: false, endTurn: { text: 'None found.' } },
    })
  })

  it('hands back an ending the recording kept internal, because a guardrail checked endings', async () => {
    const recorded = fixture(
      'search',
      { query: 'nothing' },
      {
        kind: 'result',
        result: inline('no hits'),
        isError: false,
        endTurn: { ...inline('None found.'), tags: ['internal'] },
      },
    )
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(readOnly('search'), { query: 'nothing' }))

    expect(fulfilment).toMatchObject({
      kind: 'result',
      result: { endTurn: { text: 'None found.' } },
    })
  })

  it('hands back the slot writes a recording made, with a value kept in a blob read back as text', async () => {
    const text = 'a note too long to inline'
    const uri = await driver.putBlob(SCOPE, {
      hash: 'sha256:note',
      bytes: new TextEncoder().encode(text),
    })
    const ref: ContentPart = {
      kind: 'ref',
      mediaType: 'text/plain',
      bytes: text.length,
      hash: 'sha256:note',
      tags: [],
      uri,
    }
    const recorded = fixture(
      'notes',
      {},
      {
        kind: 'result',
        result: inline('opened'),
        isError: false,
        slots: [
          { op: 'state.set', slot: 'open-note', member: { kind: 'value', value: ref } },
          { op: 'state.remove', slot: 'pinned', key: 'n1' },
        ],
      },
    )
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(readOnly('notes'), {}))

    expect(fulfilment).toMatchObject({
      kind: 'result',
      result: {
        content: 'opened',
        slots: [
          {
            op: 'state.set',
            slot: 'open-note',
            member: { kind: 'value', value: { kind: 'inline', data: text } },
          },
          { op: 'state.remove', slot: 'pinned', key: 'n1' },
        ],
      },
    })
  })

  it('misses when a slot value the recording wrote cannot be read', async () => {
    const missing: ContentPart = {
      kind: 'ref',
      mediaType: 'text/plain',
      bytes: 4,
      hash: 'sha256:gone',
      tags: [],
      uri: blobUri('sha256:gone'),
    }
    const recorded = fixture(
      'notes',
      {},
      {
        kind: 'result',
        result: inline('opened'),
        isError: false,
        slots: [{ op: 'state.set', slot: 'open-note', member: { kind: 'value', value: missing } }],
      },
    )
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(readOnly('notes'), {}))

    expect(fulfilment.kind).toBe('failure')
  })

  it('replays a recorded failure as a failure', async () => {
    const recorded = fixture(
      'fetch',
      { url: 'https://example.test' },
      { kind: 'failure', failure: { code: 'timeout', message: 'no answer in time' } },
    )
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(readOnly('fetch'), { url: 'https://example.test' }))

    expect(fulfilment).toEqual({
      kind: 'failure',
      failure: { code: 'timeout', message: 'no answer in time' },
      fixture: {
        sourceRunId: SOURCE_RUN,
        sourceToolCallId: recorded.sourceToolCallId,
        matchTier: 'exact',
      },
    })
  })

  it('replays a refusal as a result the model can read', async () => {
    const recorded = fixture(
      'pay',
      {},
      { kind: 'result', result: inline('declined'), isError: true },
    )
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(readOnly('pay'), {}))

    expect(fulfilment).toMatchObject({
      kind: 'result',
      result: { content: 'declined', isError: true },
    })
  })

  it('reads a result the recording kept in a blob', async () => {
    const text = 'a result too long to inline'
    const uri = await driver.putBlob(SCOPE, {
      hash: 'sha256:blob',
      bytes: new TextEncoder().encode(text),
    })
    const ref: ContentPart = {
      kind: 'ref',
      mediaType: 'text/plain',
      bytes: text.length,
      hash: 'sha256:blob',
      tags: ['tool-io'],
      uri,
    }
    const recorded = fixture('report', {}, { kind: 'result', result: ref, isError: false })
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(readOnly('report'), {}))

    expect(fulfilment).toMatchObject({ kind: 'result', result: { content: text } })
  })

  it('misses when the blob a result pointed at is gone', async () => {
    const ref: ContentPart = {
      kind: 'ref',
      mediaType: 'text/plain',
      bytes: 12,
      hash: 'sha256:missing',
      tags: ['tool-io'],
      uri: blobUri('sha256:missing'),
    }
    const shim = createReplayFulfiller({
      driver,
      fixtures: set([fixture('report', {}, { kind: 'result', result: ref, isError: false })]),
    })

    const fulfilment = await shim.fulfil(call(readOnly('report'), {}))

    // The miss says the content is gone, not that nothing matched. Something
    // did match, and the two send whoever reads this to different places.
    expect(fulfilment).toEqual({
      kind: 'failure',
      failure: {
        code: 'fixture-miss',
        message: 'the recorded result for report could not be read from the source conversation',
        retriable: false,
      },
    })
  })

  it('spends an unreadable recording, so the next one gets a chance', async () => {
    const gone: ContentPart = {
      kind: 'ref',
      mediaType: 'text/plain',
      bytes: 12,
      hash: 'sha256:missing',
      tags: ['tool-io'],
      uri: blobUri('sha256:missing'),
    }
    const shim = createReplayFulfiller({
      driver,
      fixtures: set([
        fixture('report', {}, { kind: 'result', result: gone, isError: false }),
        answered('report', {}, 'the second recording'),
      ]),
    })

    const one = await shim.fulfil(call(readOnly('report'), {}))
    const two = await shim.fulfil(call(readOnly('report'), {}))

    expect(one).toMatchObject({ kind: 'failure' })
    expect(two).toMatchObject({ kind: 'result', result: { content: 'the second recording' } })
  })

  it('fails a miss for a tool with no spec', async () => {
    const shim = createReplayFulfiller({
      driver,
      fixtures: set([answered('search', { query: 'whorl' }, 'two hits')]),
    })

    const fulfilment = await shim.fulfil(call(readOnly('search'), { query: 'something else' }))

    expect(fulfilment).toEqual({
      kind: 'failure',
      failure: {
        code: 'fixture-miss',
        message: 'no recorded call to search matched at exact or identity',
        retriable: false,
      },
    })
  })

  it('stubs a miss when the tool declared a result to stub with', async () => {
    const spec: ToolEvalSpec = {
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      defaultMissPolicy: 'stub',
      stubResult: { content: '2026-08-15T00:00:00Z' },
    }
    const shim = createReplayFulfiller({
      driver,
      fixtures: set([]),
      specs: new Map([['clock', spec]]),
    })

    const fulfilment = await shim.fulfil(call(readOnly('clock'), {}))

    // No `fixture` block: a stand-in has no recorded call behind it, and that
    // absence is how a reader tells one from a match.
    expect(fulfilment).toEqual({
      kind: 'result',
      result: { content: '2026-08-15T00:00:00Z' },
    })
  })

  it('refuses to stub for a tool that changes the world', async () => {
    const spec: ToolEvalSpec = {
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      defaultMissPolicy: 'stub',
      stubResult: { content: 'paid' },
    }
    const shim = createReplayFulfiller({
      driver,
      fixtures: set([]),
      specs: new Map([['pay', spec]]),
    })

    const fulfilment = await shim.fulfil(call(effectful('pay'), { amount: 100 }))

    expect(fulfilment).toMatchObject({ kind: 'failure', failure: { code: 'stub-refused' } })
  })

  it('fails a miss for a policy that is not built', async () => {
    const spec: ToolEvalSpec = {
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      defaultMissPolicy: 'simulate',
    }
    const shim = createReplayFulfiller({
      driver,
      fixtures: set([]),
      specs: new Map([['search', spec]]),
    })

    const fulfilment = await shim.fulfil(call(readOnly('search'), { query: 'a' }))

    expect(fulfilment).toMatchObject({
      kind: 'failure',
      failure: { code: 'miss-policy-not-built' },
    })
  })

  it('says positional is not built when the tool asked for it', async () => {
    const spec: ToolEvalSpec = {
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: true,
      safeToReplayLive: false,
      defaultMissPolicy: 'fail',
    }
    const shim = createReplayFulfiller({
      driver,
      fixtures: set([answered('search', { query: 'whorl' }, 'two hits')]),
      specs: new Map([['search', spec]]),
    })

    const fulfilment = await shim.fulfil(call(readOnly('search'), { query: 'other' }))

    expect(fulfilment).toEqual({
      kind: 'failure',
      failure: {
        code: 'fixture-miss',
        message:
          'no recorded call to search matched at exact or identity, and positional matching, which this tool allows, is not built yet',
        retriable: false,
      },
    })
  })

  it('spends a fixture, so a repeated call gets the next recording', async () => {
    const first = answered('clock', {}, 'noon')
    const second = answered('clock', {}, 'one')
    const shim = createReplayFulfiller({ driver, fixtures: set([first, second]) })

    const one = await shim.fulfil(call(readOnly('clock'), {}))
    const two = await shim.fulfil(call(readOnly('clock'), {}))
    const three = await shim.fulfil(call(readOnly('clock'), {}))

    expect(one).toMatchObject({ result: { content: 'noon' } })
    expect(two).toMatchObject({ result: { content: 'one' } })
    expect(three).toMatchObject({ kind: 'failure', failure: { code: 'fixture-miss' } })
  })

  it('answers an effectful tool from a fixture, and never runs it', async () => {
    const recorded = answered('sendMail', { to: 'a@example.test' }, 'sent')
    const shim = createReplayFulfiller({ driver, fixtures: set([recorded]) })

    const fulfilment = await shim.fulfil(call(effectful('sendMail'), { to: 'a@example.test' }))

    expect(fulfilment).toMatchObject({ kind: 'result', result: { content: 'sent' } })
  })
})
