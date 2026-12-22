/**
 * Which tool calls' arguments a browser receives, over the real stream route.
 *
 * Each test runs a turn whose model calls some tools, reads the stream the way
 * a browser would, and looks at both places a call's arguments travel: its
 * `tool.call.requested` event and the assistant message that asked for it.
 */

import { agentRunOptions, clientTool, defineAgent, tool, type AgentTool } from '../agent/index.js'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/index.js'
import type { StorageDriver } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { scriptedModel, type ScriptedCall } from '../run/testing.js'
import { afterEach, describe, expect, it } from 'vitest'
import { createHttpHost, type HttpHost, type HttpHostAgent } from './host.js'

const inputSchema = { type: 'object', properties: { title: { type: 'string' } } }
const base = { description: 'A tool.', inputSchema }
const run = (): string => 'the result nobody may see'

const hosts: HttpHost[] = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()))
})

function asks(name: string): ScriptedCall {
  return { name, arguments: { title: `asked of ${name}` } }
}

function agentWith(tools: readonly AgentTool[], calls: readonly ScriptedCall[]): HttpHostAgent {
  const definition = defineAgent({ model: 'scripted-1', systemPrompt: 'You keep notes.', tools })
  return agentRunOptions(definition, scriptedModel([{ calls }, { text: 'done' }]))
}

function hostOf(
  agents: Record<string, HttpHostAgent>,
  driver: StorageDriver = new MemoryDriver(),
): HttpHost {
  const [defaultAgent] = Object.keys(agents)
  if (defaultAgent === undefined) throw new Error('no agents')
  const host = createHttpHost({
    driver,
    agents,
    defaultAgent,
    identity: () => ({ tenantId: 't1', principal: 'usr_ada' }),
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
    pollIntervalMs: 15,
  })
  hosts.push(host)
  return host
}

function call(host: HttpHost, path: string, body?: unknown, signal?: AbortSignal) {
  return host.fetch(
    new Request(`http://host${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL_VERSION),
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    }),
  )
}

async function send(host: HttpHost, agent?: string): Promise<string> {
  const res = await call(host, '/conversations/c1/messages', {
    text: 'go',
    expectedHeadNodeId: null,
    ...(agent === undefined ? {} : { agent }),
  })
  expect(res.status).toBe(202)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the host's own answer
  return ((await res.json()) as { runId: string }).runId
}

/** Reads a stream until `done` says the text so far holds everything a test needs. */
async function readUntil(res: Response, done: (text: string) => boolean): Promise<string> {
  const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader()
  if (reader === undefined) throw new Error('no body')
  let text = ''
  while (!done(text)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one stream, read in order
    const { value, done: ended } = await reader.read()
    if (ended) break
    text += value
  }
  await reader.cancel()
  return text
}

const settled = (text: string): boolean =>
  text.includes('"type":"run.paused"') || text.includes('"type":"run.completed"')

/** Everything the browser is sent about the run, once it has paused or ended. */
async function watch(host: HttpHost, runId: string): Promise<string> {
  const res = await call(host, `/conversations/c1/stream?runId=${runId}`)
  return await readUntil(
    res,
    (text) => settled(text) && text.includes('"toolCalls"') && text.includes('caught-up'),
  )
}

/** How many of a call's two trips to the browser carried its arguments. */
function timesShown(stream: string, name: string): number {
  return stream.split(`asked of ${name}`).length - 1
}

describe('the arguments a browser sees', () => {
  it('shows them for a tool the browser runs', async () => {
    const pick = clientTool({ ...base, name: 'pick' })
    const host = hostOf({ notes: agentWith([pick], [asks('pick')]) })
    expect(timesShown(await watch(host, await send(host)), 'pick')).toBe(2)
  })

  it('shows them for a tool that needs approval, whether always or by a rule', async () => {
    const always = tool({ ...base, name: 'always', needsApproval: true, run })
    const byRule = tool({ ...base, name: 'by_rule', needsApproval: () => false, run })
    const host = hostOf({
      notes: agentWith([always, byRule], [asks('by_rule'), asks('always')]),
    })
    const stream = await watch(host, await send(host))
    expect(timesShown(stream, 'always')).toBe(2)
    expect(timesShown(stream, 'by_rule')).toBe(2)
  })

  it('hides them for every other tool, and hides every result', async () => {
    const plain = tool({ ...base, name: 'plain', run })
    const never = tool({ ...base, name: 'never', needsApproval: false, run })
    const open = tool({ ...base, name: 'open', showArguments: true, run })
    const host = hostOf({
      notes: agentWith([plain, never, open], [asks('plain'), asks('never'), asks('open')]),
    })
    const stream = await watch(host, await send(host))
    expect(stream).toContain('"name":"plain"')
    expect(timesShown(stream, 'plain')).toBe(0)
    expect(timesShown(stream, 'never')).toBe(0)
    // Opening one tool opens that tool's arguments and nothing else.
    expect(timesShown(stream, 'open')).toBe(2)
    expect(stream).toContain('"type":"tool.call.completed"')
    expect(stream).not.toContain('nobody may see')
  })

  it('lets a tool hide what it would show by default', async () => {
    const approve = tool({
      ...base,
      name: 'approve',
      needsApproval: true,
      showArguments: false,
      run,
    })
    const pick = clientTool({ ...base, name: 'pick', showArguments: false })
    const approving = hostOf({ notes: agentWith([approve], [asks('approve')]) })
    expect(timesShown(await watch(approving, await send(approving)), 'approve')).toBe(0)
    const picking = hostOf({ notes: agentWith([pick], [asks('pick')]) })
    expect(timesShown(await watch(picking, await send(picking)), 'pick')).toBe(0)
  })

  it("goes by the conversation's own agent when two agents share a tool name", async () => {
    const shown = agentWith(
      [tool({ ...base, name: 'save', showArguments: true, run })],
      [asks('save')],
    )
    const hidden = agentWith([tool({ ...base, name: 'save', run })], [asks('save')])
    const first = hostOf({ shown, hidden })
    expect(timesShown(await watch(first, await send(first, 'hidden')), 'save')).toBe(0)
    const second = hostOf({ hidden, shown })
    expect(timesShown(await watch(second, await send(second, 'shown')), 'save')).toBe(2)
  })

  it('learns the agent on a stream opened before the conversation started', async () => {
    const pick = clientTool({ ...base, name: 'pick' })
    const host = hostOf({
      other: agentWith([], []),
      notes: agentWith([pick], [asks('pick')]),
    })
    const early = await call(host, '/conversations/c1/stream')
    await send(host, 'notes')
    const stream = await readUntil(early, (text) => text.includes('"toolCalls"'))
    expect(timesShown(stream, 'pick')).toBe(1)
  })

  it('follows the tool as it is today, for a conversation already on the log', async () => {
    const driver = new MemoryDriver()
    const calls = [asks('save')]
    const before = hostOf(
      { notes: agentWith([tool({ ...base, name: 'save', run })], calls) },
      driver,
    )
    const runId = await send(before)
    expect(timesShown(await watch(before, runId), 'save')).toBe(0)

    const open = tool({ ...base, name: 'save', showArguments: true, run })
    const after = hostOf({ notes: agentWith([open], calls) }, driver)
    expect(timesShown(await watch(after, runId), 'save')).toBe(2)

    // A tool the agent no longer has is a tool nobody can vouch for.
    const gone = hostOf({ notes: agentWith([], calls) }, driver)
    expect(timesShown(await watch(gone, runId), 'save')).toBe(0)
  })

  it('ends a stream whose client left while the agent was being read', async () => {
    const driver = new MemoryDriver()
    const host = hostOf({ notes: agentWith([], []) }, driver)
    const leaving = new AbortController()
    const read = driver.read.bind(driver)
    driver.read = async (...args) => {
      const records = await read(...args)
      leaving.abort()
      return records
    }
    const res = await call(host, '/conversations/c1/stream', undefined, leaving.signal)
    // The body closes by itself. A stream that missed the abort would stay open.
    expect(await res.text()).not.toContain('message.appended')
  })
})
