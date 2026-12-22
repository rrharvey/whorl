import type { AddressInfo } from 'node:net'
import { PassThrough } from 'node:stream'
import { staticPriceSheet } from '@rharvey/whorl/metrics'
import type { ModelAdapter } from '@rharvey/whorl/run'
import { ModelStreamError } from '@rharvey/whorl/run/advanced'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { toolRegistry } from '@rharvey/whorl/tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APPROVE,
  CLOCK,
  clockTools,
  jsonRenderer,
  PRINCIPAL,
  SAMPLING,
  scriptedModel,
  SCOPE,
  SECRET_HASH_KEY,
  TENANT,
} from './fixtures.test-support.js'
import type { HostOptions } from './host.js'
import type { RunLogLine } from './run-log.js'
import { createDevtoolsServer, type DevtoolsServer } from './server.js'
import { terminalLog } from './terminal.js'

const ASSEMBLY = { budgetLimit: 100_000, systemPrompt: { text: 'Be brief.', version: 'v1' } }
const ASK_CLOCK = {
  text: '',
  toolCalls: [{ id: 'call_1', name: 'clock', args: { zone: 'secret-zone' } }],
}

describe('what the dev server says about a run', () => {
  let driver: SqliteDriver
  let server: DevtoolsServer | undefined
  let lines: RunLogLine[]

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
    lines = []
  })

  afterEach(async () => {
    await server?.close()
    server = undefined
    await driver.close()
  })

  function hostWith(adapter: ModelAdapter, more: Partial<HostOptions> = {}): HostOptions {
    return {
      renderer: jsonRenderer,
      adapter,
      model: 'fake-model',
      sampling: SAMPLING,
      assembly: ASSEMBLY,
      secretHashKey: SECRET_HASH_KEY,
      agent: 'notes',
      ...more,
    }
  }

  async function serve(
    host: HostOptions,
    log: (line: RunLogLine) => void = (line) => lines.push(line),
  ): Promise<(path: string, body: unknown) => Promise<Response>> {
    server = createDevtoolsServer({
      driver,
      host,
      log,
      prices: staticPriceSheet({
        version: 'test@1',
        prices: { 'fake/fake-model': { inputPerMillion: 1000, outputPerMillion: 2000 } },
      }),
    })
    const listening = await server.listen(0)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server has an address
    const { port } = listening.address() as AddressInfo
    return (path, body) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
  }

  const WAITING = { assembly: { ...ASSEMBLY, tools: [APPROVE] } }
  const waitingHost = (): HostOptions =>
    hostWith(
      scriptedModel([{ text: '', toolCalls: [{ id: 'call_1', name: 'approve', args: {} }] }]),
      WAITING,
    )

  const MESSAGES = `/conversations/${SCOPE.conversationId}/messages?tenant=${TENANT}`
  const HELLO = { principal: PRINCIPAL, text: 'my private words', expectedHeadNodeId: null }

  /** The lines, without the figures that differ from run to run. */
  function said(): readonly string[] {
    return lines.map(({ level, text }) =>
      `${level} ${text}`.replace(/\d+(\.\d+)?m?s\b/g, 'TIME').replace(/run_\w+/g, 'RUN'),
    )
  }

  async function until(text: string): Promise<void> {
    await vi.waitFor(() => {
      expect(said().join('\n')).toContain(text)
    })
  }

  it('says when a turn starts and ends, and what each call took and used', async () => {
    const post = await serve(
      hostWith(scriptedModel([ASK_CLOCK, { text: 'It is noon.' }]), {
        tools: clockTools().registry,
      }),
    )
    await post(MESSAGES, HELLO)
    await until('turn completed')

    expect(said()).toEqual([
      'info conv_1  turn started (notes)',
      'info conv_1    model fake-model  TIME  [10 in, 5 out, 0.0200 USD]',
      'info conv_1    tool clock  TIME',
      'info conv_1    model fake-model  TIME  [10 in, 5 out, 0.0200 USD]',
      'info conv_1  turn completed in TIME [2 model calls, 1 tool call, 20 in, 10 out, 0.0400 USD]',
    ])
    // Neither the message, the reply nor the tool's arguments.
    expect(said().join('\n')).not.toMatch(/private words|noon|secret-zone/)
  })

  it('says why a turn failed, on one line, with the run to look up', async () => {
    const post = await serve(
      hostWith({
        providerId: 'fake',
        send: () =>
          Promise.reject(
            new ModelStreamError('unauthorized', 'bad key\n\u001b[2Jcheck your settings', {
              parts: [],
              deltaCount: 0,
            }),
          ),
      }),
    )
    await post(MESSAGES, HELLO)
    await until('turn failed')

    const last = lines.at(-1)
    expect(last?.level).toBe('error')
    expect(last?.text).toMatch(
      /^conv_1 {2}turn failed in .*bad key \[2Jcheck your settings \(run run_\w+\)$/,
    )
    expect(said().some((line) => line.startsWith('error conv_1    model fake-model'))).toBe(true)
  })

  it('shows what a tool said when it returned an error', async () => {
    const tools = toolRegistry([
      {
        declaration: CLOCK,
        run: () => Promise.resolve({ content: 'no such zone', isError: true }),
      },
    ])
    const post = await serve(hostWith(scriptedModel([ASK_CLOCK]), { tools }))
    await post(MESSAGES, HELLO)
    await until('turn completed')
    expect(said()).toContain('error conv_1    tool clock  TIME  returned an error: no such zone')
  })

  it('says what a paused turn waits for', async () => {
    const post = await serve(waitingHost())
    await post(MESSAGES, HELLO)
    await until('turn paused')
    expect(said().at(-1)).toBe('info conv_1  turn paused, waiting for a result from approve')
  })

  it('says only what is new about a run an earlier process left waiting', async () => {
    const before = await serve(waitingHost())
    const sent = await before(MESSAGES, HELLO)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const { runId } = (await sent.json()) as { runId: string }
    await until('turn paused')
    await server?.close()
    // The log compares whole milliseconds, so the next server starts in a later one.
    await new Promise((resolve) => setTimeout(resolve, 5))
    lines = []

    const post = await serve(hostWith(scriptedModel([{ text: 'Done.' }]), WAITING))
    await post(`/runs/${runId}/resume?conversation=${SCOPE.conversationId}&tenant=${TENANT}`, {
      principal: PRINCIPAL,
      toolCallId: 'call_1',
      result: { content: 'approved' },
    })
    await until('turn completed')
    expect(said().join('\n')).not.toMatch(/turn started|turn paused/)
    // The total still counts the call made before the restart.
    expect(said().at(-1)).toContain('2 model calls')
  })

  it('finishes the turn when the log throws', async () => {
    const seen: string[] = []
    const post = await serve(hostWith(scriptedModel([{ text: 'hi' }])), ({ text }) => {
      seen.push(text)
      throw new Error('the terminal went away')
    })
    await post(MESSAGES, HELLO)
    await vi.waitFor(() => {
      expect(seen.at(-1)).toContain('turn completed')
    })
  })
})

describe('the terminal', () => {
  const LINES: readonly RunLogLine[] = [
    { at: new Date(2026, 0, 2, 9, 5, 7).getTime(), level: 'info', text: 'turn started' },
    { at: new Date(2026, 0, 2, 9, 5, 8).getTime(), level: 'error', text: 'turn failed' },
  ]

  function printed(quiet: boolean): string {
    const out = new PassThrough()
    const log = terminalLog({ quiet, out })
    for (const line of LINES) log(line)
    return String(out.read())
  }

  it('puts the clock time first, with no color when it is not a terminal', () => {
    expect(printed(false)).toBe('09:05:07  turn started\n09:05:08  turn failed\n')
  })

  it('keeps only what went wrong when it is quiet', () => {
    expect(printed(true)).toBe('09:05:08  turn failed\n')
  })
})
