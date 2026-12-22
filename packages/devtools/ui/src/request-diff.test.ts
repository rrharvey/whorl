import type { RequestBlock, RequestPart, StepRecord } from '../../dist/advanced.js'
import { describe, expect, it } from 'vitest'
import {
  blockText,
  diffLines,
  diffRequests,
  sharedPrefixBytes,
  type RebuiltRequest,
} from './request-diff.js'

const bytes = (value: string): number => new TextEncoder().encode(value).length

const part = (text: string, extra: Partial<RequestPart> = {}): RequestPart => ({
  kind: 'text',
  text,
  bytes: bytes(text),
  ...extra,
})

const block = (
  region: RequestBlock['region'],
  role: RequestBlock['role'],
  parts: readonly RequestPart[],
): RequestBlock => ({
  region,
  role,
  parts,
  bytes: parts.reduce((sum, each) => sum + each.bytes, 0),
})

const RECORD: StepRecord = {
  model: 'nimbus-large',
  providerId: 'nimbus',
  modelSettings: { maxOutputTokens: 512, temperature: 0.2 },
  assemblyPolicy: 'whorl/default@3',
  rendererVersion: 'nimbus/render@1',
  budgetEstimatorVersion: 'whorl/chars-4@1',
  includeDate: true,
  dataNotice: true,
  slotBlockPosition: 'before',
  contextIntegrity: 'verified',
  headNodeId: 'n1',
  assembledAt: 100,
  renderedHash: 'sha256:aa',
  deviations: [],
  substitutions: [],
  reducerVersion: 'whorl/reducer@1',
  resolverVersions: [],
  toolSchemaVersions: [],
  placementPolicy: 'substitute',
  slotOrderingVersions: [],
  restatementSteps: { systemPrompt: 0, tools: 0, slots: 0 },
  includeInterrupted: false,
}

const TOOLS = [{ name: 'forecast', description: 'reads a forecast', inputSchema: {} }]

const request = (
  blocks: readonly RequestBlock[],
  extra: Partial<Pick<RebuiltRequest, 'tools' | 'record'>> = {},
): RebuiltRequest => ({
  stepIndex: 0,
  status: 'match',
  body: JSON.stringify(blocks.map((each) => [each.role, each.parts.map((one) => one.text)])),
  system: [],
  blocks,
  tools: TOOLS,
  record: RECORD,
  ...extra,
})

const SYSTEM = block('system', 'system', [part('Answer about the weather.')])
const NOTE = block('slots', 'user', [part('umbrella: yes', { kind: 'data', source: 'notes' })])
const ASK = block('transcript', 'user', [part('will it rain?')])
const CALLS = block('transcript', 'assistant', [
  part('{"place":"Cedar Ridge"}', { kind: 'tool-call', name: 'forecast', toolCallId: 't1' }),
])
const RESULT = block('transcript', 'tool', [
  part('rain by noon', { kind: 'tool-result', toolCallId: 't1' }),
])

describe('diffLines', () => {
  it('marks the lines only one text has', () => {
    expect(diffLines('a\nb\nc', 'a\nx\nc')).toStrictEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'x' },
      { kind: 'same', text: 'c' },
    ])
  })

  it('keeps every line of two texts with nothing in common', () => {
    expect(diffLines('one', 'two\nthree').map((line) => line.kind)).toStrictEqual([
      'removed',
      'added',
      'added',
    ])
  })
})

describe('sharedPrefixBytes', () => {
  it('counts in UTF-8 bytes, so a character of several bytes counts as several', () => {
    expect(sharedPrefixBytes('héllo', 'héllp')).toBe(5)
    expect(sharedPrefixBytes('same', 'same')).toBe(4)
    expect(sharedPrefixBytes('', 'anything')).toBe(0)
  })
})

describe('blockText', () => {
  it("writes a tool call as the tool's name around its arguments", () => {
    expect(blockText(CALLS)).toBe('forecast({"place":"Cedar Ridge"})')
  })
})

describe('diffRequests', () => {
  it('calls two requests with the same body identical', () => {
    const diff = diffRequests(request([SYSTEM, ASK]), request([SYSTEM, ASK]))
    expect(diff.identical).toBe(true)
    expect(diff.firstChangedBlock).toBeUndefined()
    expect(diff.blocks.map((change) => change.status)).toStrictEqual(['same', 'same'])
    expect(diff.sharedPrefixBytes).toBe(diff.afterBytes)
  })

  it('marks the blocks a later step added at the end', () => {
    const before = request([SYSTEM, ASK])
    const after = request([SYSTEM, ASK, CALLS, RESULT])
    const diff = diffRequests(before, after)
    expect(diff.identical).toBe(false)
    expect(diff.blocks.map((change) => change.status)).toStrictEqual([
      'same',
      'same',
      'added',
      'added',
    ])
    expect(diff.firstChangedBlock).toBe(2)
    expect(diff.beforeBytes).toBe(bytes(before.body))
    expect(diff.afterBytes).toBe(bytes(after.body))
    // Everything but the closing bracket of the earlier body is still at the front.
    expect(diff.sharedPrefixBytes).toBe(bytes(before.body) - 1)
  })

  it('pairs a rewritten block with the one in its place, line by line', () => {
    const rewritten = block('slots', 'user', [
      part('umbrella: no', { kind: 'data', source: 'notes' }),
    ])
    const diff = diffRequests(request([SYSTEM, NOTE, ASK]), request([SYSTEM, rewritten, ASK]))
    expect(diff.blocks.map((change) => change.status)).toStrictEqual(['same', 'changed', 'same'])
    expect(diff.firstChangedBlock).toBe(1)
    expect(diff.blocks[1]?.lines).toStrictEqual([
      { kind: 'removed', text: 'umbrella: yes' },
      { kind: 'added', text: 'umbrella: no' },
    ])
  })

  it('does not pair blocks from different regions', () => {
    const diff = diffRequests(request([SYSTEM, NOTE]), request([SYSTEM, ASK]))
    expect(diff.blocks.map((change) => change.status)).toStrictEqual(['same', 'removed', 'added'])
  })

  it('says when the tools or the recorded settings differ', () => {
    const diff = diffRequests(
      request([SYSTEM, ASK]),
      request([SYSTEM, ASK], {
        tools: [],
        record: {
          ...RECORD,
          model: 'nimbus-small',
          modelSettings: { maxOutputTokens: 512, temperature: 0.9 },
        },
      }),
    )
    expect(diff.toolsChanged).toBe(true)
    expect(diff.settingsChanged).toStrictEqual(['model', 'modelSettings'])
  })
})
