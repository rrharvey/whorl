import { createHostRecorder, type HostRecordContext } from '@rharvey/whorl'
import { conversationId, runId, tenantId } from '@rharvey/whorl/events'
import { expect, it } from 'vitest'
import { lookUpWeather } from './weather.js'

const CONTEXT: HostRecordContext = {
  scope: { tenantId: tenantId('acme'), conversationId: conversationId('conv_1') },
  runId: runId('run_1'),
  toolCallId: 'call_1',
  stepIndex: 0,
}

async function recordsOf(keepPayloads: boolean) {
  const recorder = createHostRecorder({ keepPayloads })
  const answer = await lookUpWeather(recorder, CONTEXT, 'Oslo')
  const records = await recorder.provider(CONTEXT.scope, [CONTEXT.runId])
  return { answer, records: records.toSorted((a, b) => a.ts - b.ts) }
}

it('records four outside calls, with what went in and out of two of them', async () => {
  const { answer, records } = await recordsOf(true)
  expect(answer).toBe('Oslo: sunny, high of 24°C today. Map: https://maps.example/tiles/Oslo.png')
  expect(records.map((record) => record.kind)).toStrictEqual([
    'embedding',
    'search',
    'map',
    'model',
  ])

  const search = records[1]
  expect(search?.input).toStrictEqual({ place: 'Oslo' })
  expect(search?.output).toHaveLength(2)

  const summary = records[3]
  expect(summary?.modelUsage?.model).toBe('summary-small')
  expect(summary?.modelCall).toStrictEqual({
    request: {
      system: 'Write the forecast as one short sentence.',
      messages: [
        {
          role: 'user',
          parts: [{ kind: 'text', text: 'Forecast for Oslo: sunny, high of 24°C.' }],
        },
      ],
      modelSettings: { maxOutputTokens: 60 },
    },
    response: {
      parts: [{ kind: 'text', text: 'Oslo: sunny, high of 24°C today.' }],
      stopReason: 'end',
    },
  })
})

it("keeps none of the user's words when the recorder keeps no payloads", async () => {
  const { records } = await recordsOf(false)
  expect(records).toHaveLength(4)
  expect(JSON.stringify(records)).not.toContain('Oslo')
  expect(records[3]?.modelCall).toStrictEqual({ response: { stopReason: 'end' } })
})
