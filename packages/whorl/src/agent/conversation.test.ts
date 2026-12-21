import { tenantId } from '../events/index.js'
import { MemoryDriver } from '../memory/index.js'
import { readStream, type GuardrailInput, type ProposalHookContext } from '../run/index.js'
import { ModelStreamError } from '../run/model.js'
import { scriptedModel } from '../run/testing.js'
import { describe, expect, it } from 'vitest'
import { startConversation } from './conversation.js'
import { agentRunOptions, defineAgent } from './definition.js'
import { clientTool, tool } from './tool.js'

const getForecast = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  run: ({ city }) => `sunny in ${String(city)}`,
})

const weather = defineAgent({
  model: 'scripted-1',
  systemPrompt: 'Answer weather questions.',
  tools: [getForecast],
})

describe('startConversation', () => {
  it('answers two messages in one conversation', async () => {
    const model = scriptedModel([{ text: 'Hello.' }, { text: 'Still here.' }])
    const chat = await startConversation(weather, model)
    expect((await chat.send('hi')).text).toBe('Hello.')
    expect((await chat.send('are you there?')).text).toBe('Still here.')
    await chat.close()
    expect(model.requests[1]?.messages.map((message) => message.text)).toContain('hi')
  })

  it('runs the tools the model asks for before it answers', async () => {
    const model = scriptedModel([
      { calls: [{ name: 'get_forecast', arguments: { city: 'Lisbon' } }] },
      (request) => ({ text: `The tool said: ${request.messages.at(-1)?.text ?? ''}` }),
    ])
    const chat = await startConversation(weather, model)
    const reply = await chat.send('Lisbon?')
    await chat.close()
    expect(reply.text).toBe('The tool said: sunny in Lisbon')
    expect(reply.result.status).toBe('completed')
    expect(reply.runId).toMatch(/^run_/)
  })

  it('reports a failed run with no text and the reason in its result', async () => {
    const failing = scriptedModel()
    const broken = {
      renderer: failing.renderer,
      adapter: {
        providerId: 'scripted',
        send: () =>
          Promise.reject(
            new ModelStreamError('offline', 'the provider is down', { parts: [], deltaCount: 0 }),
          ),
      },
    }
    const chat = await startConversation(weather, broken)
    const reply = await chat.send('hi')
    await chat.close()
    expect(reply.text).toBe('')
    expect(reply.result.status).toBe('failed')
  })
})

describe('a client-side tool', () => {
  const confirm = clientTool({
    name: 'confirm',
    description: 'Asks the user to confirm an action.',
    inputSchema: { type: 'object', properties: { question: { type: 'string' } } },
    suspensionTimeoutMs: 60_000,
  })
  const notes = defineAgent({
    model: 'scripted-1',
    systemPrompt: 'Take notes.',
    tools: [getForecast, confirm],
  })

  it('is offered after the server tools, in the definition order, and has no handler', () => {
    const options = agentRunOptions(notes, scriptedModel())
    expect(options.assembly.tools?.map((each) => each.name)).toStrictEqual([
      'get_forecast',
      'confirm',
    ])
    expect(options.assembly.tools?.[1]).toMatchObject({
      clientSide: true,
      suspensionTimeoutMs: 60_000,
    })
    expect(options.tools?.get('confirm')).toBeUndefined()
  })

  it('pauses the run, and the client answer carries it on', async () => {
    const model = scriptedModel([
      { calls: [{ name: 'confirm', arguments: { question: 'Delete the note?' } }] },
      (request) => ({ text: `The user said ${request.messages.at(-1)?.text ?? ''}.` }),
    ])
    const chat = await startConversation(notes, model)
    const paused = await chat.send('Delete my note')
    if (paused.result.status !== 'suspended') throw new Error('the run did not pause')
    const reply = await chat.answer(paused.runId, paused.result.toolCallId, { content: 'yes' })
    await chat.close()
    expect(reply.text).toBe('The user said yes.')
  })

  it('refuses a client tool with the name of a server tool', () => {
    expect(() =>
      defineAgent({
        model: 'm',
        systemPrompt: 'p',
        tools: [
          getForecast,
          clientTool({ name: 'get_forecast', description: 'd', inputSchema: {} }),
        ],
      }),
    ).toThrow(/two tools are declared with the name get_forecast/)
  })
})

describe('a host context', () => {
  interface NotesHost {
    readonly owner: string
  }
  const MARKER = 'owner-7f3a-never-logged'

  const seenByTool: unknown[] = []
  const whoseNotes = tool<NotesHost>({
    name: 'whose_notes',
    description: 'Says whose notes these are.',
    inputSchema: { type: 'object' },
    run: (_args, context) => {
      seenByTool.push(context.host.owner)
      return 'the notes are yours'
    },
  })

  const seenByHook: unknown[] = []
  const seenByGuardrail: unknown[] = []
  const notes = defineAgent<NotesHost>({
    model: 'scripted-1',
    systemPrompt: 'Take notes.',
    tools: [whoseNotes],
    hooks: [
      {
        id: 'see-host',
        version: '1',
        run: (ctx: ProposalHookContext<NotesHost>) => {
          seenByHook.push(ctx.host.owner)
          return Promise.resolve()
        },
      },
    ],
    guardrails: [
      {
        id: 'see-host',
        version: '1',
        check: (input: GuardrailInput<NotesHost>) => {
          seenByGuardrail.push(input.host.owner)
          return { verdict: 'allow' as const }
        },
      },
    ],
  })

  it('reaches every tool, hook and guardrail, and never the log', async () => {
    const driver = new MemoryDriver()
    const model = scriptedModel([
      { calls: [{ name: 'whose_notes', arguments: {} }] },
      (request) => ({ text: request.messages.at(-1)?.text ?? '' }),
    ])
    const chat = await startConversation(notes, model, {
      driver,
      hostContext: { owner: MARKER },
    })
    const reply = await chat.send('whose notes?')
    expect(reply.text).toBe('the notes are yours')
    expect(seenByTool).toContain(MARKER)
    expect(seenByHook).toContain(MARKER)
    expect(seenByGuardrail).toContain(MARKER)

    const scope = { tenantId: tenantId('local'), conversationId: chat.conversationId }
    const logged = [
      ...(await readStream(driver, { scope: 'conversation', ...scope })),
      ...(await readStream(driver, { scope: 'run', ...scope, runId: reply.runId })),
    ]
    await chat.close()
    await driver.close()
    expect(logged.length).toBeGreaterThan(0)
    expect(JSON.stringify(logged)).not.toContain(MARKER)
  })

  it('is required by the type of a definition that names one', async () => {
    const model = scriptedModel()
    // @ts-expect-error -- a definition with a host context type needs a hostContext
    const missing = startConversation(notes, model)
    await (await missing).close()
    const plain = await startConversation(defineAgent({ model: 'm', systemPrompt: 'p' }), model)
    expect(plain.conversationId).toBeTypeOf('string')
    await plain.close()
  })
})
