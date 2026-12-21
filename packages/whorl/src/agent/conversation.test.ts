import type { MessageNode } from '../conversation/index.js'
import { tenantId } from '../events/index.js'
import { MemoryDriver } from '../memory/index.js'
import { readStream, type GuardrailInput, type ProposalHookContext } from '../run/index.js'
import { ModelStreamError } from '../run/model.js'
import { AssemblyError } from '../run/policy.js'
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

describe('sending files', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const picture = { data: png, mediaType: 'image/png', name: 'cat.png' }

  it('stores each file as a blob and shows the model its bytes beside the text', async () => {
    const driver = new MemoryDriver()
    const model = scriptedModel([{ text: 'A cat.' }])
    const chat = await startConversation(weather, model, { driver })
    const reply = await chat.send('what is this?', { files: [picture] })
    expect(reply.text).toBe('A cat.')
    expect(model.requests[0]?.messages.at(-1)?.text).toBe(
      'what is this?[image/png cat.png, 8 bytes]',
    )

    const scope = { tenantId: tenantId('local'), conversationId: chat.conversationId }
    const appended = (await readStream(driver, { scope: 'conversation', ...scope })).find(
      (event) => event.type === 'message.appended',
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a message.appended payload is a node
    const asked = appended?.payload as MessageNode | undefined
    expect(asked?.role).toBe('user')
    const file = asked?.parts[1]
    expect(file).toMatchObject({
      kind: 'ref',
      mediaType: 'image/png',
      bytes: 8,
      name: 'cat.png',
      tags: ['user-content'],
    })
    if (file?.kind !== 'ref') throw new Error('expected a ref part')
    expect(await driver.readBlob(scope, file.uri)).toStrictEqual(png)
    await chat.close()
  })

  it('sends a text file as text the model reads, in a tag naming the file', async () => {
    const model = scriptedModel([{ text: 'Noted.' }])
    const chat = await startConversation(weather, model)
    await chat.send('', {
      files: [
        { data: new TextEncoder().encode('buy milk'), mediaType: 'text/plain', name: 'todo.txt' },
      ],
    })
    await chat.close()
    expect(model.requests[0]?.messages.at(-1)?.text).toBe(
      '<file name="todo.txt" type="text/plain">\nbuy milk\n</file>',
    )
  })

  it('shows the model the file again on a later turn', async () => {
    const model = scriptedModel([{ text: 'A cat.' }, { text: 'Still a cat.' }])
    const chat = await startConversation(weather, model)
    await chat.send('what is this?', { files: [picture] })
    await chat.send('and now?')
    await chat.close()
    expect(model.requests[1]?.messages.map((message) => message.text)).toContain(
      'what is this?[image/png cat.png, 8 bytes]',
    )
  })

  it('fails the turn before any call when the renderer refuses the type', async () => {
    const model = scriptedModel([{ text: 'never sent' }])
    const refusing = {
      adapter: model.adapter,
      renderer: {
        ...model.renderer,
        render: (input: Parameters<typeof model.renderer.render>[0]) => {
          if (input.blocks.some((block) => block.parts.some((part) => part.kind === 'media'))) {
            throw new AssemblyError('unsupported-media', 'this provider takes no images')
          }
          return model.renderer.render(input)
        },
      },
    }
    const chat = await startConversation(weather, refusing)
    const reply = await chat.send('look', { files: [picture] })
    await chat.close()
    expect(reply.result).toMatchObject({ status: 'failed', code: 'unsupported-media' })
    expect(model.requests).toHaveLength(0)
  })

  it('counts an image by its stand-in weight, so a large one fits the budget', async () => {
    const small = defineAgent({ model: 'scripted-1', systemPrompt: 'Look.', budgetLimit: 4_000 })
    const model = scriptedModel([{ text: 'A big picture.' }])
    const chat = await startConversation(small, model)
    const big = { data: new Uint8Array(1_000_000), mediaType: 'image/jpeg', name: 'big.jpg' }
    const reply = await chat.send('what is this?', { files: [big] })
    await chat.close()
    expect(reply.result.status).toBe('completed')
  })
})

describe('files from a tool', () => {
  const chart = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const drawChart = tool({
    name: 'draw_chart',
    description: 'A chart of the week.',
    inputSchema: { type: 'object' },
    run: () => ({
      content: 'Here is the chart.',
      files: [{ data: chart, mediaType: 'image/png', name: 'week.png' }],
    }),
  })
  const charts = defineAgent({
    model: 'scripted-1',
    systemPrompt: 'Draw charts.',
    tools: [drawChart],
  })

  it('stores the files, tagged as tool output, and shows them to the model after the text', async () => {
    const driver = new MemoryDriver()
    const model = scriptedModel([
      { calls: [{ name: 'draw_chart', arguments: {} }] },
      { text: 'Rain on Tuesday.' },
    ])
    const chat = await startConversation(charts, model, { driver })
    const reply = await chat.send('show me the week')
    expect(reply.text).toBe('Rain on Tuesday.')
    expect(model.requests[1]?.messages.at(-1)?.text).toBe(
      'Here is the chart.[image/png week.png, 7 bytes]',
    )

    const scope = { tenantId: tenantId('local'), conversationId: chat.conversationId }
    const result = (await readStream(driver, { scope: 'conversation', ...scope }))
      .filter((event) => event.type === 'message.appended')
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a message.appended payload is a node
      .map((event) => event.payload as MessageNode)
      .find((node) => node.role === 'tool')
    expect(result?.parts.map((part) => [part.kind, part.mediaType, part.tags])).toStrictEqual([
      ['inline', 'text/plain', ['tool-io']],
      ['ref', 'image/png', ['tool-io']],
    ])
    const file = result?.parts[1]
    if (file?.kind !== 'ref') throw new Error('expected a ref part')
    expect(file.name).toBe('week.png')
    expect(await driver.readBlob(scope, file.uri)).toStrictEqual(chart)
    await chat.close()
  })

  it('shows the model the files again on a later turn', async () => {
    const model = scriptedModel([
      { calls: [{ name: 'draw_chart', arguments: {} }] },
      { text: 'Rain on Tuesday.' },
      { text: 'Still rain.' },
    ])
    const chat = await startConversation(charts, model)
    await chat.send('show me the week')
    await chat.send('and Wednesday?')
    await chat.close()
    expect(model.requests[2]?.messages.map((message) => message.text)).toContain(
      'Here is the chart.[image/png week.png, 7 bytes]',
    )
  })
})
