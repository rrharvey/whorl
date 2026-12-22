import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  type ContentPart,
  type NodeId,
} from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import type { StorageDriver } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { describe, expect, it } from 'vitest'
import type { CommandContext } from './commands.js'
import { conversationStart, listConversationSummaries } from './summaries.js'
import { openConversation, type ConversationWriter } from './writer.js'

const TENANT = tenantId('acme')
const ADA = principalId('usr_ada')
const CONTEXT: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: ADA,
}

let clock = 1_000

function open(driver: StorageDriver, id: string): Promise<ConversationWriter> {
  return openConversation(
    driver,
    { tenantId: TENANT, conversationId: conversationId(id) },
    {
      now: () => (clock += 1),
      secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
      principal: ADA,
    },
  )
}

const text = (data: string, tags: readonly ContentTag[] = ['user-content']): ContentPart => ({
  kind: 'inline',
  mediaType: 'text/plain',
  bytes: data.length,
  hash: 'sha256:d1g3st',
  tags,
  data,
})

async function say(writer: ConversationWriter, parts: readonly ContentPart[], head?: NodeId) {
  const said = await writer.appendMessage({
    ...CONTEXT,
    expectedHeadNodeId: head,
    role: 'user',
    parts: [...parts],
  })
  if (!said.ok) throw new Error('setup failed')
  return said.head
}

async function start(driver: StorageDriver, id: string, ...parts: ContentPart[]): Promise<void> {
  const writer = await open(driver, id)
  await say(writer, parts)
  await writer.close()
}

async function previewOf(...parts: ContentPart[]): Promise<string | undefined> {
  const driver = new MemoryDriver()
  await start(driver, 'conv_1', ...parts)
  const page = await listConversationSummaries(driver, { tenantId: TENANT })
  expect(page.conversations).toHaveLength(1)
  return page.conversations[0]?.preview
}

describe('listConversationSummaries', () => {
  it('says when each conversation started and last changed, and who started it', async () => {
    const driver = new MemoryDriver()
    clock = 1_000
    const writer = await open(driver, 'conv_1')
    const head = await say(writer, [text('hello')])
    await say(writer, [text('again')], head)

    const { conversations } = await listConversationSummaries(driver, { tenantId: TENANT })
    expect(conversations).toStrictEqual([
      {
        conversationId: 'conv_1',
        preview: 'hello',
        startedAt: 1_001,
        lastActivity: 1_002,
        archived: false,
        startedBy: 'usr_ada',
      },
    ])
  })

  it('previews the first message, however far the conversation has gone', async () => {
    const driver = new MemoryDriver()
    const writer = await open(driver, 'conv_1')
    const root = await say(writer, [text('the original question')])
    await say(writer, [text('a follow-up')], root)
    const { conversations } = await listConversationSummaries(driver, { tenantId: TENANT })
    expect(conversations[0]?.preview).toBe('the original question')
  })

  it('shows only what the person wrote', async () => {
    expect(await previewOf(text('host note', ['internal']), text('my question'))).toBe(
      'my question',
    )
    expect(await previewOf(text('host note', ['internal']))).toBeUndefined()
  })

  it('cuts a long message without splitting a character', async () => {
    const preview = await previewOf(text('🌱'.repeat(300)))
    expect(preview).toBe(`${'🌱'.repeat(119)}…`)
    expect(await previewOf(text('x'.repeat(120)))).toBe('x'.repeat(120))
  })

  it('leaves out a deleted conversation and one nobody has written to', async () => {
    const driver = new MemoryDriver()
    await start(driver, 'conv_kept', text('kept'))
    const gone = await open(driver, 'conv_gone')
    await say(gone, [text('gone')])
    await gone.markDeleted({ ...CONTEXT, reason: 'user-request' })
    await open(driver, 'conv_empty')

    const page = await listConversationSummaries(driver, { tenantId: TENANT })
    expect(page.conversations.map((row) => row.conversationId)).toStrictEqual(['conv_kept'])
    expect(page.next).toBeUndefined()
  })

  it('stops after a bounded read, with a next that carries on', async () => {
    const driver = new MemoryDriver()
    await start(driver, 'conv_mine', text('mine'))
    for (let index = 0; index < 210; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- setup, in order
      await start(driver, `conv_other_${index}`, text('other'))
    }
    let read = 0
    const keep = ({ conversationId: id }: { conversationId: string }): boolean => {
      read += 1
      return id === 'conv_mine'
    }
    const first = await listConversationSummaries(driver, { tenantId: TENANT, keep })
    expect(first.conversations).toStrictEqual([])
    expect(read).toBe(200)

    if (first.next === undefined) throw new Error('expected another page')
    const second = await listConversationSummaries(driver, {
      tenantId: TENANT,
      keep,
      before: first.next,
    })
    expect(second.conversations.map((row) => row.conversationId)).toStrictEqual(['conv_mine'])
    expect(second.next).toBeUndefined()
  })

  it('refuses a limit that is not a positive integer', async () => {
    await expect(
      listConversationSummaries(new MemoryDriver(), { tenantId: TENANT, limit: 0 }),
    ).rejects.toThrow(RangeError)
  })
})

describe('conversationStart', () => {
  it('tells a new conversation from one that was started', async () => {
    const driver = new MemoryDriver()
    const scope = { tenantId: TENANT, conversationId: conversationId('conv_1') }
    expect(await conversationStart(driver, scope)).toBeUndefined()
    // Opened, and nothing said: still new.
    const writer = await open(driver, 'conv_1')
    expect(await conversationStart(driver, scope)).toBeUndefined()
    await say(writer, [text('hello')])
    expect(await conversationStart(driver, scope)).toStrictEqual({ startedBy: 'usr_ada' })
  })
})
