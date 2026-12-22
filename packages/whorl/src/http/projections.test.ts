/**
 * The host running its own projections: metrics and audit over real turns, with
 * nothing in the test ever calling `followConversation`.
 */

import { agentRunOptions, defineAgent } from '../agent/index.js'
import { createAuditProjection, MemoryAuditStore } from '../audit/index.js'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/index.js'
import { conversationId, tenantId } from '../events/index.js'
import type { ConversationScope, Projection } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { createMetricsProjection, MemoryMetricsStore } from '../metrics/index.js'
import { ModelStreamError } from '../run/model.js'
import { scriptedModel, type ScriptStep } from '../run/testing.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHttpHost, type HttpHost, type HttpHostOptions } from './host.js'
import { FollowedConversations } from './projections.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('t1'),
  conversationId: conversationId('conv_1'),
}

const agent = defineAgent({
  name: 'notes',
  model: 'scripted-1',
  systemPrompt: 'You keep notes.',
  systemPromptVersion: 'notes@1',
})

const open: HttpHost[] = []

afterEach(async () => {
  await Promise.all(open.splice(0).map((host) => host.close()))
})

function rig(over: Partial<HttpHostOptions>, script: readonly ScriptStep[] = [{ text: 'noted' }]) {
  const driver = new MemoryDriver()
  const options: HttpHostOptions = {
    ...agentRunOptions(agent, scriptedModel(script)),
    driver,
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
    identity: () => ({ tenantId: 't1', principal: 'usr_ada' }),
    pollIntervalMs: 5,
  }
  const host = createHttpHost(Object.assign(options, over))
  open.push(host)
  return { host, driver }
}

/** Metrics over an in-memory store, counting the calls the host makes. */
function meter(over: { readonly failing?: boolean } = {}) {
  const rows = new MemoryMetricsStore()
  const errors: unknown[] = []
  const calls = { follow: 0, unfollow: 0, stop: 0 }
  const projections: HttpHostOptions['projections'] = (log) => {
    const store = over.failing === true ? { append: () => Promise.reject(new Error('full')) } : rows
    const metrics = createMetricsProjection({
      ...log,
      store,
      discoveryIntervalMs: 5,
      onError: (error) => errors.push(error),
    })
    const counted: Projection = {
      ...metrics,
      followConversation: (scope) => {
        calls.follow += 1
        return metrics.followConversation(scope)
      },
      unfollowConversation: (scope) => {
        calls.unfollow += 1
        return metrics.unfollowConversation(scope)
      },
      stop: () => {
        calls.stop += 1
        return metrics.stop()
      },
    }
    return [counted]
  }
  return { rows, errors, projections, calls }
}

async function say(host: HttpHost, text: string, head: string | null): Promise<string> {
  const sent = await host.fetch(
    new Request('http://host/conversations/conv_1/messages', {
      method: 'POST',
      headers: {
        [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL_VERSION),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text, expectedHeadNodeId: head }),
    }),
  )
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the host's own answer
  const body = (await sent.json()) as { runId?: string; actualHead?: string }
  if (sent.status === 409 && body.actualHead !== undefined) return say(host, text, body.actualHead)
  expect(sent.status).toBe(202)
  return body.runId ?? ''
}

const runRows = (rows: MemoryMetricsStore): readonly string[] =>
  rows
    .records()
    .filter((row) => row.kind === 'run')
    .flatMap((row) => row.runId ?? [])

describe('the projections an HTTP host runs', () => {
  it('writes metrics and audit rows for a turn with nobody following it by hand', async () => {
    const { rows, projections } = meter()
    const trail = new MemoryAuditStore()
    const { host } = rig({
      projections: (log) => [
        ...(projections?.(log) ?? []),
        createAuditProjection({
          ...log,
          store: trail,
          discoveryIntervalMs: 5,
          filter: { version: 1, includes: () => true },
        }),
      ],
    })
    const run = await say(host, 'buy oat milk', null)
    await vi.waitFor(() => expect(runRows(rows)).toStrictEqual([run]))
    await vi.waitFor(() =>
      expect(trail.records().map((record) => record.type)).toContain('run.completed'),
    )
  })

  it('lets go of an idle conversation, and picks up where it stopped at the next message', async () => {
    const { rows, projections, calls } = meter()
    const { host } = rig({ projections, idleWriterSweepMs: 10 })
    const first = await say(host, 'one', null)
    await vi.waitFor(() => expect(runRows(rows)).toStrictEqual([first]))
    await vi.waitFor(() => expect(calls.unfollow).toBe(1))

    const second = await say(host, 'two', null)
    await vi.waitFor(() => expect(runRows(rows)).toStrictEqual([first, second]))
  })

  it('follows for the life of the process when no sweep interval is set', async () => {
    const { rows, projections, calls } = meter()
    const { host } = rig({ projections })
    const run = await say(host, 'one', null)
    await vi.waitFor(() => expect(runRows(rows)).toStrictEqual([run]))
    await say(host, 'two', null)
    expect(calls).toStrictEqual({ follow: 1, unfollow: 0, stop: 0 })
  })

  it('reads the end of a run that was still going when the host closed', async () => {
    const { rows, projections, calls } = meter()
    const { host } = rig({
      projections,
      adapter: {
        providerId: 'scripted',
        send: (_request, { signal }) =>
          new Promise((_resolve, reject) => {
            const stop = (): void =>
              reject(
                new ModelStreamError(
                  'cancelled',
                  'aborted',
                  { parts: [], deltaCount: 0 },
                  { retriable: false },
                ),
              )
            if (signal?.aborted === true) stop()
            else signal?.addEventListener('abort', stop, { once: true })
          }),
      },
    })
    const run = await say(host, 'one', null)
    await host.close()
    expect(runRows(rows)).toStrictEqual([run])
    expect(calls.stop).toBe(1)
  })

  it('answers requests and closes when a projection fails', async () => {
    const { errors, projections } = meter({ failing: true })
    const { host } = rig({ projections, idleWriterSweepMs: 10 })
    await say(host, 'one', null)
    await vi.waitFor(() => expect(errors).not.toHaveLength(0))
    await say(host, 'two', null)
    await host.close()
  })
})

/** A projection that records the order its calls start and end in. */
function recorder(calls: string[]): Projection {
  const step = async (name: string): Promise<void> => {
    calls.push(`${name} starts`)
    await new Promise((resolve) => setTimeout(resolve, 5))
    calls.push(`${name} ends`)
  }
  return {
    reader: 'recorder',
    follow: () => Promise.resolve(),
    followConversation: () => step('follow'),
    unfollowConversation: () => step('unfollow'),
    waitFor: () => Promise.resolve(),
    position: () => 0,
    stop: () => Promise.resolve(),
  }
}

describe('FollowedConversations', () => {
  it('finishes letting go before it follows again', async () => {
    // Letting go closes every stream of the conversation. A follow running
    // beside it would have its new streams closed, and never open them again.
    const calls: string[] = []
    const followed = new FollowedConversations(new MemoryDriver(), [recorder(calls)])
    followed.follow(SCOPE)
    followed.releaseIdle(() => false)
    followed.follow(SCOPE)
    await followed.close([SCOPE])
    expect(calls).toStrictEqual([
      'follow starts',
      'follow ends',
      'follow starts',
      'follow ends',
      'unfollow starts',
      'unfollow ends',
      'follow starts',
      'follow ends',
    ])
  })

  it('keeps a conversation whose writer is still open', async () => {
    const calls: string[] = []
    const followed = new FollowedConversations(new MemoryDriver(), [recorder(calls)])
    followed.follow(SCOPE)
    followed.releaseIdle(() => true)
    await followed.close([SCOPE])
    expect(calls).toStrictEqual(['follow starts', 'follow ends'])
  })
})
