import { runId as toRunId } from '@rharvey/whorl/events'
import type { LogRecord } from '@rharvey/whorl/log'
import { MemoryDriver } from '@rharvey/whorl/memory'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toolRegistry, type ReadOnlyTool } from '@rharvey/whorl/tools'
import { stepRequest, verifyRun } from './context.js'
import {
  CLOCK,
  clockTools,
  jsonRenderer,
  MODEL_SETTINGS,
  recordTurn,
  scriptedModel,
  SCOPE,
} from './fixtures.test-support.js'
import { addProviderOptions } from '@rharvey/whorl/run/advanced'
import type { RenderInput, ProviderRequest, Renderer } from '@rharvey/whorl/run'

/** A read-only tool declaration, kept from trimming when `keepNewestResults` is given. */
const declaration = (name: string, keepNewestResults?: number): ReadOnlyTool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
  ...(keepNewestResults === undefined ? {} : { keepNewestResults }),
})

/** A `context.assembled` record in the shape Whorl 0.3 stored, and any other record as it is. */
function asWrittenBy03(record: LogRecord): LogRecord {
  const text = new TextDecoder().decode(record.bytes)
  if (!text.includes('"type":"context.assembled"')) return record
  const old = text.replace('"modelSettings":', '"sampling":').replace('"v":2', '"v":1')
  expect(old).toContain('"sampling":')
  expect(old).toContain('"v":1')
  return { ...record, bytes: new TextEncoder().encode(old) }
}

describe('verifyRun', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it("rebuilding with the run's own renderer matches the recorded hash", async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.status).toBe('clean')
    expect(report.steps).toHaveLength(1)
    expect(report.steps[0]).toMatchObject({ status: 'match' })
  })

  it('rebuilds a step whose record holds its model settings under their old name', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    // Copy the conversation into a second log the way Whorl 0.3 wrote it.
    const older = new MemoryDriver()
    for (const stream of [
      { scope: 'conversation', ...SCOPE } as const,
      { scope: 'run', ...SCOPE, runId } as const,
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const records = await driver.read(stream, 1, 1000)
      // oxlint-disable-next-line eslint/no-await-in-loop
      const { handle } = await older.open(stream)
      // oxlint-disable-next-line eslint/no-await-in-loop
      await handle.append(records.map(asWrittenBy03))
      // oxlint-disable-next-line eslint/no-await-in-loop
      await handle.close()
    }

    const report = await verifyRun(older, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.steps).toHaveLength(1)
    expect(report.steps[0]).toMatchObject({ status: 'match' })
    const request = await stepRequest(older, SCOPE, runId, 0, { renderer: jsonRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)
    expect(request.record.modelSettings).toStrictEqual(MODEL_SETTINGS)
  })

  it('rebuilds a step with the provider options its record names', async () => {
    const optionsRenderer: Renderer = {
      ...jsonRenderer,
      version: 'fake/options@1',
      render(input: RenderInput): ProviderRequest {
        const body: Record<string, unknown> = { model: input.model }
        addProviderOptions(body, 'fake', input.modelSettings, { model: 'use model' })
        return {
          ...jsonRenderer.render(input),
          rendererVersion: 'fake/options@1',
          body: new TextEncoder().encode(JSON.stringify(body)),
        }
      },
    }
    // JSON drops the `undefined`, so the log cannot hold it. The live request
    // must leave it out too, or the hashes differ.
    const providerOptions = { fake: { tier: 'fast', gone: undefined }, other: { seed: 7 } }
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello', {
      renderer: optionsRenderer,
      stepSettings: () => ({ modelSettings: { ...MODEL_SETTINGS, providerOptions } }),
    })

    const request = await stepRequest(driver, SCOPE, runId, 0, { renderer: optionsRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)
    expect(request.body).toContain('"tier":"fast"')
    expect(request.body).not.toContain('seed')
    expect(request.record.modelSettings.providerOptions).toStrictEqual({
      fake: { tier: 'fast' },
      other: { seed: 7 },
    })
  })

  it('rebuilds a step after a retry with the note the record names, in a block of its own', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([{ text: 'see example.com' }, { text: 'noon' }]),
      'what time is it?',
      {
        guardrails: [
          {
            id: 'no-links',
            version: '1',
            check: ({ text }) =>
              text.includes('example.com')
                ? {
                    verdict: 'retry',
                    note: 'Answer without a link.',
                    fallback: { verdict: 'allow' },
                  }
                : { verdict: 'allow' },
          },
        ],
      },
    )

    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.steps.map((step) => step.status)).toStrictEqual(['match', 'match'])

    const request = await stepRequest(driver, SCOPE, runId, 1, { renderer: jsonRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)
    expect(request.blocks.map((block) => `${block.region}/${block.role}`)).toStrictEqual([
      'system/system',
      'transcript/user',
      'notes/user',
    ])
    expect(request.blocks.at(-1)?.parts[0]?.text).toContain('Answer without a link.')
    expect(request.record.guardrailNotes).toStrictEqual([
      { guardrailId: 'no-links', text: request.blocks.at(-1)?.parts[0]?.text },
    ])
  })

  it('rebuilds a step that sent an image and a PDF, bytes and all, and matches', async () => {
    // A renderer that writes every block in full, so the hash covers each
    // file's bytes the way a provider's renderer does.
    const fullRenderer: Renderer = {
      ...jsonRenderer,
      version: 'fake/full@1',
      render(input: RenderInput): ProviderRequest {
        const body = new TextEncoder().encode(JSON.stringify(input.blocks))
        return { ...jsonRenderer.render(input), body, rendererVersion: 'fake/full@1' }
      },
    }
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7])
    const pdf = new TextEncoder().encode('%PDF-1.7 a small file')
    const runId = await recordTurn(driver, scriptedModel([{ text: 'a cat' }]), 'what is this?', {
      renderer: fullRenderer,
      files: [
        { data: png, mediaType: 'image/png', name: 'cat.png' },
        { data: pdf, mediaType: 'application/pdf', name: 'notes.pdf' },
      ],
    })

    const report = await verifyRun(driver, SCOPE, runId, { renderer: fullRenderer })
    expect(report.status).toBe('clean')
    const request = await stepRequest(driver, SCOPE, runId, 0, { renderer: fullRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)
    expect(request.body).toContain(Buffer.from(png).toString('base64'))
    expect(request.body).toContain(Buffer.from(pdf).toString('base64'))
    expect(
      request.blocks.at(-1)?.parts.map((part) => [part.kind, part.text, part.name]),
    ).toStrictEqual([
      ['text', 'what is this?', undefined],
      ['media', '[image/png, 7 bytes]', 'cat.png'],
      ['media', `[application/pdf, ${pdf.length} bytes]`, 'notes.pdf'],
    ])
  })

  it('rebuilds each step with the tool choice its record names', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it?',
      {
        tools: clockTools().registry,
        stepSettings: ({ stepIndex }) =>
          stepIndex === 0
            ? { model: 'small', toolChoice: { kind: 'tool', name: 'clock' } }
            : { model: 'big', toolChoice: { kind: 'none' } },
      },
    )

    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.status).toBe('clean')
    expect(report.steps.map((step) => step.status)).toStrictEqual(['match', 'match'])
  })

  it('rebuilds a step that offered a strict tool, and shows the tool as strict', async () => {
    // A renderer that writes each offered tool in full, `strict` included, the
    // way a provider's renderer does. Only `strict: true` is written.
    const toolsRenderer: Renderer = {
      ...jsonRenderer,
      version: 'fake/tools@1',
      render(input: RenderInput): ProviderRequest {
        const body = new TextEncoder().encode(
          JSON.stringify(
            input.tools.map((tool) => ({
              name: tool.name,
              schema: tool.inputSchema,
              ...(tool.strict === true ? { strict: true } : {}),
            })),
          ),
        )
        return { ...jsonRenderer.render(input), body, rendererVersion: 'fake/tools@1' }
      },
    }
    const strictClock = {
      ...CLOCK,
      strict: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }
    const runId = await recordTurn(driver, scriptedModel([{ text: 'noon' }]), 'what time is it?', {
      tools: toolRegistry([{ declaration: strictClock, run: () => ({ content: 'noon' }) }]),
      renderer: toolsRenderer,
    })

    const report = await verifyRun(driver, SCOPE, runId, { renderer: toolsRenderer })
    expect(report.status).toBe('clean')
    const request = await stepRequest(driver, SCOPE, runId, 0, { renderer: toolsRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)
    expect(request.tools).toStrictEqual([
      {
        name: 'clock',
        description: 'reads the time',
        inputSchema: strictClock.inputSchema,
        strict: true,
      },
    ])
  })

  it('rebuilds each step with the system prompt its record names', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it?',
      {
        tools: clockTools().registry,
        stepSettings: ({ stepIndex }) =>
          stepIndex === 0
            ? { toolChoice: { kind: 'tool', name: 'clock' } }
            : {
                toolChoice: { kind: 'none' },
                systemPrompt: { text: 'say the time', version: 'reply@1' },
              },
      },
    )

    // The run's plain renderer is enough. Each step's record holds the prompt it ran with.
    const report = await verifyRun(driver, SCOPE, runId, { renderer: jsonRenderer })
    expect(report.status).toBe('clean')
    expect(report.steps.map((step) => step.status)).toStrictEqual(['match', 'match'])
  })

  it('a renderer that produces different bytes is a mismatch, not a false positive', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const driftedRenderer: Renderer = {
      providerId: 'fake',
      version: 'fake/json@1',
      render(input: RenderInput): ProviderRequest {
        const rebuilt = jsonRenderer.render(input)
        return { ...rebuilt, body: new TextEncoder().encode('something else entirely') }
      },
    }

    const report = await verifyRun(driver, SCOPE, runId, { renderer: driftedRenderer })
    expect(report.status).toBe('diverged')
    expect(report.steps[0]?.status).toBe('mismatch')
  })

  it('a step from another renderer version cannot be checked, which is not a mismatch', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const newer: Renderer = { ...jsonRenderer, version: 'fake/json@2' }

    const report = await verifyRun(driver, SCOPE, runId, { renderer: newer })
    expect(report.status).toBe('incomplete')
    expect(report.steps[0]).toMatchObject({
      status: 'unavailable',
      reason: 'this step was rendered by fake/json@1, and this build renders fake/json@2',
    })
  })

  it('rebuilds a step with whichever listed renderer carries its recorded version', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const newer: Renderer = { ...jsonRenderer, version: 'fake/json@2' }
    const other: Renderer = { ...jsonRenderer, providerId: 'other', version: 'other/json@1' }

    const report = await verifyRun(driver, SCOPE, runId, {
      renderer: newer,
      renderers: [other, jsonRenderer],
    })
    expect(report.status).toBe('clean')
    expect(report.steps[0]?.status).toBe('match')
  })

  it('names every version it holds when none matches the step', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const newer: Renderer = { ...jsonRenderer, version: 'fake/json@2' }
    const other: Renderer = { ...jsonRenderer, providerId: 'other', version: 'other/json@1' }

    const report = await verifyRun(driver, SCOPE, runId, { renderer: newer, renderers: [other] })
    expect(report.steps[0]).toMatchObject({
      status: 'unavailable',
      reason:
        'this step was rendered by fake/json@1, and this build renders fake/json@2, other/json@1',
    })
  })

  it('a run with no assembled step is incomplete, not diverged — there is nothing to contradict', async () => {
    // A run id that names no run at all reads back as an empty stream, the
    // same shape as one that assembled nothing.
    const report = await verifyRun(driver, SCOPE, toRunId('run_does_not_exist'), {
      renderer: jsonRenderer,
    })
    expect(report.status).toBe('incomplete')
    expect(report.steps).toHaveLength(0)
  })
})

describe('stepRequest', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('lists every block of the request in order, with its region, text and size', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it?',
      { tools: clockTools().registry },
    )

    const request = await stepRequest(driver, SCOPE, runId, 1, { renderer: jsonRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)

    expect(request.blocks.map((block) => `${block.region}/${block.role}`)).toStrictEqual([
      'system/system',
      'transcript/user',
      'transcript/assistant',
      'transcript/tool',
    ])
    const [system, user, assistant, tool] = request.blocks
    // The system section has no message behind it. Every transcript block does.
    expect(system?.nodeId).toBeUndefined()
    expect(user?.nodeId).toBeDefined()
    expect(user?.parts[0]).toMatchObject({ kind: 'text', text: 'what time is it?', bytes: 16 })
    // Bytes over four, rounded up, which is the recorded estimator.
    expect(user?.estimatedTokens).toBe(4)
    expect(assistant?.parts.map((part) => part.kind)).toStrictEqual(['text', 'tool-call'])
    expect(assistant?.parts[1]).toMatchObject({ name: 'clock', toolCallId: 'call_1', text: '{}' })
    expect(tool?.parts[0]).toMatchObject({ kind: 'tool-result', text: '"noon"', isError: false })
    // A block weighs what its parts weigh.
    for (const block of request.blocks) {
      expect(block.bytes).toBe(block.parts.reduce((sum, part) => sum + part.bytes, 0))
    }
    // The last message is where the next step can read from the provider's cache.
    expect(request.blocks.filter((block) => block.cacheBreakpoint === true)).toHaveLength(1)
    expect(tool?.cacheBreakpoint).toBe(true)
    expect(request.tools.map((offered) => offered.name)).toStrictEqual(['clock'])
  })

  it('marks the results a tool keeps, and the message that asked, when given the tools', async () => {
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it?',
      { tools: clockTools().registry },
    )
    const tools = [{ name: 'clock', keepNewestResults: 1 }]

    const request = await stepRequest(driver, SCOPE, runId, 1, { renderer: jsonRenderer, tools })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)
    expect(request.blocks.map((block) => block.kept === true)).toStrictEqual([
      false,
      false,
      true,
      true,
    ])
    // Without the tools, nothing says which results were kept.
    const plain = await stepRequest(driver, SCOPE, runId, 1, { renderer: jsonRenderer })
    if (plain.status !== 'match') throw new Error(`expected a match, got ${plain.status}`)
    expect(plain.blocks.some((block) => block.kept === true)).toBe(false)
  })

  it('rebuilds a step with a skill catalog and a loaded skill', async () => {
    const skill = '<skill name="storm-safety" version="3">\nLead with the warning.\n</skill>'
    const registry = toolRegistry([
      {
        declaration: {
          name: 'load_skill',
          description: 'Loads a skill.',
          inputSchema: { type: 'object' },
          schemaVersion: '1',
          effectful: false,
          keepNewestResults: 4,
        },
        // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
        run: async () => ({ content: skill }),
      },
    ])
    const runId = await recordTurn(
      driver,
      scriptedModel([
        {
          text: '',
          toolCalls: [{ id: 'call_1', name: 'load_skill', args: { name: 'storm-safety' } }],
        },
        { text: 'Take care.' },
      ]),
      'is it safe?',
      {
        tools: registry,
        skills: [{ name: 'storm-safety', description: 'Advice on severe weather warnings.' }],
      },
    )

    const request = await stepRequest(driver, SCOPE, runId, 1, {
      renderer: jsonRenderer,
      tools: registry.declarations,
    })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)
    const system = request.blocks.find((block) => block.region === 'system')
    expect(system?.parts[1]).toMatchObject({ origin: 'assembly' })
    expect(system?.parts[1]?.text).toContain('- storm-safety: Advice on severe weather warnings.')
    const loaded = request.blocks.at(-1)
    expect(loaded?.parts[0]?.text).toBe(skill)
    expect(loaded?.kept).toBe(true)
  })

  it('lists a tool a skill held back on the steps before the skill loaded', async () => {
    const skill = '<skill name="storm-safety" version="3">\nLead with the warning.\n</skill>'
    const registry = toolRegistry([
      // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
      { declaration: declaration('load_skill', 4), run: async () => ({ content: skill }) },
      // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
      { declaration: declaration('find_shelter'), run: async () => ({ content: 'the library' }) },
    ])
    const runId = await recordTurn(
      driver,
      scriptedModel([
        {
          text: '',
          toolCalls: [{ id: 'call_1', name: 'load_skill', args: { name: 'storm-safety' } }],
        },
        { text: 'Take care.' },
      ]),
      'is it safe?',
      {
        tools: registry,
        skills: [
          {
            name: 'storm-safety',
            description: 'Advice on severe weather warnings.',
            tools: ['find_shelter'],
          },
        ],
      },
    )

    const options = { renderer: jsonRenderer, tools: registry.declarations }
    const before = await stepRequest(driver, SCOPE, runId, 0, options)
    if (before.status !== 'match') throw new Error(`expected a match, got ${before.status}`)
    expect(before.tools.map((tool) => tool.name)).toStrictEqual(['load_skill'])
    expect(before.heldTools).toStrictEqual([{ name: 'find_shelter', skills: ['storm-safety'] }])

    const after = await stepRequest(driver, SCOPE, runId, 1, options)
    if (after.status !== 'match') throw new Error(`expected a match, got ${after.status}`)
    expect(after.tools.map((tool) => tool.name)).toStrictEqual(['load_skill', 'find_shelter'])
    expect(after).not.toHaveProperty('heldTools')
  })

  it('says which system parts the agent configured and which assembly added', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello', {
      tools: clockTools().registry,
    })

    const request = await stepRequest(driver, SCOPE, runId, 0, { renderer: jsonRenderer })
    if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)

    const system = request.blocks.find((block) => block.region === 'system')
    expect(system?.parts[0]).toMatchObject({ text: 'be terse', origin: 'config' })
    // Offering a tool makes assembly add its notice on reading tool results.
    const added = system?.parts.filter((part) => part.origin === 'assembly') ?? []
    expect(added.length).toBeGreaterThan(0)
    expect(system?.parts.map((part) => part.text)).toStrictEqual(request.system)
  })

  it('states the settings the record holds, on a rebuilt step and on one that cannot be rebuilt', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const rebuilt = await stepRequest(driver, SCOPE, runId, 0, { renderer: jsonRenderer })
    if (rebuilt.status !== 'match') throw new Error(`expected a match, got ${rebuilt.status}`)
    expect(rebuilt.record).toMatchObject({
      model: 'fake-model',
      providerId: 'fake',
      modelSettings: { maxOutputTokens: 64 },
      rendererVersion: 'fake/json@1',
      budgetEstimatorVersion: 'whorl/chars-4@1',
      slotBlockPosition: 'after',
      dataNotice: true,
      deviations: [],
    })
    expect(rebuilt.record.renderedHash).toMatch(/^sha256:/)

    // Another renderer version cannot rebuild the bytes. The record still reads.
    const newer: Renderer = { ...jsonRenderer, version: 'fake/json@2' }
    const unavailable = await stepRequest(driver, SCOPE, runId, 0, { renderer: newer })
    expect(unavailable.status).toBe('unavailable')
    expect(unavailable.record).toStrictEqual(rebuilt.record)
  })

  it('carries the blocks of a rebuild whose hash is not the recorded one', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const drifted: Renderer = {
      providerId: 'fake',
      version: 'fake/json@1',
      render(input: RenderInput): ProviderRequest {
        return { ...jsonRenderer.render(input), body: new TextEncoder().encode('other bytes') }
      },
    }

    const request = await stepRequest(driver, SCOPE, runId, 0, { renderer: drifted })
    if (request.status !== 'mismatch') throw new Error(`expected a mismatch, got ${request.status}`)
    expect(request.body).toBe('other bytes')
    expect(request.blocks.length).toBeGreaterThan(0)
    expect(request.recordedHash).toBe(request.record.renderedHash)
    expect(request.rebuiltHash).not.toBe(request.recordedHash)
  })
})

describe('rebuilding a step that sent files, on the memory driver', () => {
  it('reads the bytes back from the blob store and matches', async () => {
    const driver = new MemoryDriver()
    const fullRenderer: Renderer = {
      ...jsonRenderer,
      version: 'fake/full@1',
      render(input: RenderInput): ProviderRequest {
        const body = new TextEncoder().encode(JSON.stringify(input.blocks))
        return { ...jsonRenderer.render(input), body, rendererVersion: 'fake/full@1' }
      },
    }
    const runId = await recordTurn(driver, scriptedModel([{ text: 'a cat' }]), 'look', {
      renderer: fullRenderer,
      files: [{ data: new Uint8Array([1, 2, 3, 4]), mediaType: 'image/webp', name: 'a.webp' }],
    })
    const report = await verifyRun(driver, SCOPE, runId, { renderer: fullRenderer })
    expect(report.status).toBe('clean')
    expect(report.steps[0]).toMatchObject({ status: 'match' })
    await driver.close()
  })
})

describe('rebuilding a step after a tool returned a file', () => {
  const fullRenderer: Renderer = {
    ...jsonRenderer,
    version: 'fake/full@1',
    render(input: RenderInput): ProviderRequest {
      const body = new TextEncoder().encode(JSON.stringify(input.blocks))
      return { ...jsonRenderer.render(input), body, rendererVersion: 'fake/full@1' }
    },
  }
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6])
  const pdf = new TextEncoder().encode('%PDF-1.7 the week in rain')
  const charting = toolRegistry([
    {
      declaration: CLOCK,
      run: () => ({
        content: 'Here is the week.',
        files: [{ data: pdf, mediaType: 'application/pdf', name: 'week.pdf' }],
      }),
    },
  ])

  for (const [label, open] of [
    ['memory', () => new MemoryDriver()],
    ['SQLite', () => new SqliteDriver({ path: ':memory:' })],
  ] as const) {
    it(`reads the user's image and the tool's PDF back and matches, on the ${label} driver`, async () => {
      const driver = open()
      const runId = await recordTurn(
        driver,
        scriptedModel([
          { text: '', toolCalls: [{ id: 'c1', name: 'clock', args: {} }] },
          { text: 'rain' },
        ]),
        'what is this?',
        {
          renderer: fullRenderer,
          tools: charting,
          files: [{ data: png, mediaType: 'image/png', name: 'cat.png' }],
        },
      )
      const report = await verifyRun(driver, SCOPE, runId, { renderer: fullRenderer })
      expect(report.status).toBe('clean')
      const request = await stepRequest(driver, SCOPE, runId, 1, { renderer: fullRenderer })
      if (request.status !== 'match') throw new Error(`expected a match, got ${request.status}`)
      expect(request.body).toContain(Buffer.from(png).toString('base64'))
      expect(request.body).toContain(Buffer.from(pdf).toString('base64'))
      expect(request.blocks.at(-1)?.parts.map((part) => [part.kind, part.text])).toStrictEqual([
        ['tool-result', `Here is the week.[application/pdf week.pdf, ${pdf.length} bytes]`],
      ])
      await driver.close()
    })
  }
})
