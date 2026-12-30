/**
 * A weather tool that makes four outside calls and records each one.
 *
 * `recorder.record` times a call, writes a host record keyed on the run and the
 * tool call, and hands back the call's answer. The tool's context already holds
 * the ids the recorder needs, so the tool passes it as it is.
 *
 * Each call reports its cost the way its service bills:
 *
 * - `item.modelUsage` for the embedding, priced per token by the price sheet.
 * - `item.spend` for the search, priced per query by the price sheet's meter.
 * - `item.costUsd` for the map tile, whose price the service already stated.
 * - `item.modelUsage` for the summary model, priced per token like the embedding.
 *
 * Two calls also report what went in and what came out. The search keeps its
 * query and its results with `item.input` and `item.output`. The summary is a
 * model call, so it keeps its request and response with `item.modelRequest` and
 * `item.modelResponse`, and the dev tools show them the way they show a model
 * call Whorl made. The recorder drops all four unless it was created with
 * `keepPayloads`, because they hold what the user asked about.
 */

import { tool, type HostRecordContext, type HostRecorder } from '@rharvey/whorl'
import { embed, mapTile, searchForecasts, summarize, type SummaryRequest } from './services.js'

export const EMBEDDING_PROVIDER = 'acme'
export const EMBEDDING_MODEL = 'embed-1'
export const SUMMARY_PROVIDER = 'acme'
export const SUMMARY_MODEL = 'summary-small'
export const FORECAST_METER = 'forecast-query'

/** Looks up the weather for a place with four outside calls, recording each one. */
export async function lookUpWeather(
  recorder: HostRecorder,
  context: HostRecordContext,
  place: string,
): Promise<string> {
  await recorder.record(context, { kind: 'embedding', label: 'embed the place' }, async (item) => {
    const embedding = await embed(place)
    item.modelUsage({ providerId: EMBEDDING_PROVIDER, model: EMBEDDING_MODEL }, embedding.usage)
    return embedding.vector
  })

  const forecasts = await recorder.record(
    context,
    { kind: 'search', label: 'forecast search' },
    async (item) => {
      item.input({ place })
      const found = await searchForecasts(place)
      item.spend(FORECAST_METER, 1)
      item.facts({ results: found.length })
      item.output(found)
      return found
    },
  )

  const tile = await recorder.record(context, { kind: 'map', label: 'map tile' }, async (item) => {
    const answer = await mapTile(place)
    item.costUsd(answer.priceUsd)
    return answer
  })

  const today = forecasts[0]
  if (today === undefined) return `No forecast for ${place}. Map: ${tile.url}`

  const summary = await recorder.record(
    context,
    { kind: 'model', label: `forecast summary · ${SUMMARY_MODEL}` },
    async (item) => {
      const request: SummaryRequest = {
        instructions: 'Write the forecast as one short sentence.',
        prompt: `Forecast for ${place}: ${today.sky}, high of ${today.highC}°C.`,
        maxTokens: 60,
      }
      // The service's own body becomes the one shape every model call has.
      item.modelRequest({
        system: request.instructions,
        messages: [{ role: 'user', parts: [{ kind: 'text', text: request.prompt }] }],
        modelSettings: { maxOutputTokens: request.maxTokens },
      })
      const answer = await summarize(request)
      item.modelUsage({ providerId: SUMMARY_PROVIDER, model: SUMMARY_MODEL }, answer.usage)
      item.modelResponse({
        parts: [{ kind: 'text', text: answer.text }],
        stopReason: answer.finish === 'done' ? 'end' : 'max-tokens',
      })
      return answer.text
    },
  )

  return `${summary} Map: ${tile.url}`
}

export function weatherTool(recorder: HostRecorder): ReturnType<typeof tool> {
  return tool({
    name: 'weather',
    description: 'Looks up the forecast for a place.',
    inputSchema: {
      type: 'object',
      properties: { place: { type: 'string' } },
      required: ['place'],
    },
    run: (args, context) =>
      lookUpWeather(
        recorder,
        context,
        typeof args['place'] === 'string' ? args['place'] : 'Lisbon',
      ),
  })
}
