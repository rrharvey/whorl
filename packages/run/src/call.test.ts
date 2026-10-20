/**
 * One model call made outside any turn: what it writes, and what it checks in
 * place of the conversation writer a turn would have held.
 */

import {
  destroyMarkedConversation,
  openConversation,
  type CommandContext,
} from '@rrharvey/whorl-conversation'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  type DurableEvent,
} from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { ToolError } from '@rrharvey/whorl-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { recordModelCall } from './call.js'
import { inlineText } from './content.js'
import { endsRun } from './events.js'
import { readStream } from './read.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('household_1'),
  conversationId: conversationId('background_household_1'),
}

const CONTEXT: CommandContext = {
  traceId: traceId('trace_call'),
  initiator: 'system',
  principal: principalId('usr_8f3k2'),
}

const USAGE = {
  normalized: { inputTokens: 300, outputTokens: 20 },
  provider: { prompt_tokens: 300, completion_tokens: 20 },
}

const BODY = JSON.stringify({ system: 'Extract the recipe.', prompt: 'Soup: water, salt.' })

const opened: StorageDriver[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((open) => open.close()))
})

function store(): StorageDriver {
  const driver = new SqliteDriver({ path: ':memory:' })
  opened.push(driver)
  return driver
}

/** Every run stream under the scope, whole, in the order they were opened. */
async function runs(driver: StorageDriver): Promise<(readonly DurableEvent[])[]> {
  const found = (await driver.listStreams(SCOPE)).filter((stream) => stream.scope === 'run')
  return await Promise.all(found.map((stream) => readStream(driver, stream)))
}

/**
 * A projection lets go of a run's stream when it folds the event that ends the
 * run, so nothing may be written after it, and nothing before it may look like
 * the end.
 */
const endsOnlyAtTheEnd = (events: readonly DurableEvent[]): boolean =>
  events.length > 0 &&
  endsRun(events.at(-1) ?? { type: '' }) &&
  events.slice(0, -1).every((one) => !endsRun(one))

const types = (events: readonly DurableEvent[]): string[] => events.map((event) => event.type)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

async function markDeleted(driver: StorageDriver): Promise<void> {
  const conversation = await openConversation(driver, SCOPE, {
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
  })
  await conversation.markDeleted({ ...CONTEXT, reason: 'user-request' })
  await conversation.close()
}

describe('recordModelCall', () => {
  it('writes the call as a parentless run of kind call, and opens no conversation stream', async () => {
    const driver = store()
    const value = await recordModelCall(
      { driver, scope: SCOPE, context: CONTEXT },
      { providerId: 'anthropic', model: 'claude-opus-5-5', body: BODY },
      () => Promise.resolve({ value: 'a soup', usage: USAGE, stopReason: 'end' }),
    )
    expect(value).toBe('a soup')

    const [events, ...others] = await runs(driver)
    expect(others).toHaveLength(0)
    expect(types(events ?? [])).toStrictEqual([
      'run.started',
      'step.started',
      'model.request.started',
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])
    expect(endsOnlyAtTheEnd(events ?? [])).toBe(true)
    expect(events?.[0]?.payload).toStrictEqual({ runKind: 'call' })
    expect(events?.every((event) => event.parentRunId === undefined)).toBe(true)
    expect(events?.[2]?.payload).toStrictEqual({
      providerId: 'anthropic',
      model: 'claude-opus-5-5',
      renderedBytes: new TextEncoder().encode(BODY).length,
      request: inlineText(BODY, ['internal'], 'application/json'),
    })

    const streams = await driver.listStreams(SCOPE)
    expect(streams.filter((stream) => stream.scope === 'conversation')).toHaveLength(0)
  })

  it('has the request on disk before the call goes out', async () => {
    const driver = store()
    let onDisk: readonly DurableEvent[] = []
    await recordModelCall(
      { driver, scope: SCOPE, context: CONTEXT },
      { providerId: 'anthropic', model: 'claude-opus-5-5', body: BODY },
      async () => {
        onDisk = (await runs(driver)).flat()
        return { value: 'ok', usage: USAGE }
      },
    )
    expect(types(onDisk)).toContain('model.request.started')
    expect(types(onDisk)).not.toContain('model.response.completed')
  })

  it('tells the caller the run id before the call goes out, and survives a listener that throws', async () => {
    const driver = store()
    const told: string[] = []
    let toldBeforeSend: string[] = []
    const value = await recordModelCall(
      {
        driver,
        scope: SCOPE,
        context: CONTEXT,
        onRunOpened: (id) => {
          told.push(id)
          throw new Error('a listener that breaks')
        },
      },
      { providerId: 'anthropic', model: 'claude-opus-5-5', body: BODY },
      () => {
        toldBeforeSend = [...told]
        return Promise.resolve({ value: 'ok', usage: USAGE })
      },
    )
    expect(value).toBe('ok')

    const [events] = await runs(driver)
    expect(told).toStrictEqual([events?.[0]?.runId])
    expect(toldBeforeSend).toStrictEqual(told)
  })

  it('records a failed call as failed and gives the caller its error back', async () => {
    const driver = store()
    const failure = new ToolError('rate-limited', 'slow down', { retriable: true })
    await expect(
      recordModelCall(
        { driver, scope: SCOPE, context: CONTEXT },
        { providerId: 'anthropic', model: 'claude-opus-5-5', body: BODY },
        () => Promise.reject(failure),
      ),
    ).rejects.toBe(failure)

    const [events] = await runs(driver)
    expect(types(events ?? [])).toStrictEqual([
      'run.started',
      'step.started',
      'model.request.started',
      'model.response.failed',
      'step.failed',
      'run.failed',
    ])
    expect(events?.at(-1)?.payload).toMatchObject({ code: 'rate-limited', retriable: true })
    expect(endsOnlyAtTheEnd(events ?? [])).toBe(true)
  })

  it('lets two calls in one conversation run at once, each in a run of its own', async () => {
    const driver = store()
    const call = (label: string) =>
      recordModelCall(
        { driver, scope: SCOPE, context: CONTEXT },
        { providerId: 'anthropic', model: 'claude-opus-5-5', body: JSON.stringify({ label }) },
        async () => {
          // Both are in flight before either answers.
          await new Promise((resolve) => setTimeout(resolve, 10))
          return { value: label, usage: USAGE }
        },
      )
    expect(await Promise.all([call('a'), call('b'), call('c')])).toStrictEqual(['a', 'b', 'c'])

    const all = await runs(driver)
    expect(all).toHaveLength(3)
    expect(all.every((events) => events.at(-1)?.type === 'run.completed')).toBe(true)
  })

  it('refuses a call in a conversation marked deleted, and never sends it', async () => {
    const driver = store()
    await markDeleted(driver)
    let sent = false
    await expect(
      recordModelCall(
        { driver, scope: SCOPE, context: CONTEXT },
        { providerId: 'anthropic', model: 'claude-opus-5-5', body: BODY },
        () => {
          sent = true
          return Promise.resolve({ value: 'x', usage: USAGE })
        },
      ),
    ).rejects.toMatchObject({ code: 'conversation-deleted' })
    expect(sent).toBe(false)
    expect(await runs(driver)).toHaveLength(0)
  })

  it('refuses a call in a conversation that was destroyed, and never sends it', async () => {
    const driver = store()
    await recordModelCall(
      { driver, scope: SCOPE, context: CONTEXT },
      { providerId: 'anthropic', model: 'claude-opus-5-5', body: BODY },
      () => Promise.resolve({ value: 'x', usage: USAGE }),
    )
    await markDeleted(driver)
    const outcome = await destroyMarkedConversation({ driver, register: [], scope: SCOPE })
    expect(outcome.destroyed).toBe(true)

    let sent = false
    await expect(
      recordModelCall(
        { driver, scope: SCOPE, context: CONTEXT },
        { providerId: 'anthropic', model: 'claude-opus-5-5', body: BODY },
        () => {
          sent = true
          return Promise.resolve({ value: 'x', usage: USAGE })
        },
      ),
    ).rejects.toMatchObject({ code: 'conversation-deleted' })
    expect(sent).toBe(false)
  })
})

describe('a request body over the cutoff', () => {
  const BIG = JSON.stringify({ image: 'A'.repeat(5000) })

  it('is kept in the conversation, with a reference on the event', async () => {
    const driver = store()
    await recordModelCall(
      { driver, scope: SCOPE, context: CONTEXT, blobBodiesOver: 1000 },
      { providerId: 'anthropic', model: 'claude-opus-5-5', body: BIG },
      () => Promise.resolve({ value: 'ok', usage: USAGE }),
    )

    const [events] = await runs(driver)
    const payload = events?.[2]?.payload
    const fields = isRecord(payload) ? payload : {}
    const request = isRecord(fields['request']) ? fields['request'] : {}
    expect(fields['renderedBytes']).toBe(new TextEncoder().encode(BIG).length)
    expect(request).toMatchObject({
      kind: 'ref',
      mediaType: 'application/json',
      bytes: fields['renderedBytes'],
      hash: inlineText(BIG).hash,
      tags: ['internal'],
    })
    expect(request).not.toHaveProperty('data')

    const uri = request['uri']
    if (typeof uri !== 'string') throw new Error('no uri')
    const blob = await driver.readBlob(SCOPE, uri)
    expect(new TextDecoder().decode(blob)).toBe(BIG)
  })

  it('stays inline when it is under the cutoff', async () => {
    const driver = store()
    await recordModelCall(
      { driver, scope: SCOPE, context: CONTEXT, blobBodiesOver: 100_000 },
      { providerId: 'anthropic', model: 'claude-opus-5-5', body: BIG },
      () => Promise.resolve({ value: 'ok', usage: USAGE }),
    )
    const [events] = await runs(driver)
    expect(events?.[2]?.payload).toMatchObject({ request: { kind: 'inline', data: BIG } })
  })
})
