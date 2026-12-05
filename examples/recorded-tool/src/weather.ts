/**
 * A weather tool that makes three outside calls and records each one.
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
 */

import { tool, type HostRecorder } from '@rrharvey/whorl-agent'
import { embed, mapTile, searchForecasts } from './services.js'

export const EMBEDDING_PROVIDER = 'acme'
export const EMBEDDING_MODEL = 'embed-1'
export const FORECAST_METER = 'forecast-query'

export function weatherTool(recorder: HostRecorder): ReturnType<typeof tool> {
  return tool({
    name: 'weather',
    description: 'Looks up the forecast for a place.',
    inputSchema: {
      type: 'object',
      properties: { place: { type: 'string' } },
      required: ['place'],
    },
    run: async (args, context) => {
      const place = typeof args['place'] === 'string' ? args['place'] : 'Lisbon'

      await recorder.record(
        context,
        { kind: 'embedding', label: 'embed the place' },
        async (item) => {
          const embedding = await embed(place)
          item.modelUsage(
            { providerId: EMBEDDING_PROVIDER, model: EMBEDDING_MODEL },
            embedding.usage,
          )
          return embedding.vector
        },
      )

      const forecasts = await recorder.record(
        context,
        { kind: 'search', label: 'forecast search' },
        async (item) => {
          const found = await searchForecasts(place)
          item.spend(FORECAST_METER, 1)
          item.facts({ results: found.length })
          return found
        },
      )

      const tile = await recorder.record(
        context,
        { kind: 'map', label: 'map tile' },
        async (item) => {
          const answer = await mapTile(place)
          item.costUsd(answer.priceUsd)
          return answer
        },
      )

      const today = forecasts[0]
      const summary =
        today === undefined
          ? `No forecast for ${place}.`
          : `${place}: ${today.sky}, high of ${today.highC}°C today.`
      return `${summary} Map: ${tile.url}`
    },
  })
}
