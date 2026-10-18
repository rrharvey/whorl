import { conversationId, principalId, runId, tenantId } from '@rrharvey/whorl-events'
import type { ToolContext } from '@rrharvey/whorl-tools'
import { describe, expect, it } from 'vitest'
import { tool } from './tool.js'

/** None of these tools spends anything, so a meter that refuses everything is enough. */
const CONTEXT: ToolContext = {
  toolCallId: 'call_1',
  idempotencyKey: 'idem_1',
  meter: {
    model: () => Promise.reject(new Error('no model calls in this test')),
    spend: () => {
      throw new Error('no spend in this test')
    },
  },
  scope: { tenantId: tenantId('acme'), conversationId: conversationId('conv_1') },
  runId: runId('run_1'),
  principal: principalId('usr_1'),
  path: [],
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
