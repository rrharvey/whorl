import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { conversationId, principalId, runId, tenantId } from '../events/index.js'
import { startConversation } from '../agent/conversation.js'
import { defineAgent } from '../agent/definition.js'
import { scriptedModel } from '../run/testing.js'
import type { ToolContext, ToolHandler } from '../tools/index.js'
import {
  compareMcpTools,
  listMcpTools,
  mcpTools,
  resultText,
  type McpClient,
  type McpToolList,
} from './tools.js'

const open: Client[] = []

afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()))
})

// A weather server with one read-only tool, one that writes, and one that fails.
async function weatherServer(): Promise<Client> {
  const server = new McpServer({ name: 'weather', version: '1.0.0' })
  server.registerTool(
    'get_forecast',
    {
      title: 'Forecast',
      description: 'The forecast for a city.',
      inputSchema: z.object({ city: z.string() }),
      annotations: { readOnlyHint: true },
    },
    ({ city }) => ({ content: [{ type: 'text', text: `sunny in ${city}` }] }),
  )
  server.registerTool(
    'save_city',
    { description: 'Saves a favorite city.', inputSchema: z.object({ city: z.string() }) },
    ({ city }) => ({ content: [{ type: 'text', text: `saved ${city}` }] }),
  )
  server.registerTool('broken', { description: 'Always fails.' }, () => {
    throw new Error('the station is offline')
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'whorl-test', version: '1.0.0' })
  await client.connect(clientSide)
  open.push(client)
  return client
}

/** A server whose one tool draws a map, returned as an MCP image block. */
async function mapServer(png: Uint8Array): Promise<Client> {
  const server = new McpServer({ name: 'maps', version: '1.0.0' })
  server.registerTool('radar', { description: 'The rain radar.' }, () => ({
    content: [
      { type: 'text', text: 'Rain moving east.' },
      { type: 'image', mimeType: 'image/png', data: Buffer.from(png).toString('base64') },
    ],
  }))
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await server.connect(serverSide)
  const client = new Client({ name: 'whorl-test', version: '1.0.0' })
  await client.connect(clientSide)
  open.push(client)
  return client
}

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

function named(tools: readonly ToolHandler[], name: string): ToolHandler {
  const found = tools.find((each) => each.declaration.name === name)
  if (found === undefined) {
    throw new Error(`no tool ${name}`)
  }
  return found
}

describe('listMcpTools', () => {
  it('keeps the name, description, schema and read-only hint of each tool', async () => {
    const list = await listMcpTools(await weatherServer())
    expect(list.tools.map((tool) => tool.name)).toStrictEqual([
      'get_forecast',
      'save_city',
      'broken',
    ])
    expect(list.tools[0]).toStrictEqual({
      name: 'get_forecast',
      description: 'The forecast for a city.',
      inputSchema: expect.objectContaining({ type: 'object', required: ['city'] }),
      annotations: { readOnlyHint: true },
    })
    expect(JSON.parse(JSON.stringify(list))).toStrictEqual(list)
  })

  it('follows the pages a server returns', async () => {
    const pages: McpClient = {
      listTools: (params) =>
        Promise.resolve(
          params?.cursor === undefined
            ? { tools: [{ name: 'a', inputSchema: {} }], nextCursor: 'two' }
            : { tools: [{ name: 'b', inputSchema: {} }] },
        ),
      callTool: () => Promise.resolve({}),
    }
    const list = await listMcpTools(pages)
    expect(list.tools.map((tool) => tool.name)).toStrictEqual(['a', 'b'])
  })
})

function version(list: McpToolList): string | undefined {
  return mcpTools(list, { server: 's' })[0]?.declaration.schemaVersion
}

describe('mcpTools', () => {
  it('names each tool after its server and makes every tool effectful by default', async () => {
    const tools = mcpTools(await listMcpTools(await weatherServer()), { server: 'weather' })
    expect(tools.map((tool) => tool.declaration.name)).toStrictEqual([
      'weather__get_forecast',
      'weather__save_city',
      'weather__broken',
    ])
    expect(named(tools, 'weather__get_forecast').declaration).toMatchObject({
      effectful: true,
      honorsIdempotencyKey: false,
      description: 'The forecast for a city.',
    })
    expect(named(tools, 'weather__get_forecast').declaration.inputSchema).not.toHaveProperty(
      '$schema',
    )
  })

  it('makes a tool read-only when the host names it, or trusts the hint when told to', async () => {
    const list = await listMcpTools(await weatherServer())
    const named1 = mcpTools(list, { server: 'weather', readOnly: ['save_city'] })
    expect(named(named1, 'weather__save_city').declaration.effectful).toBe(false)
    expect(named(named1, 'weather__get_forecast').declaration.effectful).toBe(true)
    const hinted = mcpTools(list, { server: 'weather', trustReadOnlyHint: true })
    expect(named(hinted, 'weather__get_forecast').declaration.effectful).toBe(false)
    expect(named(hinted, 'weather__save_city').declaration.effectful).toBe(true)
  })

  it('moves schemaVersion only when the description or schema changes', () => {
    const tool = { name: 't', description: 'd', inputSchema: { type: 'object' } }
    expect(version({ tools: [tool] })).toMatch(/^mcp-[0-9a-f]{12}$/)
    expect(version({ tools: [tool] })).toBe(version({ tools: [{ ...tool }] }))
    expect(version({ tools: [{ ...tool, description: 'e' }] })).not.toBe(version({ tools: [tool] }))
  })

  it('refuses names that could not be split or sent', () => {
    const list = { tools: [{ name: 'get_forecast', inputSchema: {} }] }
    expect(() => mcpTools(list, { server: 'my__weather' })).toThrow(/no "__" inside/)
    expect(() => mcpTools(list, { server: 'weather_' })).toThrow(/no "_" at the end/)
    expect(() => mcpTools(list, { server: 'wea:ther' })).toThrow(/letters, digits/)
    expect(() => mcpTools(list, { server: 'w'.repeat(60) })).toThrow(/1 to 64/)
    expect(() =>
      mcpTools({ tools: [...list.tools, ...list.tools] }, { server: 'weather' }),
    ).toThrow(/two tools/)
  })

  it('refuses a read-only name or an eval spec for a tool the list lacks, or of the wrong kind', () => {
    const list = { tools: [{ name: 'get_forecast', inputSchema: {} }] }
    expect(() => mcpTools(list, { server: 'w', readOnly: ['nope'] })).toThrow(/lacks/)
    const effectfulSpec = {
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      defaultMissPolicy: 'fail',
    } as const
    expect(() =>
      mcpTools(list, {
        server: 'w',
        readOnly: ['get_forecast'],
        evalSpecs: { get_forecast: effectfulSpec },
      }),
    ).toThrow(/read-only eval spec/)
    expect(
      mcpTools(list, { server: 'w', evalSpecs: { get_forecast: effectfulSpec } })[0]?.evalSpec,
    ).toBe(effectfulSpec)
  })

  it('calls the tool on its server under its own name', async () => {
    const client = await weatherServer()
    const tools = mcpTools(await listMcpTools(client), { server: 'weather', client })
    expect(
      await named(tools, 'weather__get_forecast').run({ city: 'Oslo' }, CONTEXT),
    ).toStrictEqual({
      content: 'sunny in Oslo',
    })
  })

  it('answers the model with an error when the tool or the server fails', async () => {
    const client = await weatherServer()
    const list = await listMcpTools(client)
    const tools = mcpTools(list, { server: 'weather', client })
    expect(await named(tools, 'weather__broken').run({}, CONTEXT)).toStrictEqual({
      content: 'the station is offline',
      isError: true,
    })
    // The saved list still has a tool the server has since dropped.
    const stale = mcpTools(
      { tools: [{ name: 'gone', inputSchema: {} }] },
      { server: 'weather', client },
    )
    expect(await stale[0]?.run({}, CONTEXT)).toMatchObject({
      content: expect.stringContaining('The weather server could not run gone'),
      isError: true,
    })
  })

  it('fails a call with a code when no client was given', async () => {
    const tools = mcpTools({ tools: [{ name: 't', inputSchema: {} }] }, { server: 'w' })
    await expect(tools[0]?.run({}, CONTEXT)).rejects.toMatchObject({ code: 'mcp-not-connected' })
  })

  it('runs in a conversation like any other tool', async () => {
    const client = await weatherServer()
    const agent = defineAgent({
      model: 'scripted-1',
      systemPrompt: 'Answer weather questions.',
      tools: mcpTools(await listMcpTools(client), { server: 'weather', client }),
    })
    const model = scriptedModel([
      { calls: [{ name: 'weather__get_forecast', arguments: { city: 'Lisbon' } }] },
      (request) => ({ text: `The tool said: ${request.messages.at(-1)?.text ?? ''}` }),
    ])
    const chat = await startConversation(agent, model)
    const reply = await chat.send('Lisbon?')
    await chat.close()
    expect(reply.text).toBe('The tool said: sunny in Lisbon')
  })
})

describe('an image from an MCP server', () => {
  it('reaches the model as a file inside the tool result', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 7])
    const client = await mapServer(png)
    const agent = defineAgent({
      model: 'scripted-1',
      systemPrompt: 'Answer weather questions.',
      tools: mcpTools(await listMcpTools(client), { server: 'maps', client }),
    })
    const model = scriptedModel([
      { calls: [{ name: 'maps__radar', arguments: {} }] },
      { text: 'Rain soon.' },
    ])
    const chat = await startConversation(agent, model)
    await chat.send('Will it rain?')
    await chat.close()
    expect(model.requests[1]?.messages.at(-1)?.text).toBe('Rain moving east.[image/png, 6 bytes]')
  })
})

describe('resultText', () => {
  it('joins text and names each block it leaves out', () => {
    const result = resultText(
      {
        content: [
          { type: 'text', text: 'Here is the map.' },
          { type: 'image', mimeType: 'image/png' },
          { type: 'resource_link', name: 'radar', uri: 'https://example.com/radar' },
          { type: 'resource', resource: { uri: 'file:///notes.txt', text: 'notes' } },
          { type: 'resource', resource: { uri: 'file:///map.pdf', mimeType: 'application/pdf' } },
        ],
      },
      'weather',
      'map',
    )
    expect(result.content).toBe(
      [
        'Here is the map.',
        '[image/png left out]',
        '[link: radar https://example.com/radar]',
        'notes',
        '[application/pdf resource file:///map.pdf left out]',
      ].join('\n'),
    )
  })

  it('hands images and embedded PDFs to the model as files', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')
    const pdf = Buffer.from('%PDF-1.4').toString('base64')
    const result = resultText(
      {
        content: [
          { type: 'text', text: 'Here is the map.' },
          { type: 'image', mimeType: 'image/png', data: png },
          {
            type: 'resource',
            resource: { uri: 'file:///maps/route.pdf', mimeType: 'application/pdf', blob: pdf },
          },
        ],
      },
      'weather',
      'map',
    )
    expect(result.content).toBe('Here is the map.')
    expect(result.files).toStrictEqual([
      { data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mediaType: 'image/png' },
      {
        data: new Uint8Array(Buffer.from('%PDF-1.4')),
        mediaType: 'application/pdf',
        name: 'route.pdf',
      },
    ])
  })

  it('leaves out bytes of a type some provider cannot take', () => {
    const data = Buffer.from('<svg/>').toString('base64')
    const result = resultText(
      {
        content: [
          { type: 'image', mimeType: 'image/svg+xml', data },
          { type: 'audio', mimeType: 'audio/wav', data },
          {
            type: 'resource',
            resource: { uri: 'file:///a.zip', mimeType: 'application/zip', blob: data },
          },
        ],
      },
      'weather',
      'map',
    )
    expect(result.files).toBeUndefined()
    expect(result.content).toBe(
      [
        '[image/svg+xml left out]',
        '[audio/wav left out]',
        '[application/zip resource file:///a.zip left out]',
      ].join('\n'),
    )
  })

  it('sends structured content as JSON when no block has text', () => {
    expect(resultText({ content: [], structuredContent: { temp: 21 } }, 'w', 't').content).toBe(
      '{"temp":21}',
    )
  })

  it('fails a call that asks for more input', () => {
    expect(resultText({ resultType: 'input_required' }, 'weather', 'book')).toMatchObject({
      isError: true,
      content: expect.stringContaining('asked for more input before book'),
    })
  })
})

describe('compareMcpTools', () => {
  it('lists the tools added, removed and changed', () => {
    const saved = {
      tools: [
        { name: 'same', inputSchema: { type: 'object' } },
        { name: 'changed', description: 'old', inputSchema: {} },
        { name: 'removed', inputSchema: {} },
      ],
    }
    const live = {
      tools: [
        { name: 'same', inputSchema: { type: 'object' } },
        { name: 'changed', description: 'new', inputSchema: {} },
        { name: 'added', inputSchema: {} },
      ],
    }
    expect(compareMcpTools(saved, live)).toStrictEqual([
      { name: 'changed', change: 'changed' },
      { name: 'removed', change: 'removed' },
      { name: 'added', change: 'added' },
    ])
    expect(compareMcpTools(saved, saved)).toStrictEqual([])
  })
})

// The official client fits the shape Whorl asks for, with no cast.
export const fits: (client: Client) => McpClient = (client) => client
