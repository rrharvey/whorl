/**
 * What the conformance kit cannot see: two drivers on one database.
 *
 * The kit hands each case one driver. On Postgres the cases that matter most
 * have two, standing in for two processes on two machines. Each driver here has
 * its own pool and its own listener, so nothing passes between them except
 * through the server, the same as between two processes.
 */

import { conversationId, runId, tenantId } from '@rrharvey/whorl/events'
import {
  StaleEpochError,
  DestroyRacedError,
  StreamDestroyedError,
  type StreamId,
} from '@rrharvey/whorl/log'
import { openWriter } from '@rrharvey/whorl/log/advanced'
import { Client, Pool } from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import { PostgresDriver } from './driver.js'
import { migrateSchema, schemaNames } from './schema.js'
import {
  POSTGRES_URL,
  dropSchemasAfterAll,
  freshSchema,
  postgresUrl,
} from './postgres.test-support.js'

const TENANT = tenantId('acme')

const runStream = (run: string): StreamId => ({
  scope: 'run',
  tenantId: TENANT,
  conversationId: conversationId('conv_1'),
  runId: runId(run),
})

const conversation: StreamId = {
  scope: 'conversation',
  tenantId: TENANT,
  conversationId: conversationId('conv_1'),
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

/** Waits for a condition a callback will flip, failing after `ms`. */
async function waitFor(condition: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    // Polling on purpose: the condition flips from a driver callback.
    // oxlint-disable-next-line eslint/no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe.skipIf(POSTGRES_URL === undefined)('postgres, two drivers on one database', () => {
  const opened: PostgresDriver[] = []

  /** Two drivers over one fresh schema, as two processes would see it. */
  async function pair(): Promise<[PostgresDriver, PostgresDriver]> {
    const schema = freshSchema()
    const first = await PostgresDriver.connect({ connectionString: postgresUrl(), schema })
    const second = await PostgresDriver.connect({ connectionString: postgresUrl(), schema })
    opened.push(first, second)
    return [first, second]
  }

  afterEach(async () => {
    await Promise.all(opened.splice(0).map((driver) => driver.close()))
  })

  it('wakes a watcher in one process for an append made in another', async () => {
    // The reason this driver has `watch` and the SQLite one does not.
    const [watching, writing] = await pair()
    const controller = new AbortController()
    const hints: number[] = []
    const watched = watching.watch(
      runStream('run_1'),
      (tail) => hints.push(tail),
      controller.signal,
    )

    const writer = await openWriter(writing, runStream('run_1'))
    await writer.appendDurable(encode('a'))
    await writer.appendDurable(encode('b'))
    await waitFor(() => hints.includes(2))
    expect(hints).toContain(2)

    controller.abort()
    await watched
  })

  it('lets the second writer take over, and rejects the first one’s next write', async () => {
    const [first, second] = await pair()
    const stream = runStream('run_1')
    const zombie = await openWriter(first, stream)
    await zombie.appendDurable(encode('a'))

    const survivor = await openWriter(second, stream)
    expect(survivor.durableSeq).toBe(1)

    zombie.append(encode('zombie'))
    await expect(zombie.flushThrough(2)).rejects.toThrow(StaleEpochError)
    await survivor.appendDurable(encode('b'))

    const records = await first.read(stream, 1, 100)
    expect(records.map((r) => new TextDecoder().decode(r.bytes))).toStrictEqual(['a', 'b'])
  })

  it('mints a distinct epoch for each of many opens racing on one stream', async () => {
    // Every open bumps the row under its lock, so no two can hand out the
    // same epoch, however they interleave.
    const [first, second] = await pair()
    const stream = runStream('run_1')
    const epochs = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        (i % 2 === 0 ? first : second).open(stream).then((o) => o.handle.epoch),
      ),
    )
    expect(epochs.toSorted((a, b) => a - b)).toStrictEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('never keeps a blob written while the conversation is being destroyed', async () => {
    // Each round races a blob write against the destruction. The blob may land
    // first and be swept, or arrive second and be refused. What must never
    // happen is a blob that outlives the erasure.
    const [first, second] = await pair()
    const hash = `sha256:${'c'.repeat(64)}` as const

    for (let round = 0; round < 5; round += 1) {
      const roundScope = { tenantId: TENANT, conversationId: conversationId(`conv_${round}`) }
      const stream: StreamId = { scope: 'conversation', ...roundScope }
      // Sequential rounds: each races two calls, and the rounds must not mix.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const writer = await openWriter(first, stream)
      // oxlint-disable-next-line eslint/no-await-in-loop
      await writer.appendDurable(encode('a'))

      // oxlint-disable-next-line eslint/no-await-in-loop
      const [blob, destroyed] = await Promise.allSettled([
        second.putBlob(roundScope, { hash, bytes: encode('late') }),
        first.destroyConversation(roundScope, [{ stream, tailSeq: 1 }]),
      ])
      expect(destroyed.status).toBe('fulfilled')
      expect(blob.status === 'fulfilled' || blob.reason instanceof StreamDestroyedError).toBe(true)
      // oxlint-disable-next-line eslint/no-await-in-loop
      expect(await first.readBlob(roundScope, `blob:${hash}`)).toBeUndefined()
    }
  })

  it('never leaves a new stream live in a conversation destroyed while it was opening', async () => {
    // Each round races opening a run's stream against the destruction. The open
    // may land first, which makes the destruction find a stream its caller never
    // verified and run again, or arrive second and be refused. What must never
    // happen is a destruction that finishes with a live stream left behind.
    const [first, second] = await pair()

    for (let round = 0; round < 5; round += 1) {
      const roundScope = { tenantId: TENANT, conversationId: conversationId(`open_${round}`) }
      const stream: StreamId = { scope: 'conversation', ...roundScope }
      // Sequential rounds: each races two calls, and the rounds must not mix.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const writer = await openWriter(first, stream)
      // oxlint-disable-next-line eslint/no-await-in-loop
      await writer.appendDurable(encode('a'))

      // oxlint-disable-next-line eslint/no-await-in-loop
      const [late, destroyed] = await Promise.allSettled([
        second.open({ scope: 'run', ...roundScope, runId: runId(`run_late_${round}`) }),
        first.destroyConversation(roundScope, [{ stream, tailSeq: 1 }]),
      ])
      // Each side either won or was told to stand aside. Nothing else is a
      // correct outcome.
      const openLost = late.status === 'rejected' && late.reason instanceof StreamDestroyedError
      const destroyLost =
        destroyed.status === 'rejected' && destroyed.reason instanceof DestroyRacedError
      expect(late.status === 'fulfilled' || openLost).toBe(true)
      expect(destroyed.status === 'fulfilled' || destroyLost).toBe(true)
      // A destruction that finished leaves nothing live behind.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const left = await first.listStreams(roundScope)
      expect(destroyed.status === 'fulfilled' ? left : []).toStrictEqual([])
    }
  })

  it('indexes a conversation by creation and by key, so listing and opening do not read every stream', async () => {
    // A conversation that takes a run stream per model call never stops growing.
    // Listing the streams after a cursor walks the first index, and an open locks
    // the lowest-keyed stream through the second. Without them, both read every
    // stream the conversation has had.
    const [driver] = await pair()
    const admin = new Client({ connectionString: postgresUrl() })
    await admin.connect()
    try {
      const found = await admin.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = 'streams'`,
        [driver.schema],
      )
      expect(found.rows.map((row) => row.indexname)).toEqual(
        expect.arrayContaining(['streams_by_conversation_created', 'streams_by_conversation_key']),
      )
    } finally {
      await admin.end()
    }
  })

  it('keeps watching after its listening connection is cut', async () => {
    // A server restart or a network blip ends the listener. The driver opens a
    // new one, and wakes every watcher with its stream's tail, since anything
    // sent in the gap is gone.
    const [watching, writing] = await pair()
    const controller = new AbortController()
    const hints: number[] = []
    const watched = watching.watch(conversation, (tail) => hints.push(tail), controller.signal)

    const admin = new Client({ connectionString: postgresUrl() })
    await admin.connect()
    try {
      const cut = await admin.query<{ cut: boolean }>(
        `SELECT pg_terminate_backend(pid) AS cut FROM pg_stat_activity
         WHERE query = $1 AND pid <> pg_backend_pid()`,
        [`LISTEN "${watching.schema}_append"`],
      )
      // Both drivers listen on the schema's channel, so both lose their
      // listener. The writing one never needed its own.
      expect(cut.rows.length).toBeGreaterThan(0)
    } finally {
      await admin.end()
    }

    // Written while the listener is down, so only the catch-up can report it.
    const writer = await openWriter(writing, conversation)
    await writer.appendDurable(encode('a'))
    await waitFor(() => hints.includes(1), 5000)

    // And the new listener hears appends made after it started.
    await writer.appendDurable(encode('b'))
    await waitFor(() => hints.includes(2))

    controller.abort()
    await watched
  })
})

describe.skipIf(POSTGRES_URL === undefined)('postgres, connecting', () => {
  it('refuses a schema written by another version', async () => {
    const schema = freshSchema()
    const driver = await PostgresDriver.connect({ connectionString: postgresUrl(), schema })
    await driver.pool.query(`UPDATE ${schema}.meta SET version = 99`)
    await driver.close()

    await expect(
      PostgresDriver.connect({ connectionString: postgresUrl(), schema }),
    ).rejects.toThrow(/schema version 99/)
  })

  it('migrates a schema an older version wrote, and keeps its records', async () => {
    const schema = freshSchema()
    const driver = await PostgresDriver.connect({ connectionString: postgresUrl(), schema })
    const writer = await openWriter(driver, conversation)
    await writer.appendDurable(encode('{"type":"note"}'))
    await driver.close()

    // The tables have had one shape so far, so a made-up version 2 gives
    // `streams` a label, and opening the version 1 schema with it runs the step.
    const pool = new Pool({ connectionString: postgresUrl() })
    const client = await pool.connect()
    try {
      await migrateSchema(client, schemaNames(schema), 2, [
        {
          version: 2,
          description: 'add a label to each stream',
          up: async ({ client: c, quotedSchema }) => {
            await c.query(
              `ALTER TABLE ${quotedSchema}.streams ADD COLUMN label text NOT NULL DEFAULT ''`,
            )
          },
        },
      ])
      const meta = await client.query(`SELECT version FROM ${schema}.meta`)
      expect(meta.rows).toStrictEqual([{ version: 2 }])
      const label = await client.query(`SELECT label FROM ${schema}.streams`)
      expect(label.rows.length).toBeGreaterThan(0)
    } finally {
      client.release()
      await pool.end()
    }
    await expect(
      PostgresDriver.connect({ connectionString: postgresUrl(), schema }),
    ).rejects.toThrow(/newer than this build's 1/)
  })

  it('rolls a failed migration back', async () => {
    const schema = freshSchema()
    const driver = await PostgresDriver.connect({ connectionString: postgresUrl(), schema })
    await driver.close()
    const pool = new Pool({ connectionString: postgresUrl() })
    const client = await pool.connect()
    try {
      await expect(
        migrateSchema(client, schemaNames(schema), 2, [
          {
            version: 2,
            description: 'a step that fails halfway',
            up: async ({ client: c, quotedSchema }) => {
              await c.query(`ALTER TABLE ${quotedSchema}.streams ADD COLUMN label text`)
              throw new Error('disk full')
            },
          },
        ]),
      ).rejects.toThrow(/migration to schema version 2 \(a step that fails halfway\) failed/)
      const meta = await client.query(`SELECT version FROM ${schema}.meta`)
      expect(meta.rows).toStrictEqual([{ version: 1 }])
    } finally {
      client.release()
      await pool.end()
    }
  })

  it('refuses a connection that would commit before the disk has the write', async () => {
    const url = new URL(postgresUrl())
    url.searchParams.set('options', '-c synchronous_commit=off')
    await expect(
      PostgresDriver.connect({ connectionString: url.toString(), schema: freshSchema() }),
    ).rejects.toThrow(/synchronous_commit/)
  })

  it('refuses a schema name it would have to quote', async () => {
    await expect(
      PostgresDriver.connect({ connectionString: postgresUrl(), schema: 'Whorl; DROP' }),
    ).rejects.toThrow(RangeError)
  })

  it('creates the schema once when two drivers start together', async () => {
    const schema = freshSchema()
    const drivers = await Promise.all(
      Array.from({ length: 4 }, () =>
        PostgresDriver.connect({ connectionString: postgresUrl(), schema }),
      ),
    )
    const meta = await drivers[0]?.pool.query(`SELECT version FROM ${schema}.meta`)
    expect(meta?.rows).toStrictEqual([{ version: 1 }])
    await Promise.all(drivers.map((driver) => driver.close()))
  })

  it('leaves a pool the host passed in open', async () => {
    const pool = new Pool({ connectionString: postgresUrl() })
    try {
      const driver = await PostgresDriver.connect({ pool, schema: freshSchema() })
      await driver.open(conversation)
      await driver.close()
      const alive = await pool.query<{ one: number }>('SELECT 1 AS one')
      expect(alive.rows[0]?.one).toBe(1)
    } finally {
      await pool.end()
    }
  })
})

dropSchemasAfterAll()
