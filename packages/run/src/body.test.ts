/**
 * A JSON body as an event's content part: inline under the host's cutoff, a
 * blob reference over it, and what happens when the blob cannot be written.
 */

import { conversationId, tenantId } from '@rrharvey/whorl-events'
import {
  StreamDestroyedError,
  type ConversationScope,
  type StorageDriver,
} from '@rrharvey/whorl-log'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { ToolError } from '@rrharvey/whorl-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { bodyPart } from './body.js'
import { inlineText } from './content.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('tenant_1'),
  conversationId: conversationId('conv_1'),
}

const SMALL = JSON.stringify({ city: 'Lisbon' })
const BIG = JSON.stringify({ image: 'A'.repeat(5000) })

const opened: StorageDriver[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((open) => open.close()))
})

function store(): StorageDriver {
  const driver = new SqliteDriver({ path: ':memory:' })
  opened.push(driver)
  return driver
}

describe('bodyPart', () => {
  it('keeps a body inline and tagged internal when no cutoff is set', async () => {
    const driver = store()
    const part = await bodyPart({ driver, scope: SCOPE }, BIG, { onBlobFailure: 'throw' })
    expect(part).toStrictEqual(inlineText(BIG, ['internal'], 'application/json'))
  })

  it('keeps a body under the cutoff inline', async () => {
    const driver = store()
    const part = await bodyPart({ driver, scope: SCOPE, blobBodiesOver: 100_000 }, BIG, {
      onBlobFailure: 'throw',
    })
    expect(part).toMatchObject({ kind: 'inline', data: BIG })
  })

  it('moves a body over the cutoff to the blob store, and names it by reference', async () => {
    const driver = store()
    const part = await bodyPart({ driver, scope: SCOPE, blobBodiesOver: 1000 }, BIG, {
      onBlobFailure: 'throw',
    })
    expect(part).toMatchObject({
      kind: 'ref',
      mediaType: 'application/json',
      bytes: new TextEncoder().encode(BIG).length,
      hash: inlineText(BIG).hash,
      tags: ['internal'],
    })
    expect(part).not.toHaveProperty('data')
    if (part.kind !== 'ref') throw new Error('expected a reference')
    const blob = await driver.readBlob(SCOPE, part.uri)
    expect(new TextDecoder().decode(blob)).toBe(BIG)
  })

  it('puts the body inline when its blob cannot be written and the caller asked for that', async () => {
    const driver = store()
    driver.putBlob = () => Promise.reject(new Error('the disk is full'))
    const part = await bodyPart({ driver, scope: SCOPE, blobBodiesOver: 1000 }, BIG, {
      onBlobFailure: 'inline',
    })
    expect(part).toStrictEqual(inlineText(BIG, ['internal'], 'application/json'))
  })

  it('refuses as conversation-deleted when the blob store says the conversation was destroyed', async () => {
    const driver = store()
    driver.putBlob = () => Promise.reject(new StreamDestroyedError('conv_1'))
    const kept = bodyPart({ driver, scope: SCOPE, blobBodiesOver: 1000 }, BIG, {
      onBlobFailure: 'throw',
    })
    await expect(kept).rejects.toBeInstanceOf(ToolError)
    await expect(kept).rejects.toMatchObject({ code: 'conversation-deleted' })
  })

  it('hands any other blob failure back unchanged', async () => {
    const driver = store()
    const failure = new Error('the disk is full')
    driver.putBlob = () => Promise.reject(failure)
    await expect(
      bodyPart({ driver, scope: SCOPE, blobBodiesOver: 1000 }, BIG, { onBlobFailure: 'throw' }),
    ).rejects.toBe(failure)
  })

  it('never touches the blob store for a body under the cutoff', async () => {
    const driver = store()
    driver.putBlob = () => Promise.reject(new Error('should not be called'))
    const part = await bodyPart({ driver, scope: SCOPE, blobBodiesOver: 1000 }, SMALL, {
      onBlobFailure: 'throw',
    })
    expect(part).toMatchObject({ kind: 'inline', data: SMALL })
  })
})
