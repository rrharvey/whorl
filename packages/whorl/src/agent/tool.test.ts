import { conversationId, principalId, runId, tenantId } from '../events/index.js'
import type { ToolContext } from '../tools/index.js'
import { describe, expect, it } from 'vitest'
import { clientTool, tool, type ToolSpec } from './tool.js'

const CONTEXT: ToolContext = {
  toolCallId: 'call_1',
  idempotencyKey: 'idem_1',
  scope: { tenantId: tenantId('acme'), conversationId: conversationId('conv_1') },
  runId: runId('run_1'),
  stepIndex: 0,
  principal: principalId('usr_1'),
  path: [],
  host: undefined,
  progress: () => {},
}

describe('tool', () => {
  it('defaults to a read-only declaration', () => {
    const handler = tool({
      name: 'echo',
      description: 'echoes the input',
      inputSchema: { type: 'object' },
      run: (args) => String(args['text']),
    })
    expect(handler.declaration.effectful).toBe(false)
    expect(handler.declaration.schemaVersion).toBe('1')
  })

  it('wraps a plain string into a ToolResult', async () => {
    const handler = tool({
      name: 'echo',
      description: 'echoes the input',
      inputSchema: { type: 'object' },
      run: (args) => String(args['text']),
    })
    await expect(handler.run({ text: 'hi' }, CONTEXT)).resolves.toEqual({ content: 'hi' })
  })

  it('passes a full ToolResult through unchanged', async () => {
    const handler = tool({
      name: 'fails',
      description: 'always errors',
      inputSchema: { type: 'object' },
      run: () => ({ content: 'no', isError: true }),
    })
    await expect(handler.run({}, CONTEXT)).resolves.toEqual({ content: 'no', isError: true })
  })

  it('carries effectful and honorsIdempotencyKey onto the declaration', () => {
    const handler = tool({
      name: 'send_email',
      description: 'sends an email',
      inputSchema: { type: 'object' },
      effectful: true,
      honorsIdempotencyKey: true,
      run: () => 'sent',
    })
    expect(handler.declaration).toMatchObject({ effectful: true, honorsIdempotencyKey: true })
  })

  it('carries keepNewestResults onto the declaration, and leaves it off when unset', () => {
    const openNote = tool({
      name: 'open_note',
      description: 'opens a note',
      inputSchema: { type: 'object' },
      keepNewestResults: 1,
      run: () => 'the note',
    })
    expect(openNote.declaration.keepNewestResults).toBe(1)
    const echo = tool({
      name: 'echo',
      description: 'echoes the input',
      inputSchema: { type: 'object' },
      run: () => 'hi',
    })
    expect('keepNewestResults' in echo.declaration).toBe(false)
  })

  it('carries strict onto the declaration only when it is true', () => {
    const schema = { type: 'object', properties: {}, additionalProperties: false }
    const forecast = tool({
      name: 'forecast',
      description: 'the weather for a city',
      inputSchema: schema,
      strict: true,
      run: () => 'sunny',
    })
    expect(forecast.declaration.strict).toBe(true)
    const loose = tool({
      name: 'loose',
      description: 'the weather, loosely',
      inputSchema: schema,
      strict: false,
      run: () => 'sunny',
    })
    expect('strict' in loose.declaration).toBe(false)
  })

  it('carries concurrent onto the declaration only when it is true', () => {
    const forecast = tool({
      name: 'forecast',
      description: 'the weather for a city',
      inputSchema: { type: 'object' },
      concurrent: true,
      run: () => 'sunny',
    })
    expect(forecast.declaration).toMatchObject({ effectful: false, concurrent: true })
    const alone = tool({
      name: 'alone',
      description: 'the weather, one city at a time',
      inputSchema: { type: 'object' },
      run: () => 'sunny',
    })
    expect('concurrent' in alone.declaration).toBe(false)
  })

  it('throws on concurrent beside effectful, which a plain JavaScript config can still pass', () => {
    const spec = {
      name: 'save_note',
      description: 'saves a note',
      inputSchema: { type: 'object' },
      effectful: true,
      honorsIdempotencyKey: true,
      concurrent: true,
      run: () => 'saved',
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what an untyped config passes
    expect(() => tool(spec as unknown as ToolSpec)).toThrow(/concurrent must be absent/)
  })

  it('awaits an async run function', async () => {
    const handler = tool({
      name: 'delayed',
      description: 'resolves later',
      inputSchema: { type: 'object' },
      run: async () => {
        await Promise.resolve()
        return 'done'
      },
    })
    await expect(handler.run({}, CONTEXT)).resolves.toEqual({ content: 'done' })
  })
})

const run = (): string => 'ok'

describe('showArguments', () => {
  const base = { name: 'echo', description: 'echoes the input', inputSchema: { type: 'object' } }

  it('lands on the declaration as given, and is absent when left out', () => {
    expect(tool({ ...base, run }).declaration).not.toHaveProperty('showArguments')
    expect(tool({ ...base, showArguments: true, run }).declaration.showArguments).toBe(true)
    expect(
      tool({ ...base, effectful: true, honorsIdempotencyKey: true, showArguments: false, run })
        .declaration.showArguments,
    ).toBe(false)
    expect(clientTool(base).declaration).not.toHaveProperty('showArguments')
    expect(clientTool({ ...base, showArguments: false }).declaration.showArguments).toBe(false)
  })
})
