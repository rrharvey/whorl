/**
 * The cases every host record store has to pass.
 *
 * A host record store keeps the rows a host recorder writes: one row per
 * outside call a tool made, keyed on the conversation and the record's id. The
 * memory, SQLite and Postgres stores all run these cases, so the three answer
 * the same way.
 *
 * They are a separate function from `runStoreConformance`, because a family
 * there has to supply every store it names, and a host record store is not a
 * projection over the log. It keeps no checkpoint and is written by tool
 * handlers directly.
 */

import { conversationId, runId, tenantId } from '@rharvey/whorl/events'
import type { ConversationScope } from '@rharvey/whorl/log'
import type { HostRecord, HostRecordStore } from '@rharvey/whorl/metrics'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * What a host record store hands the shared tests: a way to open fresh storage
 * and a store on top of it.
 *
 * @advanced
 */
export interface HostRecordStoreFamily<TStorage> {
  /**
   * Starts a case on storage nothing else has touched, and returns a function
   * that opens it. The cases call that function a second time, after closing
   * the first, to stand in for a restart. So every call must open the same
   * storage.
   */
  fresh(): Promise<() => Promise<TStorage>>
  open(storage: TStorage): Promise<HostRecordStore>
  /** Closes what `fresh`'s function opened. Leave it out when there is nothing to close. */
  close?(storage: TStorage): Promise<void>
}

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}
const RUN = runId('run_1')

/** One record of every field a recorder can write. */
const FULL: HostRecord = {
  id: 'hr_1',
  ts: 1_000,
  endedTs: 1_250,
  runId: RUN,
  toolCallId: 'call_1',
  kind: 'model',
  label: 'forecast summary · small model',
  outcome: 'completed',
  costUsd: 0.01,
  stepIndex: 0,
  modelUsage: {
    providerId: 'acme',
    model: 'summary-small',
    usage: { inputTokens: 1_200, outputTokens: 300, cacheReadTokens: 100 },
  },
  spend: [{ meter: 'forecast-query', quantity: 2 }],
  facts: { results: 3, cached: false, region: 'north' },
  input: { place: 'Lisbon' },
  output: ['sunny'],
  modelCall: {
    request: {
      system: 'Answer in one line.',
      messages: [
        { role: 'user', parts: [{ kind: 'text', text: 'Summarize the forecast.' }] },
        {
          role: 'assistant',
          parts: [{ kind: 'tool-call', toolCallId: 'c1', name: 'forecast', arguments: '{}' }],
        },
        {
          role: 'tool',
          parts: [{ kind: 'tool-result', toolCallId: 'c1', content: 'sunny', isError: false }],
        },
      ],
      tools: ['forecast'],
      modelSettings: { maxOutputTokens: 200, temperature: 0 },
    },
    response: { parts: [{ kind: 'text', text: 'Sunny.' }], stopReason: 'end' },
    attempts: [{ ts: 1_100, status: 529, code: 'overloaded', message: 'busy', delayMs: 50 }],
    failure: { code: 'bad-request', message: 'refused', status: 400 },
  },
  payload: { request: { place: 'Lisbon' }, response: ['sunny'] },
}

function byId(records: readonly HostRecord[]): HostRecord[] {
  return records.toSorted((a, b) => a.id.localeCompare(b.id))
}

/**
 * Registers the shared vitest cases that every host record store must pass.
 * Call it from a test file, once per store.
 *
 * @advanced
 */
export function runHostRecordStoreConformance<TStorage>(
  name: string,
  family: HostRecordStoreFamily<TStorage>,
): void {
  describe(`${name}: host record store`, () => {
    let openStorage: () => Promise<TStorage>
    const opened: TStorage[] = []

    beforeEach(async () => {
      openStorage = await family.fresh()
    })

    afterEach(async () => {
      await closeAll()
    })

    async function closeAll(): Promise<void> {
      // oxlint-disable-next-line eslint/no-await-in-loop -- closing one at a time is the point
      for (const storage of opened.splice(0).toReversed()) await family.close?.(storage)
    }

    async function newStore(): Promise<HostRecordStore> {
      const storage = await openStorage()
      opened.push(storage)
      return family.open(storage)
    }

    it('reads back every field it was given', async () => {
      const store = await newStore()
      await store.put(SCOPE, FULL)
      expect(await store.read(SCOPE, [RUN])).toStrictEqual([FULL])
    })

    it('replaces a record that has the same id', async () => {
      const store = await newStore()
      const running: HostRecord = {
        id: 'hr_1',
        ts: 1_000,
        runId: RUN,
        kind: 'model',
        label: 'forecast summary',
        outcome: 'running',
      }
      await store.put(SCOPE, running)
      await store.put(SCOPE, FULL)
      expect(await store.read(SCOPE, [RUN])).toStrictEqual([FULL])
    })

    it('reads only the runs it was asked for', async () => {
      const store = await newStore()
      const second = runId('run_2')
      const third = runId('run_3')
      await store.put(SCOPE, { ...FULL, id: 'hr_1' })
      await store.put(SCOPE, { ...FULL, id: 'hr_2', runId: second })
      await store.put(SCOPE, { ...FULL, id: 'hr_3', runId: third })
      expect(byId(await store.read(SCOPE, [RUN, third])).map((r) => r.id)).toStrictEqual([
        'hr_1',
        'hr_3',
      ])
      expect(await store.read(SCOPE, [])).toStrictEqual([])
    })

    it('keeps conversations and tenants apart, even under the same record id', async () => {
      const store = await newStore()
      const otherConversation = { ...SCOPE, conversationId: conversationId('conv_2') }
      const otherTenant = { ...SCOPE, tenantId: tenantId('globex') }
      await store.put(SCOPE, FULL)
      await store.put(otherConversation, { ...FULL, label: 'other conversation' })
      await store.put(otherTenant, { ...FULL, label: 'other tenant' })
      expect((await store.read(SCOPE, [RUN])).map((r) => r.label)).toStrictEqual([FULL.label])
      expect((await store.read(otherConversation, [RUN])).map((r) => r.label)).toStrictEqual([
        'other conversation',
      ])
      expect((await store.read(otherTenant, [RUN])).map((r) => r.label)).toStrictEqual([
        'other tenant',
      ])
    })

    it('erases one conversation and answers with how many rows went', async () => {
      const store = await newStore()
      const other = { ...SCOPE, conversationId: conversationId('conv_2') }
      await store.put(SCOPE, { ...FULL, id: 'hr_1' })
      await store.put(SCOPE, { ...FULL, id: 'hr_2' })
      await store.put(other, FULL)
      expect(await store.erase(SCOPE)).toBe(2)
      expect(await store.read(SCOPE, [RUN])).toStrictEqual([])
      expect(await store.read(other, [RUN])).toStrictEqual([FULL])
      expect(await store.erase(SCOPE)).toBe(0)
    })

    it('still holds its rows after a restart', async () => {
      const first = await newStore()
      await first.put(SCOPE, FULL)
      await closeAll()
      const second = await newStore()
      expect(await second.read(SCOPE, [RUN])).toStrictEqual([FULL])
    })
  })
}
