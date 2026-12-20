import { conversationId, tenantId } from '../events/index.js'
import { type ConversationScope, type StorageDriver, type StreamId } from '../log/index.js'
import { blobUri } from '../log/driver.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { textHash } from './content.js'
import type { RestatedBlob } from './events.js'
import { readStatement } from './statement.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

const STREAM: StreamId = { scope: 'conversation', ...SCOPE }

const opened: StorageDriver[] = []

function driver(): StorageDriver {
  const made = new SqliteDriver({ path: ':memory:' })
  opened.push(made)
  return made
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

const UTF8 = new TextEncoder()

/** Writes a value the way the loop writes one, and returns the statement naming it. */
async function stated(store: StorageDriver, value: unknown): Promise<RestatedBlob> {
  const json = JSON.stringify(value)
  const bytes = UTF8.encode(json)
  const uri = await store.putBlob(SCOPE, { hash: textHash(json), bytes })
  // The field's own hash, which for a prompt is over the text rather than its
  // JSON. Nothing here reads it back; it rides the statement as it always does.
  return { hash: 'sha256:whatever-this-field-hashes', uri }
}

/** One record, so the conversation has a stream to destroy. */
async function started(store: StorageDriver): Promise<number> {
  const stream = await store.open(STREAM)
  await stream.handle.append([{ seq: 1, bytes: UTF8.encode('a') }])
  return 1
}

describe('readStatement', () => {
  it('hands back an inline value without touching the driver', async () => {
    const store = driver()
    expect(await readStatement(store, SCOPE, { value: 'be brief', hash: 'sha256:x' })).toBe(
      'be brief',
    )
  })

  it('fetches the blob a statement names', async () => {
    const store = driver()
    const statement = await stated(store, 'a long prompt')
    expect(await readStatement(store, SCOPE, statement)).toBe('a long prompt')
  })

  it('round-trips a value that is not a string', async () => {
    const store = driver()
    const slots = [{ slot: 'open-files', members: [{ key: 'a.ts' }] }]
    const statement = await stated(store, slots)
    expect(await readStatement(store, SCOPE, statement)).toStrictEqual(slots)
  })

  it('answers undefined once the conversation is destroyed', async () => {
    // The erasure claim, from the reader's side. The record on the run stream
    // still names the blob; the content behind it is gone, and no rebuild can
    // bring the prompt text back.
    const store = driver()
    const tailSeq = await started(store)
    const statement = await stated(store, 'a long prompt')

    await store.destroyConversation(SCOPE, [{ stream: STREAM, tailSeq }])

    expect(await readStatement(store, SCOPE, statement)).toBeUndefined()
  })

  it('answers undefined for a blob nobody wrote', async () => {
    const store = driver()
    const missing: RestatedBlob = {
      hash: 'sha256:x',
      uri: blobUri(`sha256:${'f'.repeat(64)}`),
    }
    expect(await readStatement(store, SCOPE, missing)).toBeUndefined()
  })

  it('answers undefined for bytes that are not the JSON it wrote', async () => {
    // A blob whose content was lost or replaced reads the same as one that is
    // missing: unreadable is unreadable, and there is nothing to rebuild from.
    const store = driver()
    const bytes = UTF8.encode('not json {{{')
    const uri = await store.putBlob(SCOPE, { hash: textHash('not json {{{'), bytes })
    expect(await readStatement(store, SCOPE, { hash: 'sha256:x', uri })).toBeUndefined()
  })
})
