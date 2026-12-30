/**
 * What `whorl-dev --config` loads for this example.
 *
 * The recorder is created here without a store. `whorl-dev` gives it the
 * SQLite store in its own database once that database is open, and shows the
 * recorder's rows under the tool call that made them. The price sheet prices
 * the scripted model, the embedding model, the summary model and the forecast meter. The map
 * tile's cost is stated by the service, so the sheet needs no row for it.
 */

import { fileURLToPath } from 'node:url'
import { createAgent, createHostRecorder, staticPriceSheet } from '@rharvey/whorl'
import { model, MODEL, PROVIDER_ID } from './model.js'
import {
  EMBEDDING_MODEL,
  EMBEDDING_PROVIDER,
  FORECAST_METER,
  SUMMARY_MODEL,
  SUMMARY_PROVIDER,
  weatherTool,
} from './weather.js'

// Beside the example, wherever the command runs from. The key file the keyed
// hashes need is written next to it.
const db = fileURLToPath(new URL('../data/agent.db', import.meta.url))

// `keepPayloads` keeps the search's query and results and the summary model's
// request and response, so the dev tools can show them. They hold the place the
// user asked about, which is why a recorder drops them unless told to keep them.
const hostRecorder = createHostRecorder({ keepPayloads: true })

const prices = staticPriceSheet({
  version: 'example-2026-12',
  prices: {
    [`${PROVIDER_ID}/${MODEL}`]: { inputPerMillion: 3, outputPerMillion: 15 },
    [`${EMBEDDING_PROVIDER}/${EMBEDDING_MODEL}`]: { inputPerMillion: 0.1, outputPerMillion: 0 },
    [`${SUMMARY_PROVIDER}/${SUMMARY_MODEL}`]: { inputPerMillion: 0.5, outputPerMillion: 2 },
  },
  meters: {
    [FORECAST_METER]: { perUnit: 0.002 },
  },
})

export default createAgent({
  provider: model,
  model: MODEL,
  systemPrompt: 'Answer weather questions with the weather tool.',
  tools: [weatherTool(hostRecorder)],
  db,
  prices,
  hostRecorder,
})
