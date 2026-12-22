/**
 * The kit that qualifies a storage driver.
 *
 * A driver author calls {@link runDriverConformance} with a factory and gets
 * the whole suite. It is deliberately driver-agnostic: it takes a factory and
 * nothing else, so the kit stays a separate track from any one driver.
 *
 * **Documented limit.** No test can prove a driver's honesty. One that claims a
 * flush completed while still buffering, or hardware that lies about fsync,
 * passes everything here and fails in a real power loss. The same goes for
 * epoch enforcement: a driver that accepts stale epochs passes any test that
 * doesn't catch it in the act. The framework's guarantee is conditional on a
 * truthful driver, the same caveat every database ships with.
 */

import {
  conversationId,
  principalId,
  runId,
  tenantId,
  type ContentHash,
  type ConversationId,
} from '@rharvey/whorl/events'
import {
  DestroyRacedError,
  StaleEpochError,
  StreamDestroyedError,
  type LogRecord,
  type StorageDriver,
  type StreamId,
} from '@rharvey/whorl/log'
import { blobUri, openWriter } from '@rharvey/whorl/log/advanced'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * Builds a driver over storage no earlier driver in the suite has touched.
 *
 * @stable
 */
export type DriverFactory = () => Promise<StorageDriver> | StorageDriver

const TENANT = tenantId('acme')
const OTHER_TENANT = tenantId('globex')

const conversationStream = (conversation: string, tenant = TENANT): StreamId => ({
  scope: 'conversation',
  tenantId: tenant,
  conversationId: conversationId(conversation),
})

const runStream = (conversation: string, run: string, tenant = TENANT): StreamId => ({
  scope: 'run',
  tenantId: tenant,
  conversationId: conversationId(conversation),
  runId: runId(run),
})

/**
 * Two content hashes, written out rather than computed.
 *
 * A driver stores what it is handed and addresses it by the hash it is handed,
 * so nothing in the suite has to agree with the framework about how content is
 * hashed. Constants keep it that way, and keep a driver that quietly re-hashed
 * the bytes itself from passing.
 */
const HASH_A: ContentHash = `sha256:${'a'.repeat(64)}`
const HASH_B: ContentHash = `sha256:${'b'.repeat(64)}`

/** What a listing of streams reads as: each run's id, and `conversation` for the conversation's own. */
const names = (found: readonly StreamId[]) =>
  found.map((s) => (s.scope === 'run' ? s.runId : s.scope))

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

/**
 * Reads a whole stream by looping until a short batch comes back.
 *
 * @advanced
 */
export async function readAll(
  driver: StorageDriver,
  stream: StreamId,
  batchSize = 2,
): Promise<LogRecord[]> {
  const all: LogRecord[] = []
  let fromSeq = 1
  for (;;) {
    // Paging: each read starts where the last one ended, so these cannot run
    // in parallel.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const batch = await driver.read(stream, fromSeq, batchSize)
    all.push(...batch)
    if (batch.length < batchSize) return all
    const last = batch.at(-1)
    if (last === undefined) return all
    fromSeq = last.seq + 1
  }
}

/**
 * Appends each payload and waits for it to land, one at a time.
 *
 * Sequential on purpose. Running these in parallel would race `seq` assignment,
 * which is the property most of the suite is checking.
 */
/** Waits up to two seconds for a condition a driver callback will flip. */
async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('watch condition never became true')
    // Polling on purpose: the condition flips from a driver callback.
    // oxlint-disable-next-line eslint/no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function appendEach(
  writer: { appendDurable(bytes: Uint8Array): Promise<number> },
  texts: readonly string[],
): Promise<void> {
  for (const text of texts) {
    // oxlint-disable-next-line eslint/no-await-in-loop
    await writer.appendDurable(encode(text))
  }
}

/**
 * Registers the suite. Call it inside a test file.
 *
 * @param name How the driver should be named in test output.
 * @param factory Builds a fresh driver over storage nothing else has touched.
 *
 * @stable
 */
export function runDriverConformance(name: string, factory: DriverFactory): void {
  describe(`${name} — storage driver conformance`, () => {
    let driver: StorageDriver

    beforeEach(async () => {
      driver = await factory()
    })

    afterEach(async () => {
      await driver.close()
    })

    describe('opening a stream', () => {
      it('reports a tail of 0 for a stream with no events', async () => {
        // Zero is the writer's "no events yet" sentinel, which is why seq
        // starts at 1.
        const opened = await driver.open(runStream('conv_1', 'run_1'))
        expect(opened.tailSeq).toBe(0)
      })

      it('mints a fresh epoch every time', async () => {
        const stream = runStream('conv_1', 'run_1')
        const first = await driver.open(stream)
        const second = await driver.open(stream)
        expect(second.handle.epoch).toBeGreaterThan(first.handle.epoch)
      })

      it('reports the tail alongside the epoch', async () => {
        // Resume needs both, and needs them consistent with each other.
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        await writer.appendDurable(encode('a'))
        await writer.appendDurable(encode('b'))

        const reopened = await driver.open(stream)
        expect(reopened.tailSeq).toBe(2)
      })
    })

    describe('appending and reading', () => {
      it('returns records in seq order', async () => {
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        await appendEach(writer, ['a', 'b', 'c'])

        const records = await readAll(driver, stream)
        expect(records.map((r) => r.seq)).toStrictEqual([1, 2, 3])
        expect(records.map((r) => decode(r.bytes))).toStrictEqual(['a', 'b', 'c'])
      })

      it('returns bytes unchanged', async () => {
        // The driver stores bytes and never decodes them, so anything a byte
        // can hold has to survive the round trip.
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        const payload = new Uint8Array([0, 1, 254, 255, 10, 13, 0])
        await writer.appendDurable(payload)

        const records = await readAll(driver, stream)
        expect(records[0]?.bytes).toStrictEqual(payload)
      })

      it('reads forward from a given seq', async () => {
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        await appendEach(writer, ['a', 'b', 'c'])

        const records = await driver.read(stream, 2, 100)
        expect(records.map((r) => r.seq)).toStrictEqual([2, 3])
      })

      it('honours the limit, so a caller can loop', async () => {
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        await appendEach(writer, ['a', 'b', 'c', 'd', 'e'])

        expect(await driver.read(stream, 1, 2)).toHaveLength(2)
        expect((await readAll(driver, stream, 2)).map((r) => r.seq)).toStrictEqual([1, 2, 3, 4, 5])
      })

      it('returns nothing past the end', async () => {
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        await writer.appendDurable(encode('a'))
        expect(await driver.read(stream, 2, 100)).toHaveLength(0)
      })
    })

    describe('finding a conversation’s streams', () => {
      const scope = { tenantId: TENANT, conversationId: conversationId('conv_1') }

      it('returns nothing for a conversation nobody has opened', async () => {
        expect(await driver.listStreams(scope)).toStrictEqual([])
      })

      it('finds every run in the conversation, and the conversation itself', async () => {
        // This is the only way to answer "which runs belong to this
        // conversation". A projection cannot fold its way to the answer,
        // because it would have to read the streams to find them.
        await driver.open(conversationStream('conv_1'))
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(runStream('conv_1', 'run_2'))

        const found = await driver.listStreams(scope)
        expect(found.filter((s) => s.scope === 'conversation')).toHaveLength(1)
        expect(
          found
            .filter((s) => s.scope === 'run')
            .map((s) => s.runId)
            .toSorted(),
        ).toStrictEqual(['run_1', 'run_2'])
      })

      it('finds a run that opened and never wrote', async () => {
        // The run that died before its first append. Recovery has to see it,
        // and no event was ever written to announce it.
        await driver.open(runStream('conv_1', 'run_1'))
        const found = await driver.listStreams(scope)
        expect(found.map((s) => (s.scope === 'run' ? s.runId : s.scope))).toStrictEqual(['run_1'])
      })

      it('leaves out another conversation in the same tenant', async () => {
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(runStream('conv_2', 'run_9'))

        const found = await driver.listStreams(scope)
        expect(found).toHaveLength(1)
        expect(found[0]?.conversationId).toBe('conv_1')
      })

      it('leaves out another tenant holding the same conversation id', async () => {
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(runStream('conv_1', 'run_1', OTHER_TENANT))

        const found = await driver.listStreams(scope)
        expect(found).toHaveLength(1)
        expect(found[0]?.tenantId).toBe(TENANT)
      })

      it('returns a stable order, so a projection can checkpoint against it', async () => {
        await driver.open(runStream('conv_1', 'run_2'))
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(conversationStream('conv_1'))

        const first = await driver.listStreams(scope)
        const second = await driver.listStreams(scope)
        expect(second).toStrictEqual(first)
      })

      it('keeps reporting a stream across a reopen', async () => {
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(runStream('conv_1', 'run_1'))
        expect(await driver.listStreams(scope)).toHaveLength(1)
      })

      it('lists streams in the order they were created, and a reopen does not move one', async () => {
        await driver.open(runStream('conv_1', 'run_2'))
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(conversationStream('conv_1'))
        await driver.open(runStream('conv_1', 'run_2'))

        expect(names(await driver.listStreams(scope))).toStrictEqual([
          'run_2',
          'run_1',
          'conversation',
        ])
      })

      it('lists only the streams created after the cursor, never the cursor itself', async () => {
        // A reader that keeps asking reads only what is new. It would otherwise
        // read a list that grows with every run the conversation ever had.
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(runStream('conv_1', 'run_2'))
        await driver.open(runStream('conv_1', 'run_3'))

        const after = (cursor: StreamId) => driver.listStreams(scope, { after: cursor })
        expect(names(await after(runStream('conv_1', 'run_1')))).toStrictEqual(['run_2', 'run_3'])
        expect(names(await after(runStream('conv_1', 'run_3')))).toStrictEqual([])

        await driver.open(runStream('conv_1', 'run_4'))
        expect(names(await after(runStream('conv_1', 'run_3')))).toStrictEqual(['run_4'])
      })

      it('gives the whole list for a cursor it does not hold', async () => {
        // The reader cannot know what it missed, so it is told everything.
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(runStream('conv_1', 'run_2'))

        const unknown = await driver.listStreams(scope, { after: runStream('conv_1', 'run_never') })
        expect(names(unknown)).toStrictEqual(['run_1', 'run_2'])
      })

      it('gives the whole list for a cursor that was destroyed', async () => {
        await driver.open(runStream('conv_1', 'run_1'))
        const gone = runStream('conv_2', 'run_x')
        await driver.open(gone)
        await driver.destroyConversation(
          { tenantId: TENANT, conversationId: conversationId('conv_2') },
          [{ stream: gone, tailSeq: 0 }],
        )

        expect(names(await driver.listStreams(scope, { after: gone }))).toStrictEqual(['run_1'])
      })
    })

    describe('finding a person’s conversations', () => {
      const ALEX = principalId('usr_alex')
      const SAM = principalId('usr_sam')

      it('returns nothing for a tenant with no conversations', async () => {
        expect(await driver.listConversations({ tenantId: TENANT })).toStrictEqual([])
      })

      it('finds the conversations a principal opened', async () => {
        await driver.open(conversationStream('conv_1'), { principal: ALEX })
        await driver.open(conversationStream('conv_2'), { principal: SAM })

        expect(await driver.listConversations({ tenantId: TENANT, principal: ALEX })).toStrictEqual(
          ['conv_1'],
        )
      })

      it('lists every conversation when no principal is given', async () => {
        await driver.open(conversationStream('conv_1'), { principal: ALEX })
        await driver.open(conversationStream('conv_2'), { principal: SAM })

        expect((await driver.listConversations({ tenantId: TENANT })).toSorted()).toStrictEqual([
          'conv_1',
          'conv_2',
        ])
      })

      it('finds a conversation through any of its streams, not just the first', async () => {
        // The mitigation for one principal per stream: a conversation two
        // people worked on is findable by both.
        await driver.open(conversationStream('conv_1'), { principal: ALEX })
        await driver.open(runStream('conv_1', 'run_1'), { principal: SAM })

        expect(await driver.listConversations({ tenantId: TENANT, principal: SAM })).toStrictEqual([
          'conv_1',
        ])
        expect(await driver.listConversations({ tenantId: TENANT, principal: ALEX })).toStrictEqual(
          ['conv_1'],
        )
      })

      it('reports a conversation once, however many streams match', async () => {
        await driver.open(conversationStream('conv_1'), { principal: ALEX })
        await driver.open(runStream('conv_1', 'run_1'), { principal: ALEX })
        await driver.open(runStream('conv_1', 'run_2'), { principal: ALEX })

        expect(await driver.listConversations({ tenantId: TENANT, principal: ALEX })).toHaveLength(
          1,
        )
      })

      it('keeps the principal from the first open', async () => {
        // Resuming a conversation must not rewrite who started it.
        await driver.open(conversationStream('conv_1'), { principal: ALEX })
        await driver.open(conversationStream('conv_1'), { principal: SAM })

        expect(await driver.listConversations({ tenantId: TENANT, principal: ALEX })).toStrictEqual(
          ['conv_1'],
        )
      })

      it('leaves out another tenant', async () => {
        await driver.open(conversationStream('conv_1', OTHER_TENANT), { principal: ALEX })
        expect(await driver.listConversations({ tenantId: TENANT, principal: ALEX })).toStrictEqual(
          [],
        )
      })

      it('orders by most recent activity, counting activity in runs', async () => {
        // What a history list wants. A conversation sorts by its runs too, not
        // only by writes to its own stream.
        await driver.open(conversationStream('conv_1'), { principal: ALEX })
        await driver.open(conversationStream('conv_2'), { principal: ALEX })

        const older = await openWriter(driver, runStream('conv_1', 'run_1'))
        await older.appendDurable(encode('a'))
        const newer = await openWriter(driver, runStream('conv_2', 'run_1'))
        await newer.appendDurable(encode('b'))

        expect(await driver.listConversations({ tenantId: TENANT })).toStrictEqual([
          'conv_2',
          'conv_1',
        ])

        await older.appendDurable(encode('c'))
        expect(await driver.listConversations({ tenantId: TENANT })).toStrictEqual([
          'conv_1',
          'conv_2',
        ])
      })

      it('honours the limit', async () => {
        await driver.open(conversationStream('conv_1'), { principal: ALEX })
        await driver.open(conversationStream('conv_2'), { principal: ALEX })
        expect(await driver.listConversations({ tenantId: TENANT, limit: 1 })).toHaveLength(1)
      })

      it('leaves out a conversation nobody claimed, when filtering', async () => {
        await driver.open(conversationStream('conv_1'))
        expect(await driver.listConversations({ tenantId: TENANT, principal: ALEX })).toStrictEqual(
          [],
        )
        expect(await driver.listConversations({ tenantId: TENANT })).toStrictEqual(['conv_1'])
      })
    })

    describe('paging the most recent conversations', () => {
      const ALEX = principalId('usr_alex')
      const SAM = principalId('usr_sam')

      // `listRecentConversations` is optional, so each test here skips at
      // runtime when the driver leaves it out, as the `watch` tests do.
      const recentOrSkip = (ctx: {
        skip: () => void
      }): NonNullable<StorageDriver['listRecentConversations']> => {
        const list = driver.listRecentConversations?.bind(driver)
        if (list === undefined) {
          ctx.skip()
          throw new Error('unreachable: skip() stops the test')
        }
        return list
      }

      /** Opens and writes each conversation in turn, so the last one named is the most recent. */
      const write = async (...ids: readonly string[]): Promise<void> => {
        for (const id of ids) {
          // One at a time, because the order they are written in is the point.
          // oxlint-disable-next-line eslint/no-await-in-loop
          const writer = await openWriter(driver, conversationStream(id), { principal: ALEX })
          // oxlint-disable-next-line eslint/no-await-in-loop
          await writer.appendDurable(encode('a'))
        }
      }

      it('pages from the most recent to the oldest, each conversation once', async (ctx) => {
        const list = recentOrSkip(ctx)
        await write('conv_b', 'conv_c', 'conv_a')

        const first = await list({ tenantId: TENANT, limit: 2 })
        expect(first.map((row) => row.conversationId)).toStrictEqual(['conv_a', 'conv_c'])
        const before = first.at(-1)?.activity
        if (before === undefined) throw new Error('the first page was empty')
        const second = await list({ tenantId: TENANT, limit: 2, before })
        expect(second.map((row) => row.conversationId)).toStrictEqual(['conv_b'])
      })

      it('gives every conversation its own activity, higher for a later write', async (ctx) => {
        const list = recentOrSkip(ctx)
        await write('conv_1', 'conv_2', 'conv_3')
        const rows = await list({ tenantId: TENANT })
        const activity = rows.map((row) => row.activity)
        expect(new Set(activity).size).toBe(3)
        expect(activity).toStrictEqual(activity.toSorted((a, b) => b - a))
      })

      it('places a conversation by its newest stream, never by an older one', async (ctx) => {
        const list = recentOrSkip(ctx)
        await write('conv_1', 'conv_2')
        const [newest] = await list({ tenantId: TENANT, limit: 1 })
        if (newest === undefined) throw new Error('the first page was empty')
        // conv_1 had not been listed. A run moves it to the front, so it leaves
        // the later pages instead of showing there by its older stream.
        const run = await openWriter(driver, runStream('conv_1', 'run_1'))
        await run.appendDurable(encode('b'))

        expect(await list({ tenantId: TENANT, before: newest.activity })).toStrictEqual([])
        const fresh = await list({ tenantId: TENANT })
        expect(fresh.map((row) => row.conversationId)).toStrictEqual(['conv_1', 'conv_2'])
      })

      it('does not count opening an existing stream as activity', async (ctx) => {
        const list = recentOrSkip(ctx)
        await write('conv_1', 'conv_2')
        await driver.open(conversationStream('conv_1'))
        const rows = await list({ tenantId: TENANT })
        expect(rows.map((row) => row.conversationId)).toStrictEqual(['conv_2', 'conv_1'])
      })

      it('narrows to a principal through any stream, and never leaves the tenant', async (ctx) => {
        const list = recentOrSkip(ctx)
        await driver.open(conversationStream('conv_1'), { principal: ALEX })
        await driver.open(runStream('conv_1', 'run_1'), { principal: SAM })
        await driver.open(conversationStream('conv_2'), { principal: ALEX })
        await driver.open(conversationStream('conv_3', OTHER_TENANT), { principal: SAM })

        const rows = await list({ tenantId: TENANT, principal: SAM })
        expect(rows.map((row) => row.conversationId)).toStrictEqual(['conv_1'])
      })

      it('leaves out a destroyed conversation', async (ctx) => {
        const list = recentOrSkip(ctx)
        const gone = conversationStream('conv_1')
        await driver.open(gone, { principal: ALEX })
        await driver.destroyConversation(
          { tenantId: TENANT, conversationId: conversationId('conv_1') },
          [{ stream: gone, tailSeq: 0 }],
        )
        expect(await list({ tenantId: TENANT })).toStrictEqual([])
      })

      it('refuses a limit that is not a positive integer', async (ctx) => {
        const list = recentOrSkip(ctx)
        await expect(list({ tenantId: TENANT, limit: 0 })).rejects.toThrow(RangeError)
      })
    })

    describe('walking every conversation in a tenant', () => {
      /** Pages to the end the way a caller would, and returns everything it saw. */
      async function walk(limit: number): Promise<readonly string[]> {
        const seen: string[] = []
        let after: ConversationId | undefined
        for (;;) {
          // Paging: each call starts where the last one stopped.
          // oxlint-disable-next-line eslint/no-await-in-loop
          const page = await driver.listConversations({
            tenantId: TENANT,
            order: 'id',
            limit,
            ...(after === undefined ? {} : { after }),
          })
          seen.push(...page)
          if (page.length < limit) return seen
          after = page.at(-1)
        }
      }

      it('orders by id, not by activity', async () => {
        await driver.open(conversationStream('conv_b'))
        const first = await openWriter(driver, conversationStream('conv_a'))
        await first.appendDurable(encode('newest'))

        expect(await driver.listConversations({ tenantId: TENANT })).toStrictEqual([
          'conv_a',
          'conv_b',
        ])
        expect(await driver.listConversations({ tenantId: TENANT, order: 'id' })).toStrictEqual([
          'conv_a',
          'conv_b',
        ])

        // Same two conversations, and now the recency listing disagrees while
        // the id order does not.
        const second = await openWriter(driver, conversationStream('conv_b'))
        await second.appendDurable(encode('newer still'))
        expect(await driver.listConversations({ tenantId: TENANT })).toStrictEqual([
          'conv_b',
          'conv_a',
        ])
        expect(await driver.listConversations({ tenantId: TENANT, order: 'id' })).toStrictEqual([
          'conv_a',
          'conv_b',
        ])
      })

      it('starts after the cursor, exclusive', async () => {
        await driver.open(conversationStream('conv_a'))
        await driver.open(conversationStream('conv_b'))
        await driver.open(conversationStream('conv_c'))

        expect(
          await driver.listConversations({
            tenantId: TENANT,
            order: 'id',
            after: conversationId('conv_a'),
          }),
        ).toStrictEqual(['conv_b', 'conv_c'])
      })

      it('reaches every conversation, one page at a time', async () => {
        const ids = ['conv_1', 'conv_2', 'conv_3', 'conv_4', 'conv_5']
        await Promise.all(ids.map((id) => driver.open(conversationStream(id))))

        // Two per page, so the last page is short and the walk stops there.
        expect(await walk(2)).toStrictEqual(ids)
      })

      it('misses nothing when a conversation is written to mid-walk', async () => {
        // The reason this ordering exists. Under the recency listing, touching
        // a conversation already paged past moves it forward and pushes an
        // unread one onto a page the walk has been through.
        const ids = ['conv_1', 'conv_2', 'conv_3', 'conv_4']
        await Promise.all(ids.map((id) => driver.open(conversationStream(id))))

        const first = await driver.listConversations({ tenantId: TENANT, order: 'id', limit: 2 })
        expect(first).toStrictEqual(['conv_1', 'conv_2'])

        const busy = await openWriter(driver, conversationStream('conv_1'))
        await busy.appendDurable(encode('touched'))

        expect(
          await driver.listConversations({
            tenantId: TENANT,
            order: 'id',
            limit: 2,
            after: conversationId('conv_2'),
          }),
        ).toStrictEqual(['conv_3', 'conv_4'])
      })

      it('still filters by tenant and principal', async () => {
        await driver.open(conversationStream('conv_1'), { principal: principalId('usr_alex') })
        await driver.open(conversationStream('conv_2'), { principal: principalId('usr_sam') })
        await driver.open(conversationStream('conv_3'), { principal: principalId('usr_alex') })
        await driver.open(conversationStream('conv_other', OTHER_TENANT))

        expect(
          await driver.listConversations({
            tenantId: TENANT,
            order: 'id',
            principal: principalId('usr_alex'),
          }),
        ).toStrictEqual(['conv_1', 'conv_3'])
      })

      it('refuses a cursor into the recency listing', async () => {
        // Not a page that quietly skips rows. A recency listing cannot be paged
        // to the end, so asking is a caller bug and says so.
        await expect(
          driver.listConversations({ tenantId: TENANT, after: conversationId('conv_1') }),
        ).rejects.toThrow(RangeError)
      })
    })

    describe('finding tenants', () => {
      it('returns nothing for storage nobody has written to', async () => {
        expect(await driver.listTenants()).toStrictEqual([])
      })

      it('finds every tenant that holds a stream', async () => {
        // The entry point for a cold start. Every other query takes a tenant as
        // an argument, so without this a process that did not create the data
        // has no way in.
        await driver.open(conversationStream('conv_1'))
        await driver.open(conversationStream('conv_9', OTHER_TENANT))

        expect(await driver.listTenants()).toStrictEqual([OTHER_TENANT, TENANT].toSorted())
      })

      it('reports a tenant once, however many streams it holds', async () => {
        await driver.open(conversationStream('conv_1'))
        await driver.open(runStream('conv_1', 'run_1'))
        await driver.open(runStream('conv_2', 'run_1'))

        expect(await driver.listTenants()).toStrictEqual([TENANT])
      })

      it('finds a tenant whose only stream was never written to', async () => {
        await driver.open(runStream('conv_1', 'run_1'))
        expect(await driver.listTenants()).toStrictEqual([TENANT])
      })
    })

    describe('checkpoints', () => {
      const AUDIT = 'audit'
      const METRICS = 'metrics'

      it('reports 0 for a reader that has never saved one', async () => {
        // The same "nothing yet" sentinel `tailSeq` uses, so a new reader and
        // an empty stream both start reading at 1.
        expect(await driver.loadCheckpoint(AUDIT, runStream('conv_1', 'run_1'))).toBe(0)
      })

      it('remembers where a reader left off', async () => {
        const stream = runStream('conv_1', 'run_1')
        await driver.saveCheckpoint(AUDIT, stream, 7)
        expect(await driver.loadCheckpoint(AUDIT, stream)).toBe(7)
      })

      it('keeps readers separate', async () => {
        const stream = runStream('conv_1', 'run_1')
        await driver.saveCheckpoint(AUDIT, stream, 7)
        await driver.saveCheckpoint(METRICS, stream, 3)

        expect(await driver.loadCheckpoint(AUDIT, stream)).toBe(7)
        expect(await driver.loadCheckpoint(METRICS, stream)).toBe(3)
      })

      it('keeps streams separate', async () => {
        await driver.saveCheckpoint(AUDIT, runStream('conv_1', 'run_1'), 7)
        expect(await driver.loadCheckpoint(AUDIT, runStream('conv_1', 'run_2'))).toBe(0)
        expect(await driver.loadCheckpoint(AUDIT, conversationStream('conv_1'))).toBe(0)
      })

      it('moves forward when a reader saves again', async () => {
        const stream = runStream('conv_1', 'run_1')
        await driver.saveCheckpoint(AUDIT, stream, 7)
        await driver.saveCheckpoint(AUDIT, stream, 12)
        expect(await driver.loadCheckpoint(AUDIT, stream)).toBe(12)
      })

      it('accepts a rewind, because rebuilding means folding again', async () => {
        // Backwards is the safe direction. It only delays a deletion, and
        // refusing it would leave no way to rebuild a projection.
        const stream = runStream('conv_1', 'run_1')
        await driver.saveCheckpoint(AUDIT, stream, 12)
        await driver.saveCheckpoint(AUDIT, stream, 0)
        expect(await driver.loadCheckpoint(AUDIT, stream)).toBe(0)
      })

      it('lists every reader on a stream, ordered by name', async () => {
        // What gates destruction. Deletion takes the lowest position here and
        // destroys nothing above it.
        const stream = runStream('conv_1', 'run_1')
        await driver.saveCheckpoint(METRICS, stream, 3)
        await driver.saveCheckpoint(AUDIT, stream, 7)

        const found = await driver.listCheckpoints(stream)
        expect(found.map((c) => c.reader)).toStrictEqual([AUDIT, METRICS])
        expect(found.map((c) => c.seq)).toStrictEqual([7, 3])
      })

      it('names the stream each position belongs to', async () => {
        const stream = runStream('conv_1', 'run_1')
        await driver.saveCheckpoint(AUDIT, stream, 7)

        const found = await driver.listCheckpoints(stream)
        expect(found[0]?.stream).toStrictEqual(stream)
      })

      it('leaves out a reader that has not touched this stream', async () => {
        // Absent, not present at 0. The gate compares against the readers it
        // expects and counts an absent one as behind.
        await driver.saveCheckpoint(AUDIT, runStream('conv_1', 'run_1'), 7)

        const found = await driver.listCheckpoints(runStream('conv_1', 'run_2'))
        expect(found).toStrictEqual([])
      })

      it('is unfenced, so a reader outlives the writer that opened the stream', async () => {
        // A reader does not own the stream, so a new epoch does not invalidate
        // its position.
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        await writer.appendDurable(encode('a'))
        await driver.saveCheckpoint(AUDIT, stream, 1)

        await driver.open(stream)
        expect(await driver.loadCheckpoint(AUDIT, stream)).toBe(1)
        await driver.saveCheckpoint(AUDIT, stream, 2)
        expect(await driver.loadCheckpoint(AUDIT, stream)).toBe(2)
      })
    })

    describe('streams are independent', () => {
      it('keeps a separate sequence space per stream', async () => {
        const first = await openWriter(driver, runStream('conv_1', 'run_1'))
        const second = await openWriter(driver, runStream('conv_1', 'run_2'))

        await first.appendDurable(encode('a'))
        await first.appendDurable(encode('b'))
        expect(await second.appendDurable(encode('c'))).toBe(1)
      })

      it('keeps a separate epoch per stream', async () => {
        const stream = runStream('conv_1', 'run_1')
        await driver.open(stream)
        await driver.open(stream)
        const sibling = await driver.open(runStream('conv_1', 'run_2'))
        expect(sibling.handle.epoch).toBe(1)
      })

      it('separates a run stream from its conversation stream', async () => {
        const run = await openWriter(driver, runStream('conv_1', 'run_1'))
        const conversation = await openWriter(driver, conversationStream('conv_1'))

        await run.appendDurable(encode('run'))
        await conversation.appendDurable(encode('conversation'))

        expect(
          (await readAll(driver, runStream('conv_1', 'run_1'))).map((r) => decode(r.bytes)),
        ).toStrictEqual(['run'])
        expect(
          (await readAll(driver, conversationStream('conv_1'))).map((r) => decode(r.bytes)),
        ).toStrictEqual(['conversation'])
      })

      it('separates tenants that share a conversation id', async () => {
        const ours = await openWriter(driver, conversationStream('conv_1'))
        const theirs = await openWriter(driver, conversationStream('conv_1', OTHER_TENANT))

        await ours.appendDurable(encode('ours'))
        await theirs.appendDurable(encode('theirs'))

        const read = await readAll(driver, conversationStream('conv_1', OTHER_TENANT))
        expect(read.map((r) => decode(r.bytes))).toStrictEqual(['theirs'])
      })
    })

    describe('the writer epoch', () => {
      it('rejects a write from a superseded writer', async () => {
        const stream = runStream('conv_1', 'run_1')
        const zombie = await driver.open(stream)
        await driver.open(stream)

        await expect(zombie.handle.append([{ seq: 1, bytes: encode('zombie') }])).rejects.toThrow(
          StaleEpochError,
        )
      })

      it('names the epoch that won, so the zombie can halt', async () => {
        const stream = runStream('conv_1', 'run_1')
        const zombie = await driver.open(stream)
        const survivor = await driver.open(stream)

        await zombie.handle.append([{ seq: 1, bytes: encode('zombie') }]).then(
          () => expect.fail('expected a stale-epoch rejection'),
          (error: unknown) => {
            // Rethrow rather than assert-and-cast, so the narrowing is real.
            if (!(error instanceof StaleEpochError)) throw error
            expect(error.attemptedEpoch).toBe(zombie.handle.epoch)
            expect(error.currentEpoch).toBe(survivor.handle.epoch)
          },
        )
      })

      it('writes nothing from the rejected batch', async () => {
        // Rejection has to be atomic with the append, or the stale writer
        // leaves half a batch behind.
        const stream = runStream('conv_1', 'run_1')
        const zombie = await driver.open(stream)
        await driver.open(stream)

        await expect(
          zombie.handle.append([
            { seq: 1, bytes: encode('a') },
            { seq: 2, bytes: encode('b') },
          ]),
        ).rejects.toThrow(StaleEpochError)
        expect(await readAll(driver, stream)).toHaveLength(0)
      })

      it('leaves a gapless prefix under the surviving epoch', async () => {
        // The scenario in full: two live handles, interleaved writes.
        const stream = runStream('conv_1', 'run_1')
        const zombie = await openWriter(driver, stream)
        await zombie.appendDurable(encode('a'))

        const survivor = await openWriter(driver, stream)
        expect(survivor.durableSeq).toBe(1)

        zombie.append(encode('zombie'))
        await expect(zombie.flushThrough(2)).rejects.toThrow(StaleEpochError)
        await survivor.appendDurable(encode('b'))
        await expect(zombie.flushThrough(2)).rejects.toThrow(StaleEpochError)
        await survivor.appendDurable(encode('c'))

        const records = await readAll(driver, stream)
        expect(records.map((r) => r.seq)).toStrictEqual([1, 2, 3])
        expect(records.map((r) => decode(r.bytes))).toStrictEqual(['a', 'b', 'c'])
      })

      it('rejects an epoch below the current one, not only a different one', async () => {
        // Asserting equality rather than ordering is what makes a
        // restore-from-backup fail loudly instead of silently accepting a
        // writer from before the restore.
        const stream = runStream('conv_1', 'run_1')
        const first = await driver.open(stream)
        await driver.open(stream)
        await driver.open(stream)

        await expect(first.handle.append([{ seq: 1, bytes: encode('a') }])).rejects.toThrow(
          StaleEpochError,
        )
      })
    })

    describe('recovery', () => {
      it('continues the sequence from the durable tail', async () => {
        const stream = runStream('conv_1', 'run_1')
        const before = await openWriter(driver, stream)
        await before.appendDurable(encode('a'))
        await before.appendDurable(encode('b'))

        const after = await openWriter(driver, stream)
        expect(after.append(encode('c'))).toBe(3)
        await after.flushThrough(3)
        expect((await readAll(driver, stream)).map((r) => r.seq)).toStrictEqual([1, 2, 3])
      })

      it('keeps a gapless prefix when the step tail is never flushed', async () => {
        // A crash loses at most the current step. What it must never do is
        // leave a later record durable while an earlier one is not.
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        const first = await writer.appendDurable(encode('a'))
        writer.append(encode('lost'))
        writer.append(encode('lost too'))

        expect(first).toBe(1)
        const records = await readAll(driver, stream)
        expect(records.map((r) => r.seq)).toStrictEqual([1])

        const resumed = await openWriter(driver, stream)
        expect(resumed.durableSeq).toBe(1)
      })
    })

    describe('destroying a conversation', () => {
      // Phase two of deletion. The framework decides when this is allowed by
      // asking every registered reader how far it got; the driver's job is to
      // remove the bytes, refuse if the conversation moved since that check,
      // and leave behind enough that the streams cannot come back.

      /** Every live stream under a conversation, with how far each one reaches. */
      const verifyAll = async (
        conversation: string,
      ): Promise<{ stream: StreamId; tailSeq: number }[]> => {
        const streams = await driver.listStreams({
          tenantId: TENANT,
          conversationId: conversationId(conversation),
        })
        const verified: { stream: StreamId; tailSeq: number }[] = []
        for (const stream of streams) {
          // Sequential: each read pages to the end of one stream.
          // oxlint-disable-next-line eslint/no-await-in-loop
          const records = await readAll(driver, stream)
          verified.push({ stream, tailSeq: records.at(-1)?.seq ?? 0 })
        }
        return verified
      }

      const scope = (conversation: string) => ({
        tenantId: TENANT,
        conversationId: conversationId(conversation),
      })

      it('removes the records on every stream under the conversation', async () => {
        const conversation = conversationStream('conv_1')
        const run = runStream('conv_1', 'run_1')
        await appendEach(await openWriter(driver, conversation), ['a', 'b'])
        await appendEach(await openWriter(driver, run), ['c'])

        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        expect(await readAll(driver, conversation)).toStrictEqual([])
        expect(await readAll(driver, run)).toStrictEqual([])
      })

      it('stops naming the conversation or its streams', async () => {
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        await appendEach(await openWriter(driver, runStream('conv_1', 'run_1')), ['b'])
        await appendEach(await openWriter(driver, conversationStream('conv_2')), ['c'])

        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        expect(await driver.listStreams(scope('conv_1'))).toStrictEqual([])
        const conversations = await driver.listConversations({ tenantId: TENANT })
        expect(conversations).toStrictEqual([conversationId('conv_2')])
      })

      it('leaves other conversations untouched', async () => {
        const other = conversationStream('conv_2')
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        await appendEach(await openWriter(driver, other), ['keep'])

        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        expect((await readAll(driver, other)).map((r) => decode(r.bytes))).toStrictEqual(['keep'])
      })

      it('refuses when a stream grew after the gate measured it, and removes nothing', async () => {
        // The ordinary case: a run that was already in flight when the
        // conversation was marked keeps writing to its own stream until its
        // next conversation write is refused.
        const conversation = conversationStream('conv_1')
        const run = runStream('conv_1', 'run_1')
        await appendEach(await openWriter(driver, conversation), ['a'])
        const runWriter = await openWriter(driver, run)
        await appendEach(runWriter, ['b'])

        const verified = await verifyAll('conv_1')
        await appendEach(runWriter, ['later'])

        await expect(driver.destroyConversation(scope('conv_1'), verified)).rejects.toThrow(
          /conv_1|run_1/,
        )
        expect((await readAll(driver, conversation)).map((r) => decode(r.bytes))).toStrictEqual([
          'a',
        ])
        expect((await readAll(driver, run)).map((r) => decode(r.bytes))).toStrictEqual([
          'b',
          'later',
        ])
      })

      it('refuses when it holds a stream the caller never named', async () => {
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        const verified = await verifyAll('conv_1')
        // A run that opened after the gate looked. It has no records at all,
        // and it still has to fail the call: nobody has folded a stream that
        // did not exist when the readers were asked.
        await openWriter(driver, runStream('conv_1', 'late'))

        await expect(driver.destroyConversation(scope('conv_1'), verified)).rejects.toThrow(
          DestroyRacedError,
        )
        expect(await driver.listStreams(scope('conv_1'))).toHaveLength(2)
      })

      it('destroys a conversation whose run stream opened and never wrote', async () => {
        // `listStreams` reports those on purpose, and a tail of 0 is something
        // every reader has already folded past.
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        await driver.open(runStream('conv_1', 'empty'))

        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))
        expect(await driver.listStreams(scope('conv_1'))).toStrictEqual([])
      })

      it('takes the checkpoint rows with the streams', async () => {
        // A position on a stream nothing can produce reads as a reader that is
        // permanently caught up.
        const conversation = conversationStream('conv_1')
        await appendEach(await openWriter(driver, conversation), ['a', 'b'])
        await driver.saveCheckpoint('audit', conversation, 2)

        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        expect(await driver.loadCheckpoint('audit', conversation)).toBe(0)
        expect(await driver.listCheckpoints(conversation)).toStrictEqual([])
      })

      it('refuses to open a destroyed stream', async () => {
        // The tombstone is what makes this answerable. Without it the open
        // would look like a brand new stream and the conversation would come
        // back.
        const conversation = conversationStream('conv_1')
        await appendEach(await openWriter(driver, conversation), ['a'])
        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        await expect(driver.open(conversation)).rejects.toThrow(StreamDestroyedError)
      })

      it('refuses to open a new stream in a destroyed conversation', async () => {
        // A stream that never existed has no tombstone, so the conversation's
        // other streams have to answer for it. Without that, a run opened after
        // an erasure would put records back into the erased conversation.
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        await expect(driver.open(runStream('conv_1', 'later'))).rejects.toThrow(
          StreamDestroyedError,
        )
        expect(await driver.listStreams(scope('conv_1'))).toStrictEqual([])
      })

      it('still opens a stream in a different conversation', async () => {
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        const other = await driver.open(runStream('conv_2', 'fresh'))
        expect(other.tailSeq).toBe(0)
      })

      it('refuses an append from a handle opened before the deletion', async () => {
        const conversation = conversationStream('conv_1')
        const opened = await driver.open(conversation)
        await opened.handle.append([{ seq: 1, bytes: encode('a') }])

        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        await expect(opened.handle.append([{ seq: 2, bytes: encode('zombie') }])).rejects.toThrow(
          StreamDestroyedError,
        )
        expect(await readAll(driver, conversation)).toStrictEqual([])
      })

      it('does nothing the second time', async () => {
        // Nothing is left to destroy, and saying so by failing would make a
        // retry after a crash harder than it needs to be.
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))
        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        expect(await driver.listStreams(scope('conv_1'))).toStrictEqual([])
      })

      it('drops the blobs of the conversation with its records', async () => {
        const scoped = scope('conv_1')
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        const uri = await driver.putBlob(scoped, { hash: HASH_A, bytes: encode('a big prompt') })

        await driver.destroyConversation(scoped, await verifyAll('conv_1'))

        // The whole of blob collection: no scan, no refcount, no second pass.
        expect(await driver.readBlob(scoped, uri)).toBeUndefined()
      })

      it('leaves the blobs of another conversation alone', async () => {
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        await appendEach(await openWriter(driver, conversationStream('conv_2')), ['a'])
        const uri = await driver.putBlob(scope('conv_2'), {
          hash: HASH_A,
          bytes: encode('keep me'),
        })

        await driver.destroyConversation(scope('conv_1'), await verifyAll('conv_1'))

        expect(decode((await driver.readBlob(scope('conv_2'), uri)) ?? new Uint8Array())).toBe(
          'keep me',
        )
      })

      it('refuses a blob written after the conversation was destroyed', async () => {
        const scoped = scope('conv_1')
        await appendEach(await openWriter(driver, conversationStream('conv_1')), ['a'])
        await driver.destroyConversation(scoped, await verifyAll('conv_1'))

        // Nothing collects the namespace a second time, so a blob accepted here
        // would outlive the erasure that was supposed to take it.
        await expect(
          driver.putBlob(scoped, { hash: HASH_A, bytes: encode('late') }),
        ).rejects.toThrow(StreamDestroyedError)
      })
    })

    describe('blobs', () => {
      // Content kept beside the log, addressed by hash, in a namespace per
      // conversation. Collection is the namespace drop under "destroying a
      // conversation" above.

      const scope = (conversation: string) => ({
        tenantId: TENANT,
        conversationId: conversationId(conversation),
      })

      it('reads back what was written', async () => {
        const scoped = scope('conv_1')
        const uri = await driver.putBlob(scoped, { hash: HASH_A, bytes: encode('the contents') })
        expect(decode((await driver.readBlob(scoped, uri)) ?? new Uint8Array())).toBe(
          'the contents',
        )
      })

      it('gives the same address to the same content, written twice', async () => {
        const scoped = scope('conv_1')
        const first = await driver.putBlob(scoped, { hash: HASH_A, bytes: encode('same') })
        const again = await driver.putBlob(scoped, { hash: HASH_A, bytes: encode('same') })
        expect(again).toBe(first)
        expect(decode((await driver.readBlob(scoped, first)) ?? new Uint8Array())).toBe('same')
      })

      it('keeps the blobs of one conversation out of the namespace of another', async () => {
        // Not a permission check — the namespaces are separate. The same content
        // in two conversations is two copies, which is what stops dedup from
        // telling a reader that content exists somewhere it cannot see.
        const uri = await driver.putBlob(scope('conv_1'), { hash: HASH_A, bytes: encode('mine') })
        expect(await driver.readBlob(scope('conv_2'), uri)).toBeUndefined()
      })

      it('reads a blob as absent from another tenant', async () => {
        const here = { tenantId: TENANT, conversationId: conversationId('conv_1') }
        const there = { tenantId: OTHER_TENANT, conversationId: conversationId('conv_1') }
        const uri = await driver.putBlob(here, { hash: HASH_A, bytes: encode('mine') })
        expect(await driver.readBlob(there, uri)).toBeUndefined()
      })

      it('answers undefined for an address nothing wrote', async () => {
        expect(await driver.readBlob(scope('conv_1'), blobUri(HASH_B))).toBeUndefined()
      })

      it('answers undefined for a uri that is not a blob address', async () => {
        // A `ContentPart` may hold any uri a host puts there. One this driver
        // did not issue is a miss, not a crash.
        expect(await driver.readBlob(scope('conv_1'), 'https://example.test/a')).toBeUndefined()
      })
    })

    describe('watching a stream', () => {
      // `watch` is optional, so each test here skips at runtime when the
      // driver leaves it out — skipped, never silently green.
      //
      // A notification is a hint, so a driver may deliver it late, batched, or
      // more than once. Every assertion below waits for a condition instead of
      // counting calls. The one thing this suite cannot test is a *missed*
      // notification — and it does not need to, because a miss only costs
      // latency: readers still poll as a backstop.

      /** Skips the test when the driver has no `watch`, else returns it bound. */
      const watchOrSkip = (ctx: {
        skip: () => void
      }): ((
        stream: StreamId,
        onAppend: (tailSeq: number) => void,
        signal: AbortSignal,
      ) => Promise<void>) => {
        const watch = driver.watch?.bind(driver)
        if (watch === undefined) {
          ctx.skip()
          throw new Error('unreachable: skip() stops the test')
        }
        return watch
      }

      it('tells a watcher after an append', async (ctx) => {
        const watch = watchOrSkip(ctx)
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        const controller = new AbortController()
        const hints: number[] = []
        const watching = watch(stream, (tailSeq) => hints.push(tailSeq), controller.signal)

        await writer.appendDurable(encode('a'))
        await waitFor(() => hints.length > 0)
        expect(hints.length).toBeGreaterThan(0)

        controller.abort()
        await watching
      })

      it('carries a hint that reaches the tail', async (ctx) => {
        const watch = watchOrSkip(ctx)
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        const controller = new AbortController()
        const hints: number[] = []
        const watching = watch(stream, (tailSeq) => hints.push(tailSeq), controller.signal)

        await appendEach(writer, ['a', 'b', 'c'])
        // Loose on purpose: extra, early, or repeated hints are all legal.
        // What must eventually arrive is one that reaches the tail.
        await waitFor(() => hints.some((tailSeq) => tailSeq >= 3))
        expect(hints.some((tailSeq) => tailSeq >= 3)).toBe(true)

        controller.abort()
        await watching
      })

      it('keeps watches isolated per stream', async (ctx) => {
        const watch = watchOrSkip(ctx)
        const watched = runStream('conv_1', 'run_1')
        const controller = new AbortController()
        const hints: number[] = []
        const watching = watch(watched, (tailSeq) => hints.push(tailSeq), controller.signal)

        // Sibling streams get tails of 2 and 3, the watched stream a tail of
        // 1. A hint leaked from a sibling would show up as a 2 or a 3.
        const sibling = await openWriter(driver, runStream('conv_1', 'run_2'))
        await appendEach(sibling, ['x', 'y'])
        const conversation = await openWriter(driver, conversationStream('conv_1'))
        await appendEach(conversation, ['p', 'q', 'r'])

        const own = await openWriter(driver, watched)
        await own.appendDurable(encode('own'))
        await waitFor(() => hints.length > 0)
        expect(hints.every((tailSeq) => tailSeq === 1)).toBe(true)

        controller.abort()
        await watching
      })

      it('fires for a stream that did not exist when the watch began', async (ctx) => {
        const watch = watchOrSkip(ctx)
        const stream = runStream('conv_1', 'run_new')
        const controller = new AbortController()
        const hints: number[] = []
        // Watch first; the stream is created only afterwards.
        const watching = watch(stream, (tailSeq) => hints.push(tailSeq), controller.signal)

        const writer = await openWriter(driver, stream)
        await writer.appendDurable(encode('a'))
        await waitFor(() => hints.length > 0)
        expect(hints.length).toBeGreaterThan(0)

        controller.abort()
        await watching
      })

      it('stops on abort', async (ctx) => {
        const watch = watchOrSkip(ctx)
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        const controller = new AbortController()
        const hints: number[] = []
        const watching = watch(stream, (tailSeq) => hints.push(tailSeq), controller.signal)

        await writer.appendDurable(encode('a'))
        await waitFor(() => hints.length > 0)

        controller.abort()
        await watching
        const seen = hints.length

        // A write after the watch ended must not reach it.
        await writer.appendDurable(encode('b'))
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(hints.length).toBe(seen)
      })

      it('hands out hints, never records — data still comes from read', async (ctx) => {
        const watch = watchOrSkip(ctx)
        const stream = runStream('conv_1', 'run_1')
        const writer = await openWriter(driver, stream)
        const controller = new AbortController()
        const hints: number[] = []
        const watching = watch(stream, (tailSeq) => hints.push(tailSeq), controller.signal)

        await writer.appendDurable(encode('payload'))
        await waitFor(() => hints.some((tailSeq) => tailSeq >= 1))

        // The hint said how far the stream reaches; the bytes come from read.
        const records = await readAll(driver, stream)
        expect(records.map((r) => decode(r.bytes))).toStrictEqual(['payload'])

        controller.abort()
        await watching
      })
    })
  })
}
